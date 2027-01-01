import type { WaitAskerOfAgent } from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { parseTurnSequence } from "../control-shared.ts";
import { wokenTurns } from "../conversations/index.ts";
import { causeOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { agents, routines, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Whose clock a turn's "today" is read on: a routine's own zone, or the zone
 * of the person it works for. Null when it is no one's.
 */
type TurnClock = { timeZone: string } | { person: WaitAskerOfAgent } | null;

/** The clock, or that there is no such turn: its caller named it wrong. */
export type TurnClockRead = TurnClock | "turn_not_found";

type Asker = { kind: string | null; id: string | null };

function personOf(
  at: { workspaceId: string; agentId: string },
  { kind, id }: Asker,
): TurnClock {
  return id !== null && (kind === "user" || kind === "slack_user")
    ? { person: { ...at, askedBy: { kind, id } } }
    : null;
}

/**
 * A session's turn is on the clock of the input that caused it: the agent's
 * own turn after a routine's run is still that routine's. One sent from a
 * browser is on that browser's zone. `turnId` is the turn's public id, its
 * sequence in the session.
 */
export async function clockOfSessionTurn(
  db: Database,
  input: { sessionId: string; turnId: string },
): Promise<TurnClockRead> {
  const sequence = parseTurnSequence(input.turnId);
  if (sequence === null) return "turn_not_found";
  const { sessionId } = input;
  const cause = await causeOfTurn(db, { sessionId, turn: { sequence } });
  if (cause === null) {
    // No such turn, or the agent's own with nobody's before it.
    const found = await db
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
      .limit(1);
    return found.length === 0 ? "turn_not_found" : null;
  }
  if (cause.kind === "routine") {
    const [routine] = await db
      .select({ timeZone: routines.timeZone })
      .from(routines)
      .where(sql`${routines.id}::text = ${cause.id}`)
      .limit(1);
    return routine ?? null;
  }
  const { kind, id } = cause;
  if (kind !== null && id !== null) {
    // The zone sent with their word, which the cause itself is unless it only
    // carries it on. None beside it: they wrote elsewhere, or none was sent.
    const [word] = await db
      .select({ timeZone: turns.timeZone })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, sessionId),
          lte(turns.sequence, cause.sequence),
          eq(turns.requesterKind, kind),
          eq(turns.requesterId, id),
          or(isNull(turns.askedSequence), isNotNull(turns.timeZone)),
        ),
      )
      .orderBy(desc(turns.sequence))
      .limit(1);
    if (word?.timeZone) return { timeZone: word.timeZone };
  }
  const [agent] = await db
    .select({ workspaceId: agents.workspaceId, agentId: agents.id })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, sessionId));
  return agent === undefined ? null : personOf(agent, cause);
}

/** The sequence of the turn an attempt is running, or ran last. */
export async function lastTurnOfAttempt(
  db: Database,
  at: { sessionId: string; attemptId: string },
): Promise<number | null> {
  const [turn] = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(eq(turns.sessionId, at.sessionId), eq(turns.attemptId, at.attemptId)),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  return turn?.sequence ?? null;
}

/**
 * A conversation turn a routine's run opened is on the routine's clock. Any
 * other is on that of whoever it answers, or was woken for, and one nobody
 * called for goes by the last person its topic answered. What they wrote in a
 * browser brings that browser's zone; what they wrote in Slack brings none.
 */
export async function clockOfConversationTurn(
  db: Database,
  turnId: string,
): Promise<TurnClockRead> {
  const [turn] = rowsOf<{
    workspace_id: string;
    agent_id: string;
    time_zone: string | null;
    kind: string | null;
    id: string | null;
  }>(
    await db.execute(sql`
      SELECT t.workspace_id::text AS workspace_id, t.agent_id::text AS agent_id,
        coalesce((SELECT r.time_zone FROM routines r
          WHERE r.id = CASE WHEN t.requester_kind = 'routine'
            THEN t.requester_id::uuid
            -- The turn that reads a channel for a run is the agent's own.
            ELSE (SELECT run.routine_id FROM look_around_channels c
              JOIN routine_runs run ON run.id = c.run_id
              WHERE c.turn_id = t.id) END),
          CASE WHEN woke.turn_id IS NULL THEN (
            SELECT i.time_zone FROM conversation_turn_queue q
            JOIN conversation_inputs i ON i.id = q.input_id
            WHERE q.turn_id =
              CASE WHEN own.id IS NULL THEN before.turn_id ELSE t.id END)
          -- Asked for in the web DM: no Slack post is behind it.
          WHEN woke.source_ts IS NULL THEN (
            SELECT i.time_zone FROM conversation_inputs i
            WHERE i.topic_id = t.topic_id AND i.client_message_id IS NOT NULL
              AND i.requester_kind = woke.asked_by_kind
              AND i.requester_id = woke.asked_by_id
              AND i.received_at <= t.created_at
            ORDER BY i.seq DESC LIMIT 1)
          END) AS time_zone,
        coalesce(woke.asked_by_kind, own.kind, before.kind) AS kind,
        coalesce(woke.asked_by_id, own.id, before.id) AS id
      FROM conversation_turns t
      LEFT JOIN ${wokenTurns} woke ON woke.turn_id = t.id
      LEFT JOIN LATERAL (${askerOf(sql`t`)}) own ON true
      LEFT JOIN LATERAL (
        SELECT asked.kind, asked.id, earlier.id AS turn_id
        FROM conversation_turns earlier, LATERAL (${askerOf(sql`earlier`)}) asked
        WHERE earlier.topic_id = t.topic_id
          AND earlier.created_at <= t.created_at
        ORDER BY earlier.created_at DESC LIMIT 1
      ) before ON true
      WHERE t.id = ${turnId}::uuid
      LIMIT 1`),
  );
  if (turn === undefined) return "turn_not_found";
  if (turn.time_zone !== null) return { timeZone: turn.time_zone };
  return personOf(
    { workspaceId: turn.workspace_id, agentId: turn.agent_id },
    turn,
  );
}

/** Who a turn's own row says asked for it: no row for a turn of no person. */
const askerOf = (turn: ReturnType<typeof sql>) => sql`
  SELECT CASE WHEN ${turn}.slack_subject ->> 'slackUserId' IS NOT NULL
      THEN 'slack_user' ELSE ${turn}.requester_kind END AS kind,
    coalesce(${turn}.slack_subject ->> 'slackUserId', ${turn}.requester_id) AS id
  WHERE ${turn}.slack_subject ->> 'slackUserId' IS NOT NULL
    OR ${turn}.requester_kind IN ('user', 'slack_user')`;
