import {
  type ClaimInput,
  type ClaimResult,
  launchRetryDelayMs,
  legacyExtensions,
  mostWorkspaceServers,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { executions, sessions } from "../schema.ts";
import { restoreUnmet } from "./context-restart.ts";
import {
  extensionPluginNamesOf,
  pinnedExtensionsOf,
} from "./legacy-configs.ts";
import {
  holdUnstarted,
  RESTORE_FAILURE_LIMIT,
  startupFailure,
  WORKER_OUTDATED_REASON,
} from "./restore-failures.ts";
import { recordEvent } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";
import {
  sessionWorkspaceMcpOf,
  workspaceMcpUncarried,
} from "./workspace-mcp-egress.ts";

type SessionRow = typeof sessions.$inferSelect;

const MINUTE_MS = 60_000;

/** How long a session waits for a worker that can take it on. */
export const WORKER_WAIT_MS = 24 * 60 * MINUTE_MS;

const LONGEST_RETRY_MS = 5 * MINUTE_MS;

/**
 * A launch asked for this long after it was due was not waited for: nothing
 * was queued, or the session was paused. Its wait starts over.
 */
const WAIT_LAPSES_MS = 60 * MINUTE_MS;

// A config the row keeps from before the pin moved is handed over with the
// skills it ran with, so they count as the session's own.
function pinsQualifiedName(
  session: Pick<SessionRow, "extensions" | "legacyRuntimeConfigs">,
): boolean {
  return [
    ...pinnedExtensionsOf(session),
    ...legacyExtensions(session.legacyRuntimeConfigs),
  ].some((pin) => pin.name.includes(":"));
}

function keepsRenamedPlugin(
  session: Pick<SessionRow, "legacyRuntimeConfigs">,
): boolean {
  return legacyExtensions(session.legacyRuntimeConfigs).some(
    (pin) => pin.plugin_name !== undefined,
  );
}

/**
 * What the session holds that this worker did not announce it can carry, as
 * the claim's answer; null when it can carry all of it. A new claim and a
 * retry of one are judged alike. Each of these needs an announcement of its
 * own: its workspace servers, and more of them than an older worker's claim
 * schema takes; a repository skill's `<source>:<name>`, which that schema
 * refuses; and two pinned sources whose plugin names the engine would show
 * alike, which an older worker hands over unrenamed.
 */
export async function workerCannotCarry(
  tx: Database,
  input: Pick<
    ClaimInput,
    | "executionId"
    | "workspaceMcp"
    | "workspaceMcpWide"
    | "workspaceMcpOrdered"
    | "qualifiedExtensionNames"
    | "renamedExtensionPlugins"
    | "workspaceRestore"
    | "workspaceStale"
    | "remoteBaseRestore"
    | "attachedBaseRestore"
  >,
  session: SessionRow,
): Promise<Extract<ClaimResult, { outcome: `${string}_unsupported` }> | null> {
  const unmet = await restoreUnmet(tx, input, session);
  if (unmet !== null) return unmet;
  const servers = await sessionWorkspaceMcpOf(tx, session);
  // A config kept from another release is handed over with the servers it ran
  // with there, so the worker's claim schema has to take those as well.
  const mcp = workspaceMcpUncarried(
    input,
    session,
    mostWorkspaceServers(servers, session.legacyRuntimeConfigs),
  );
  if (mcp !== null) return mcp;
  if (input.qualifiedExtensionNames !== true && pinsQualifiedName(session)) {
    return { outcome: "qualified_extension_names_unsupported" };
  }
  if (
    input.renamedExtensionPlugins !== true &&
    (keepsRenamedPlugin(session) ||
      (await extensionPluginNamesOf(tx, session)).size > 0)
  ) {
    return { outcome: "renamed_extension_plugins_unsupported" };
  }
  return null;
}

/**
 * A worker asked for the session and cannot carry what it holds, as one from
 * before an upgrade cannot. No try is spent and the queued input stays: the
 * launch is taken down, so that the next is made on the image configured by
 * then, and after `WORKER_WAIT_MS` the session is held for a person, its
 * thread told why. The caller holds the launch's and the session's row locks.
 */
export async function waitForWorker(
  tx: Database,
  notices: SessionThreadNotices,
  input: {
    session: SessionRow;
    executionId: string;
    now: Date;
  },
): Promise<void> {
  const { session, now } = input;
  const at = await dbNow(tx);
  const due = session.restoreRetryAt;
  const since =
    session.workerWaitSince !== null &&
    due !== null &&
    at.getTime() - due.getTime() < WAIT_LAPSES_MS
      ? session.workerWaitSince
      : at;
  const waitedMs = at.getTime() - since.getTime();
  await tx
    .update(executions)
    .set({ desiredState: "terminated" })
    .where(eq(executions.id, input.executionId));

  if (waitedMs >= WORKER_WAIT_MS) {
    await holdUnstarted(tx, { session, reason: WORKER_OUTDATED_REASON, now });
    await notices.enqueueWorkerOutdatedNotices(tx, {
      sessionId: session.id,
      since,
    });
    return;
  }

  const [waiting] = await tx
    .update(sessions)
    .set({
      workerWaitSince: since,
      restoreRetryAt: fromDbNow(
        Math.min(LONGEST_RETRY_MS, Math.max(launchRetryDelayMs(1), waitedMs)),
      ),
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id))
    .returning();
  if (since !== at || waiting === undefined) return;
  // Once per wait: whoever has the session open is shown the reason.
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype:
        startupFailure(session) === "restore"
          ? "checkpoint_restore_failed"
          : "startup_failed",
      failures: session.restoreFailureCount,
      limit: RESTORE_FAILURE_LIMIT,
      reason: WORKER_OUTDATED_REASON,
      retry_at: waiting.restoreRetryAt?.toISOString() ?? null,
    },
    turnRowId: null,
    now,
  });
}
