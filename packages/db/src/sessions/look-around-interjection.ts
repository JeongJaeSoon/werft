import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import {
  attemptReadsOnly,
  causeOfTurn,
  turnCarriesRoutine,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, sessions, turns } from "../schema.ts";
import { recordYieldResumed } from "./boundary-stop.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";
import { recordEvent } from "./session-events.ts";

const INTERJECTING_KINDS: ReadonlySet<string> = new Set([
  "user",
  "slack_bot",
  "api_key",
]);

/**
 * When a person's, a Slack bot's or an API key's turn is the first of theirs
 * after a look-around run's turn on a worker that may write, the session has
 * stopped reading only: one `look_around_interjected` line on its stream and
 * one `interject_look_around` receipt, whatever the agent did on its own in
 * between. Nothing for a turn of the worker that only reads, which it does
 * still, nor for any other: it is written once for a look-around. Under the
 * session lock of the next-input that starts the turn.
 */
export async function recordLookAroundInterjected(
  tx: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
  turn: { id: number; sequence: number; requesterKind: string | null },
  now: Date,
): Promise<void> {
  if (
    turn.requesterKind === null ||
    !INTERJECTING_KINDS.has(turn.requesterKind)
  )
    return;
  const [session] = await tx
    .select({ ownerId: sessions.ownerId, agentId: agentReleases.agentId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (session === undefined) return;
  const { agentId } = session;
  const earlier = and(
    eq(turns.sessionId, sessionId),
    lt(turns.sequence, turn.sequence),
  );
  // The last such turn before this one that a worker ran.
  const [spoke] = await tx
    .select({ sequence: turns.sequence, attemptId: turns.attemptId })
    .from(turns)
    .where(
      and(
        earlier,
        isNotNull(turns.attemptId),
        inArray(turns.requesterKind, [...INTERJECTING_KINDS]),
      ),
    )
    .orderBy(sql`${turns.sequence} DESC`)
    .limit(1);
  // The last look-around turn it did not settle: one after it, or one its own
  // worker ran, which kept that worker reading only.
  const [looked] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        earlier,
        ne(turns.status, "queued"),
        spoke === undefined
          ? undefined
          : or(
              gt(turns.sequence, spoke.sequence),
              eq(turns.attemptId, sql`${spoke.attemptId}`),
            ),
        turnCarriesRoutine(
          sql`${turns.sessionId}`,
          sql`${turns.sequence}`,
          sql`${agentId}`,
          "look_around",
        ),
      ),
    )
    .orderBy(sql`${turns.sequence} DESC`)
    .limit(1);
  if (looked === undefined) return;
  if (await attemptReadsOnly(tx, { sessionId, attemptId, agentId })) return;
  const cause = await causeOfTurn(tx, {
    sessionId,
    turn: { sequence: looked.sequence },
  });
  if (cause?.id == null) return;
  await recordEvent(tx, {
    sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: "look_around_interjected",
      routine_id: cause.id,
      requester_kind: turn.requesterKind,
    },
    turnRowId: turn.id,
    now,
  });
  await insertSystemReceipt(tx, {
    id: randomUUID(),
    requestId: null,
    ownerId: session.ownerId,
    operation: "interject_look_around",
    targetRef: {
      session_id: sessionId,
      turn_id: String(turn.sequence),
      request_id: null,
    },
    status: "succeeded",
    result: {
      routine_id: cause.id,
      requester_kind: turn.requesterKind,
    },
  });
}

/** What the next-input that starts a turn records about it. */
export async function recordTurnStart(
  tx: Database,
  at: { sessionId: string; attemptId: string },
  turn: {
    id: number;
    sequence: number;
    requesterKind: string | null;
    requesterAuth: unknown;
  },
  now: Date,
): Promise<void> {
  await recordYieldResumed(tx, at.sessionId, turn, now);
  await recordLookAroundInterjected(tx, at, turn, now);
}
