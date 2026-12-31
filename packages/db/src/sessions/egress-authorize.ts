import type {
  EgressAuthorization,
  EgressPurpose,
  WebSearchState,
  WorkerFence,
} from "@werft-ai/platform";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
  recordEgressStopRefusal,
  workspaceStopHolds,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, workerCredentials } from "../schema.ts";
import { isAssistantSession } from "./assistant-session.ts";
import {
  egressStopped,
  type LastHandedTurn,
  lastHandedTurn,
} from "./egress-turn.ts";
import {
  type AttemptRow,
  acquireFence,
  fenceRejection,
  type SessionRow,
} from "./fence.ts";
import { sessionRepositoryOf } from "./session-repository.ts";
import {
  readWebSearchOfSession,
  webSearchOfSession,
  webSearchStateOf,
} from "./web-search.ts";

/** The connection the session's spec names; null without a spec. */
export function specConnectionId(session: {
  runtimeSpec: Record<string, unknown> | null;
}): string | null {
  const id = (session.runtimeSpec?.connection as { id?: unknown } | undefined)
    ?.id;
  return typeof id === "string" ? id : null;
}

// The attempt's own numbers as the fence: what has to hold is that the
// session still names this attempt and its lease has not run out, not merely
// that the token is unexpired. A token outlives a lost lease until the
// reconciler gets to it; the proxy must not.
function attemptFence(attempt: AttemptRow): WorkerFence {
  return {
    sessionId: attempt.sessionId,
    attemptId: attempt.id,
    leaseEpoch: attempt.leaseEpoch,
    executionGeneration: attempt.executionGeneration,
    authRevision: attempt.authRevision,
  };
}

function egressGrant(
  binding: string,
  session: SessionRow,
  attempt: AttemptRow,
  webSearch: WebSearchState,
): EgressAuthorization {
  return {
    outcome: "ok",
    sessionId: session.id,
    attemptId: attempt.id,
    binding,
    // The session's connection, and the model the attempt claimed: a move on
    // the session since reaches the next attempt, not the turn this one is
    // running.
    connectionId: specConnectionId(session),
    model: attempt.model ?? session.model,
    repository: sessionRepositoryOf(session),
    githubPolicySource: session.githubPolicySource,
    costUsd: session.costUsd,
    providerTokens: session.providerTokens,
    webSearch,
  };
}

// Fenced in, but the turn the attempt was handed last was stopped, its
// session was for good, or its worker is to save and go: the one answer both
// egress checks give for it.
function turnStoppedRefusal(
  purpose: EgressPurpose,
  lastTurn: LastHandedTurn,
  owner: { session: SessionRow; attempt: AttemptRow },
): EgressAuthorization | null {
  const { sourceDeletedAt } = owner.session;
  const { stopAskedAt } = owner.attempt;
  if (!egressStopped(purpose, { lastTurn, sourceDeletedAt, stopAskedAt })) {
    return null;
  }
  return {
    outcome: "turn_stopped",
    sessionId: owner.session.id,
    attemptId: owner.attempt.id,
  };
}

// Fenced in, but the session's whole workspace is emergency-stopped: the
// one answer both egress checks give for it, on record once per attempt.
async function workspaceStoppedRefusal(
  db: Database,
  purpose: EgressPurpose,
  owner: { session: SessionRow; attempt: AttemptRow },
): Promise<EgressAuthorization> {
  await recordEgressStopRefusal(db, {
    ownerId: owner.session.ownerId,
    sessionId: owner.session.id,
    attemptId: owner.attempt.id,
    purpose,
  });
  return {
    outcome: "workspace_stopped",
    sessionId: owner.session.id,
    attemptId: owner.attempt.id,
  };
}

// The company's repositories and the package registries.
const CLOSED_TO_ASSISTANT: ReadonlySet<EgressPurpose> = new Set([
  "repository",
  "packages",
]);

// The egress check under the session row lock, for the call that moves an
// attempt out of `allocated`.
async function authorizeEgressLocked(
  db: Database,
  input: { tokenHash: Uint8Array; purpose: EgressPurpose },
): Promise<EgressAuthorization> {
  const judged = await authorizeEgressFenced(db, input);
  return "stopped" in judged
    ? workspaceStoppedRefusal(db, input.purpose, judged.stopped)
    : judged;
}

function authorizeEgressFenced(
  db: Database,
  input: { tokenHash: Uint8Array; purpose: EgressPurpose },
): Promise<
  | EgressAuthorization
  | { stopped: { session: SessionRow; attempt: AttemptRow } }
> {
  return db.transaction(async (tx) => {
    const [token] = await tx
      .select({ binding: workerCredentials.binding, attempt: attempts })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .where(
        and(
          eq(workerCredentials.tokenHash, input.tokenHash),
          eq(workerCredentials.purpose, input.purpose),
          isNull(workerCredentials.revokedAt),
          gt(workerCredentials.expiresAt, DB_NOW),
        ),
      )
      .limit(1);
    if (!token || token.binding === null) return { outcome: "invalid_token" };
    const fenced = await acquireFence(tx, attemptFence(token.attempt));
    if (fenced.outcome !== "ok") return fenced;
    if (await workspaceStopHolds(tx, fenced.session.workspaceId)) {
      return { stopped: fenced };
    }
    const [handed] = await tx
      .select({
        lastTurn: lastHandedTurn(fenced.session.id, fenced.attempt.id),
      })
      .from(sessions)
      .where(eq(sessions.id, fenced.session.id));
    return (
      turnStoppedRefusal(input.purpose, handed?.lastTurn ?? null, fenced) ??
      egressGrant(
        token.binding,
        fenced.session,
        fenced.attempt,
        await readWebSearchOfSession(tx, fenced.session.id),
      )
    );
  });
}

/** The egress check of a worker's proxy token: whether its call may go out. */
export async function authorizeEgress(
  db: Database,
  input: { tokenHash: Uint8Array; purpose: EgressPurpose },
): Promise<EgressAuthorization> {
  const found = await authorizeAttempt(db, input);
  if (
    found.outcome !== "ok" ||
    input.purpose === "object_store" ||
    !(await isAssistantSession(db, found.sessionId))
  ) {
    return found;
  }
  return CLOSED_TO_ASSISTANT.has(input.purpose)
    ? { outcome: "closed_to_assistant" }
    : { ...found, ofAssistant: true };
}

async function authorizeAttempt(
  db: Database,
  input: { tokenHash: Uint8Array; purpose: EgressPurpose },
): Promise<EgressAuthorization> {
  // One statement, no lock: token, attempt, session and the database
  // clock from one snapshot, judged as acquireFence judges them. Nothing
  // is written, and the proxy acts on the answer after it is returned
  // whichever way it is read, so waiting on the session row lock would
  // only order this read after a writer that already holds it. A fence
  // change committed before the statement starts is seen and refused.
  const [row] = await db
    .select({
      binding: workerCredentials.binding,
      session: sessions,
      attempt: attempts,
      leaseHeld: sql<boolean>`${attempts.leaseExpiresAt} > clock_timestamp()`,
      lastTurn: lastHandedTurn(sessions.id, attempts.id),
      workspaceStopped: workspaceStoppedOf(sql`${sessions.workspaceId}`),
      webSearch: webSearchOfSession,
    })
    .from(workerCredentials)
    .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(
      and(
        eq(workerCredentials.tokenHash, input.tokenHash),
        eq(workerCredentials.purpose, input.purpose),
        isNull(workerCredentials.revokedAt),
        gt(workerCredentials.expiresAt, DB_NOW),
      ),
    )
    .limit(1);
  if (!row || row.binding === null) return { outcome: "invalid_token" };
  const { session, attempt } = row;
  const rejected = fenceRejection(
    { session, attempt },
    attemptFence(attempt),
    row.leaseHeld,
  );
  if (rejected?.outcome === "lease_expired") {
    // A renewal may hold the row with its commit still to come; under
    // the lock the clock is read after it lands, as it always was.
    return authorizeEgressLocked(db, input);
  }
  if (rejected) return rejected;
  // The first accepted call closes the claim replay, a write: that one
  // takes the row lock and judges again under it, the turn and the
  // workspace's stop too.
  if (attempt.state === "allocated") return authorizeEgressLocked(db, input);
  if (row.workspaceStopped) {
    return workspaceStoppedRefusal(db, input.purpose, row);
  }
  return (
    turnStoppedRefusal(input.purpose, row.lastTurn, row) ??
    egressGrant(row.binding, session, attempt, webSearchStateOf(row.webSearch))
  );
}
