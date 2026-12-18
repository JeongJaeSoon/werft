import { eq } from "drizzle-orm";
import {
  recordWorkspaceStopRefusal,
  workspaceStopHolds,
} from "../access-control/index.ts";
import type { IdempotencyScope } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents } from "../schema.ts";

/**
 * Whether the release's agent is paused or archived, read under a share lock
 * on the agent row so a pause that commits later waits for this acceptance,
 * and one that committed earlier is seen. Approval is not read again: it is
 * recorded once and never withdrawn, so what the service saw cannot go stale.
 * An agent no one administers still starts: an admin names an admin
 * again from the console's ownerless list.
 */
export async function lockedNotRunnable(
  tx: Database,
  releaseId: string,
): Promise<"agent_inactive" | null> {
  const [row] = await tx
    .select({ status: agents.status })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, releaseId))
    .limit(1)
    .for("share", { of: agents });
  if (row === undefined) return null;
  return row.status !== "active" ? "agent_inactive" : null;
}

/**
 * Whether the workspace's emergency stop refuses a session start, the
 * refusal on record on the workspace. The workspace's row, shared: an
 * emergency stop of the workspace writes it, so one that commits later
 * waits for this start and stops the session it made, and one before it is
 * read here.
 */
export async function workspaceStopRefusesStart(
  tx: Database,
  scope: IdempotencyScope,
  workspaceId: string | null | undefined,
): Promise<boolean> {
  if (!workspaceId || !(await workspaceStopHolds(tx, workspaceId, "share"))) {
    return false;
  }
  await recordWorkspaceStopRefusal(tx, {
    ownerId: scope.principal,
    actor: scope.actor,
    requestId: scope.requestId,
    operation: "create_session",
    target: { workspaceId },
    code: "AGENT_NOT_RUNNABLE",
  });
  return true;
}

/**
 * The refusal of an input to a session whose workspace is emergency-stopped:
 * nothing goes in, whatever surface the session has, and the refusal is on
 * record on the session. Answers its receipt's id, null when not stopped.
 */
export async function workspaceStopRefusesInput(
  tx: Database,
  scope: IdempotencyScope,
  sessionId: string,
  workspaceId: string | null,
): Promise<string | null> {
  if (!(await workspaceStopHolds(tx, workspaceId))) return null;
  return recordWorkspaceStopRefusal(tx, {
    ownerId: scope.principal,
    actor: scope.actor,
    requestId: scope.requestId,
    operation: "append_message",
    target: { sessionId },
    code: "FORBIDDEN",
  });
}
