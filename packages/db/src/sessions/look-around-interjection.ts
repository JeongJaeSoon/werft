import { randomUUID } from "node:crypto";
import { and, eq, lt, ne, sql } from "drizzle-orm";
import { causeIsLookAround, causeOfTurn } from "../github/index.ts";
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
 * When a person's, a Slack bot's or an API key's turn starts right after a
 * look-around run's turn (or the agent's own after one), the session stops
 * reading only: one `look_around_interjected` line on its stream and one
 * `interject_look_around` receipt. Nothing for any other turn, so it is
 * written once: the turn after it is caused by that person. Under the session
 * lock of the next-input that starts the turn.
 */
export async function recordLookAroundInterjected(
  tx: Database,
  sessionId: string,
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
  const [before] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        ne(turns.status, "queued"),
        lt(turns.sequence, turn.sequence),
      ),
    )
    .orderBy(sql`${turns.sequence} DESC`)
    .limit(1);
  if (before === undefined) return;
  const cause = await causeOfTurn(tx, {
    sessionId,
    turn: { sequence: before.sequence },
  });
  if (cause?.id == null) return;
  if (!(await causeIsLookAround(tx, cause, session.agentId))) return;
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
  sessionId: string,
  turn: {
    id: number;
    sequence: number;
    requesterKind: string | null;
    requesterAuth: unknown;
  },
  now: Date,
): Promise<void> {
  await recordYieldResumed(tx, sessionId, turn, now);
  await recordLookAroundInterjected(tx, sessionId, turn, now);
}
