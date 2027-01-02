import type { HandoffId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { hastenLines } from "./handoff-lines.ts";
import { stopHandoffs } from "./handoff-stops.ts";

// What the two agents wrote, taken out again with what it came from. The
// rows stay, so who handed what to whom, and how it ended, still reads.

/** The posts handoff `h` was asked with, as `p`, the `n`th. */
const ASKED = sql`jsonb_array_elements(h.asked_posts)
  WITH ORDINALITY AS asked (p, n)`;

/** Whether post `p` is deleted in Slack, or was. */
const GONE = sql`(NOT p ? 'text' OR (
  SELECT true FROM deleted_sources d
  WHERE d.workspace_id = h.workspace_id AND d.team_id = p ->> 'team_id'
    AND d.channel_id = p ->> 'channel_id' AND d.ts = p ->> 'ts') IS TRUE)`;

/**
 * What stays of the ask as its request is emptied: the other posts where one
 * of them is what was deleted, else nothing.
 */
const ASK_LEFT = sql`(
  SELECT CASE WHEN bool_or(${GONE}) AND NOT bool_and(${GONE})
    THEN jsonb_agg(CASE WHEN ${GONE} THEN p - 'text' ELSE p END ORDER BY n) END
  FROM ${ASKED})`;

/**
 * Empties the messages `which` picks out as `m`, of the handoffs as `h`, and
 * the title and the person's ask (`ASK_LEFT`) of one whose request is.
 * Returns how many messages it emptied.
 */
async function emptyMessages(tx: Database, which: SQL): Promise<number> {
  const emptied = rowsOf<{ handoff_id: HandoffId; kind: string }>(
    await tx.execute(sql`
      UPDATE handoff_messages m SET body = NULL
      FROM agent_handoffs h
      WHERE h.id = m.handoff_id AND m.body IS NOT NULL AND ${which}
      RETURNING m.handoff_id, m.kind`),
  );
  if (emptied.length > 0) {
    const ids = new Set(emptied.map(({ handoff_id }) => handoff_id));
    await hastenLines(tx, [...ids]);
  }
  const requests = emptied.filter(({ kind }) => kind === "request");
  if (requests.length > 0) {
    await tx.execute(sql`
      UPDATE agent_handoffs h SET title = NULL, asked_posts = ${ASK_LEFT}
      WHERE h.id IN (${sql.join(
        requests.map(({ handoff_id }) => sql`${handoff_id}::uuid`),
        sql`, `,
      )})`);
  }
  return emptied.length;
}

/** The same of the handoffs `which` picks out as `h`, the whole ask too. */
async function emptyHandoffs(tx: Database, which: SQL): Promise<number> {
  const emptied = await emptyMessages(tx, which);
  await tx.execute(sql`
    UPDATE agent_handoffs h SET asked_posts = NULL
    WHERE h.asked_posts IS NOT NULL AND ${which}`);
  return emptied;
}

/**
 * Whether the conversation or a session of handoff `h` is deleted by now. The
 * turn is a value, which is read by its key: an EXISTS may read every turn.
 */
const DELETED = sql`(
  (h.giver_turn_id IS NOT NULL AND (
    SELECT true FROM conversation_turns ct WHERE ct.id = h.giver_turn_id) IS NULL)
  OR EXISTS (SELECT 1 FROM session_cleanups c
    WHERE c.session_id IN (h.giver_session_id, h.receiver_session_id)
      AND c.state = 'purged'))`;

/**
 * Empties the ask of every handoff whose request is emptied, which empties the
 * title too, as far as it is not by now: by a release that did not know of
 * asks, or before another post of it was deleted. Read by that one's index.
 */
const emptyAsks = (db: Database, which: SQL) =>
  db.execute(sql`
    UPDATE agent_handoffs h
    SET asked_posts = CASE WHEN NOT ${DELETED} THEN ${ASK_LEFT} END
    FROM handoff_messages m
    WHERE h.asked_posts IS NOT NULL AND h.title IS NULL
      AND m.handoff_id = h.id AND m.kind = 'request' AND m.body IS NULL
      AND ${which}
      AND (${DELETED}
        OR (SELECT NOT bool_or(${GONE}) OR bool_or(${GONE} AND p ? 'text')
          FROM ${ASKED}))`);

/**
 * Empties the whole ask that the conversation turns `turns` picks out carried
 * out, as the message that asked is deleted: on what they handed on, and on
 * each copy of it, which a turn woken by what came back handed on in turn.
 * That work goes on, with what the agents wrote of it.
 */
export const emptyAsksOfTurns = (db: Database, turns: SQL) =>
  db.execute(sql`
    WITH RECURSIVE asked (id) AS (
      SELECT h.id FROM agent_handoffs h WHERE h.giver_turn_id IN (${turns})
      UNION SELECT h.id FROM asked
        JOIN handoff_wakes k ON k.handoff_id = asked.id
        JOIN agent_handoffs h ON h.giver_turn_id = k.turn_id)
    UPDATE agent_handoffs h SET asked_posts = NULL
    WHERE h.asked_posts IS NOT NULL AND h.id IN (SELECT id FROM asked)`);

/**
 * What a release that did not know of asks left of them. A turn emptied with
 * its message is the only one decided that says no reason.
 */
export async function emptyAsksLeft(db: Database): Promise<void> {
  await emptyAsks(db, sql`true`);
  await emptyAsksOfTurns(
    db,
    sql`SELECT ct.id FROM conversation_turns ct
      WHERE ct.decision IS NOT NULL AND ct.decision_reason IS NULL`,
  );
}

/** All of one handoff: the work rested on a message that is deleted. */
export const emptyHandoffWords = (
  tx: Database,
  id: HandoffId,
): Promise<number> => emptyMessages(tx, sql`h.id = ${id}::uuid`);

/** Those written by a turn that had read the Slack message, marked deleted. */
export async function emptyHandoffWordsOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
): Promise<number> {
  const holds = (list: "direct" | "inherited") =>
    sql`m.sources @> ${JSON.stringify({
      [list]: [
        { team_id: mark.teamId, channel_id: mark.channelId, ts: mark.ts },
      ],
    })}::jsonb`;
  const read = sql`h.workspace_id = ${mark.workspaceId}::uuid
    AND (${holds("direct")} OR ${holds("inherited")})`;
  const emptied = await emptyMessages(tx, read);
  await emptyAsks(tx, read);
  return emptied;
}

/** Those of the work a session handed on, or was handed. */
export const emptyHandoffWordsOfSession = (
  tx: Database,
  sessionId: string,
): Promise<number> =>
  emptyHandoffs(
    tx,
    sql`(h.giver_session_id = ${sessionId}::uuid
      OR h.receiver_session_id = ${sessionId}::uuid)`,
  );

/**
 * The conversation turns `turnIds` picks out are deleted: what they handed
 * on ends with no one to tell, and keeps no words.
 */
export async function forgetHandoffsOfTurns(
  tx: Database,
  turnIds: SQL,
): Promise<number> {
  await stopHandoffs(
    tx,
    sql`${agentHandoffs.giverTurnId} IN (${turnIds})`,
    "giver_stopped",
  );
  await emptyAsksOfTurns(tx, turnIds);
  return emptyHandoffs(tx, sql`h.giver_turn_id IN (${turnIds})`);
}
