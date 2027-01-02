import { randomUUID } from "node:crypto";
import {
  type Principal,
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
  receiptActorOf,
} from "@werft-ai/platform";
import { and, asc, eq, inArray } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, pendingRequests, sessions } from "../schema.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { insertPrincipalReceipt } from "./receipt-writes.ts";
import { recordInputWaitStage } from "./session-events.ts";
import { waitingRequests, withdrawWaiting } from "./withdrawn-requests.ts";

const cancelledError = {
  code: "REQUEST_STALE",
  message: "the request was cancelled by a change of its agent's managing team",
};

/** What the agent's sessions wait on a person for: open, or held after expiry. */
const waitingOfAgent = (
  db: Database,
  agentId: string,
  at: Date | typeof DB_NOW,
  sessionId?: string,
) =>
  waitingRequests(
    db,
    at,
    and(
      eq(agentReleases.agentId, agentId),
      sessionId === undefined
        ? undefined
        : eq(pendingRequests.sessionId, sessionId),
    ),
  );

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
 * session and in its thread. The sessions go on (`withdrawWaiting`). An answer
 * given before stands. Answers how many it cancelled.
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
    const by = { reason: REQUEST_CANCELLED_BY_TEAM_CHANGE, now };
    await withdrawWaiting(tx, session, waiting, by, sources, async () => {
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
    });
    await sources.notices.enqueueRequestsCancelledNotice(tx, {
      sessionId,
      changeId: input.changeId,
      requestIds: waiting.map((row) => row.requestId),
    });
  }
  return count;
}
