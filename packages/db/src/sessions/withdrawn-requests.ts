import type { RequestWithdrawnReason } from "@werft-ai/platform";
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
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
import { insertSystemReceipt } from "./receipt-writes.ts";
import { announceInputWaitEnded, inputWaitBefore } from "./session-events.ts";

/** The requests `which` says that wait on a person: open, or held after expiry. */
export const waitingRequests = (
  db: Database,
  at: Date | typeof DB_NOW,
  which: SQL | undefined,
) =>
  db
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
    .where(and(which, isNull(pendingRequests.answeredAt), answerable(at)))
    .$dynamic();
type Waiting = Awaited<ReturnType<typeof waitingRequests>>;

/**
 * Withdraws what a locked session waits on a person for, while the session
 * goes on. A request of a running turn is denied by its worker, which settles
 * it; a parked one counts as declined, so its turn is still carried on by the
 * next message or resume, or at once when the rest of its group was answered.
 * `record` keeps what became of them, before their group is closed.
 */
export async function withdrawWaiting(
  tx: Database,
  session: typeof sessions.$inferSelect,
  waiting: Waiting,
  by: { reason: RequestWithdrawnReason; now: Date },
  sources: ContinuationSources,
  record: () => Promise<void>,
): Promise<void> {
  const { now } = by;
  const waitingBefore = await inputWaitBefore(tx, session, now);
  const isParked = sql`${pendingRequests.parkedAt} IS NOT NULL`;
  await tx
    .update(pendingRequests)
    .set({
      resolvedAt: sql`coalesce(${pendingRequests.resolvedAt}, ${now})`,
      settledAt: sql`CASE WHEN ${isParked} THEN ${now}::timestamptz END`,
      settledOutcome: sql`CASE WHEN ${isParked} THEN 'expired' END`,
      settledReason: by.reason,
    })
    .where(
      inArray(
        pendingRequests.requestId,
        waiting.map((row) => row.requestId),
      ),
    );
  await record();
  // A workspace being reclaimed takes no resume: such a group stays paused
  // for a person's next message.
  if (
    waiting.some((row) => row.parkedAt !== null) &&
    session.workspaceReclaimId === null
  ) {
    await closeParkedGroup(tx, session, { by: "expiry", at: now }, sources);
  }
  await announceInputWaitEnded(tx, {
    sessionId: session.id,
    waitingBefore,
    turnRowId: null,
    at: now,
  });
}

/**
 * Withdraws one request the platform finds may do what it asks no more; false
 * when it takes no answer any longer.
 */
export async function withdrawRequest(
  tx: Database,
  request: {
    requestId: string;
    sessionId: string;
    reason: RequestWithdrawnReason;
  },
  sources: ContinuationSources,
): Promise<boolean> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, request.sessionId))
    .for("update");
  if (session === undefined) return false;
  const waiting = await waitingRequests(
    tx,
    DB_NOW,
    eq(pendingRequests.requestId, request.requestId),
  ).for("update", { of: pendingRequests });
  const [row] = waiting;
  if (row === undefined) return false;
  const by = { reason: request.reason, now: new Date() };
  await withdrawWaiting(tx, session, waiting, by, sources, async () => {
    await insertSystemReceipt(tx, {
      id: crypto.randomUUID(),
      ownerId: row.ownerId,
      operation: "answer",
      targetRef: {
        session_id: row.sessionId,
        turn_id: String(row.turnSequence),
        request_id: row.requestId,
      },
      requestId: null,
      status: "failed",
      result: { reason_code: request.reason },
      error: {
        code: "REQUEST_STALE",
        message: "the request was withdrawn: what it asks can be done no more",
      },
    });
  });
  return true;
}
