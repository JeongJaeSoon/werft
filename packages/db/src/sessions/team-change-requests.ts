import { randomUUID } from "node:crypto";
import {
  type Principal,
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
  receiptActorOf,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  attempts,
  pendingRequests,
  sessions,
  turns,
} from "../schema.ts";
import { type ContinuationSources, closeParkedGroup } from "./parked-group.ts";
import { answerable } from "./pending-status.ts";
import { insertPrincipalReceipt } from "./receipt-writes.ts";
import {
  announceInputWaitEnded,
  inputWaitBefore,
  recordInputWaitStage,
} from "./session-events.ts";

const cancelledError = {
  code: "REQUEST_STALE",
  message: "the request was cancelled by a change of its agent's managing team",
};

/** What the agent's sessions wait on a person for: open, or held after expiry. */
function waitingOfAgent(
  db: Database,
  agentId: string,
  at: Date | typeof DB_NOW,
  sessionId?: string,
) {
  return db
    .select({
      requestId: pendingRequests.requestId,
      sessionId: pendingRequests.sessionId,
      turnRowId: pendingRequests.turnId,
      turnSequence: turns.sequence,
      parkedAt: pendingRequests.parkedAt,
      ownerId: sessions.ownerId,
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        eq(agentReleases.agentId, agentId),
        sessionId === undefined
          ? undefined
          : eq(pendingRequests.sessionId, sessionId),
        isNull(pendingRequests.answeredAt),
        answerable(at),
      ),
    )
    .$dynamic();
}

/** How many approvals and questions a change of managing team would cancel. */
export async function countWaitingRequests(
  db: Database,
  agentId: string,
): Promise<number> {
  return (await waitingOfAgent(db, agentId, DB_NOW)).length;
}

/**
 * The agent's sessions that wait on a person, locked in id order: before the
 * agent's row, as an answer and an input take theirs.
 */
export async function lockWaitingSessions(
  tx: Database,
  agentId: string,
): Promise<string[]> {
  const ids = new Set(
    (await waitingOfAgent(tx, agentId, DB_NOW)).map((row) => row.sessionId),
  );
  if (ids.size === 0) return [];
  const locked = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(inArray(sessions.id, [...ids]))
    .orderBy(asc(sessions.id))
    .for("update");
  return locked.map((row) => row.id);
}

/**
 * Cancels what the sessions `lockWaitingSessions` locked wait on, as their
 * agent's managing team changes, and tells whoever asked: a line in each
 * session and in its thread. The sessions go on. A request of a running turn
 * is denied by its worker, which settles it; a parked one counts as declined,
 * so its turn is still carried on by the next message or resume, or at once
 * when the rest of its group was answered. An answer given before stands.
 * Answers how many it cancelled.
 */
export async function cancelRequestsOfTeamChange(
  tx: Database,
  input: {
    agentId: string;
    sessionIds: readonly string[];
    /** The change's receipt: each thread is told once for it. */
    changeId: string;
    now: Date;
    principal: Principal;
  },
  sources: ContinuationSources,
): Promise<number> {
  const { now } = input;
  let count = 0;
  for (const sessionId of input.sessionIds) {
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (session === undefined) continue;
    const waiting = await waitingOfAgent(tx, input.agentId, now, sessionId)
      .orderBy(asc(pendingRequests.requestId))
      .for("update", { of: pendingRequests });
    if (waiting.length === 0) continue;
    count += waiting.length;
    const waitingBefore = await inputWaitBefore(tx, session, now);
    const isParked = sql`${pendingRequests.parkedAt} IS NOT NULL`;
    await tx
      .update(pendingRequests)
      .set({
        resolvedAt: sql`coalesce(${pendingRequests.resolvedAt}, ${now})`,
        settledAt: sql`CASE WHEN ${isParked} THEN ${now}::timestamptz END`,
        settledOutcome: sql`CASE WHEN ${isParked} THEN 'expired' END`,
        settledReason: REQUEST_CANCELLED_BY_TEAM_CHANGE,
      })
      .where(
        inArray(
          pendingRequests.requestId,
          waiting.map((row) => row.requestId),
        ),
      );
    for (const row of waiting) {
      await insertPrincipalReceipt(tx, input.principal, {
        id: randomUUID(),
        ownerId: row.ownerId,
        actor: receiptActorOf(input.principal),
        operation: "answer",
        targetRef: {
          session_id: sessionId,
          turn_id: String(row.turnSequence),
          request_id: row.requestId,
        },
        status: "failed",
        result: { reason_code: REQUEST_CANCELLED_BY_TEAM_CHANGE },
        error: cancelledError,
      });
    }
    const turnIds = new Set(waiting.map((row) => row.turnRowId));
    await recordInputWaitStage(tx, {
      sessionId,
      stage: "team_changed",
      requestIds: waiting.map((row) => row.requestId),
      turnRowId: turnIds.size === 1 ? ([...turnIds][0] ?? null) : null,
      now,
    });
    // A workspace being reclaimed takes no resume: such a group stays paused
    // for a person's next message.
    if (
      waiting.some((row) => row.parkedAt !== null) &&
      session.workspaceReclaimId === null
    ) {
      await closeParkedGroup(tx, session, { by: "expiry", at: now }, sources);
    }
    await announceInputWaitEnded(tx, {
      sessionId,
      waitingBefore,
      turnRowId: null,
      at: now,
    });
    await sources.notices.enqueueRequestsCancelledNotice(tx, {
      sessionId,
      changeId: input.changeId,
      requestIds: waiting.map((row) => row.requestId),
    });
  }
  return count;
}
