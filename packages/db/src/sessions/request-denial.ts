import {
  type ReceiptActor,
  TURN_REQUEST_DENIED_REASON,
} from "@werft-ai/contracts";
import {
  REQUEST_CANCELLED_BY_DENIAL,
  REQUEST_DENIED,
  type receiptActorOf,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { pendingRequests, receipts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  goesOnFromDenial,
  handedInVain,
  standingDenials,
} from "./denial-rest.ts";
import type { HandingSessionParticipation } from "./handed-participation.ts";
import { interruptTurn } from "./interrupt-control.ts";
import { type ContinuationSources, closeParkedGroup } from "./parked-group.ts";
import { cancelParkedRequests } from "./pending-requests.ts";
import { settleRest } from "./taken-along.ts";

/** What a denial needs of the other domains: what a stop of the turn does. */
export type DenialSources = ContinuationSources & HandingSessionParticipation;

const CANCELLED_BESIDE = {
  code: "REQUEST_STALE",
  message:
    "another request its turn waited on was denied, which stopped the turn",
};

/**
 * A person denied a call: its turn stops there, as an interrupt stops it, and
 * the engine is handed no denial to go on from. Whatever else the turn waited
 * on closes with it. What a person had already sent runs next; without any,
 * the session waits for their next message. The caller holds the session's
 * row lock and has stored the answer on the request.
 */
export async function closeOnDenial(
  tx: Database,
  denied: {
    sessionId: string;
    turnRowId: number;
    requestId: string;
    receiptId: string;
    parked: boolean;
    at: Date;
  },
): Promise<string[]> {
  const { at, sessionId, turnRowId } = denied;
  await tx
    .update(pendingRequests)
    .set({
      settledAt: at,
      // A parked turn is carried on while a request of it is not cancelled.
      settledOutcome: denied.parked ? "cancelled" : "answered",
      settledReason: REQUEST_DENIED,
    })
    .where(eq(pendingRequests.requestId, denied.requestId));
  await tx
    .update(receipts)
    .set({ status: "succeeded", updatedAt: at })
    .where(eq(receipts.id, denied.receiptId));
  const beside = await tx
    .select({ requestId: pendingRequests.requestId })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, turnRowId),
        ne(pendingRequests.requestId, denied.requestId),
        isNull(pendingRequests.settledReason),
        or(
          isNull(pendingRequests.settledAt),
          eq(pendingRequests.settledOutcome, "expired"),
        ),
        // One handed to a worker may have been acted on: the worker says.
        denied.parked ? undefined : isNull(pendingRequests.deliveredAt),
      ),
    );
  const ids = beside.map((row) => row.requestId);
  if (ids.length > 0) {
    await tx
      .update(pendingRequests)
      .set({ settledReason: REQUEST_CANCELLED_BY_DENIAL })
      .where(inArray(pendingRequests.requestId, ids));
  }
  if (denied.parked) {
    await cancelParkedRequests(
      tx,
      { sessionId, turnRowId },
      at,
      CANCELLED_BESIDE,
    );
    return ids;
  }
  if (ids.length === 0) return ids;
  // Settled now and not by the worker's word: a park under way would take an
  // unsettled one along.
  const cancelled = await tx
    .update(pendingRequests)
    .set({
      resolvedAt: sql`coalesce(${pendingRequests.resolvedAt}, ${at})`,
      settledAt: at,
      settledOutcome: "cancelled",
    })
    .where(
      and(
        inArray(pendingRequests.requestId, ids),
        isNull(pendingRequests.settledAt),
      ),
    )
    .returning({ receiptId: pendingRequests.answerReceiptId });
  const receiptIds = cancelled.flatMap(({ receiptId }) => receiptId ?? []);
  if (receiptIds.length > 0) {
    await tx
      .update(receipts)
      .set({ status: "failed", error: CANCELLED_BESIDE, updatedAt: at })
      .where(
        and(inArray(receipts.id, receiptIds), eq(receipts.status, "accepted")),
      );
  }
  return ids;
}

/** Stops the turn whose request was denied, once `closeOnDenial` closed them. */
export async function stopOnDenial(
  tx: Database,
  denied: {
    session: typeof sessions.$inferSelect;
    turnRowId: number;
    ownerId: string;
    requestId: string | null;
    actor: ReturnType<typeof receiptActorOf>;
    at: Date;
    /** The requests that closed beside it, whose cards say so. */
    beside: readonly string[];
  },
  sources: DenialSources,
): Promise<{ resumed: boolean }> {
  const { session, at, actor, requestId } = denied;
  const [turn] = await tx
    .select({
      id: turns.id,
      sequence: turns.sequence,
      status: turns.status,
      attemptId: turns.attemptId,
    })
    .from(turns)
    .where(eq(turns.id, denied.turnRowId));
  if (turn === undefined) throw new Error("the denied request has no turn");
  await sources.handingSessionStopped(tx, {
    sessionId: session.id,
    askedBy: null,
  });
  await interruptTurn(
    tx,
    {
      session,
      turn,
      principal: { requestId },
      ownerId: denied.ownerId,
      actor,
      at,
      reason: TURN_REQUEST_DENIED_REASON,
    },
    sources,
  );
  await settleRest(tx, session.id);
  await sources.notices.redrawParkedCards(tx, {
    sessionId: session.id,
    requestIds: denied.beside,
  });
  return {
    resumed: await goesOnWithWaiting(
      tx,
      session,
      { at, actor, requestId },
      sources,
    ),
  };
}

/**
 * What came while the park held the session, and goes on from a denial, runs
 * now that nothing holds it: with no answer to carry the parked turn on,
 * nothing else would wake it.
 */
async function goesOnWithWaiting(
  tx: Database,
  before: typeof sessions.$inferSelect,
  by: { at: Date; actor: ReceiptActor | null; requestId: string | null },
  sources: ContinuationSources,
): Promise<boolean> {
  if (!(await goesOnFromDenial(tx, before.id))) return false;
  // The interrupt may have resumed it for another group's answer.
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, before.id));
  if (session === undefined) return false;
  const woke = await closeParkedGroup(
    tx,
    session,
    { by: "input", ...by },
    sources,
  );
  return woke.outcome === "ok" && woke.resumed;
}

const SHOWN_INPUT_CHARS = 300;

/**
 * What goes ahead of a turn's input when calls were denied that no turn before
 * it was told of for good; null when none. The denial stopped its turn without
 * a word to the model, so nothing else tells it. While one stands, every turn
 * says so, whoever's it is; one a routine's run met is told to the turn after
 * it. A redelivery reads the same.
 */
export async function deniedLine(
  tx: Database,
  turn: { id: number; sessionId: string },
): Promise<string | null> {
  const session = sql`${turn.sessionId}::uuid`;
  // By when turns were handed out, not by their order: a request can outlive
  // the turns that ran after its own.
  const handed = sql`coalesce((SELECT t.delivery_started_at FROM turns t
    WHERE t.id = ${turn.id}), 'infinity')`;
  const denied = rowsOf<{ payload: { tool: string; input: unknown } }>(
    await tx.execute(sql`
      SELECT p.payload FROM pending_requests p
      WHERE p.session_id = ${session} AND p.settled_reason = ${REQUEST_DENIED}
        AND (p.request_id IN (
            SELECT d.request_id ${standingDenials(session, handed)})
          OR (p.answered_at < ${handed} AND NOT EXISTS (
            SELECT 1 FROM turns lt WHERE lt.session_id = p.session_id
              AND lt.delivery_started_at > p.answered_at
              AND lt.delivery_started_at < ${handed}
              AND NOT ${handedInVain(sql.raw("lt"))})))
      ORDER BY p.answered_at`),
  );
  if (denied.length === 0) return null;
  return [
    "A person refused these calls of yours, and your work was stopped there. None of them ran. Do not make them again, or reach the same end another way, unless a person's message asks for it:",
    ...denied.map(
      ({ payload: { tool, input } }) =>
        `- ${tool} ${JSON.stringify(input).slice(0, SHOWN_INPUT_CHARS)}`,
    ),
  ].join("\n");
}
