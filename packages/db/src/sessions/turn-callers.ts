import { GITHUB_LINK_TENANT } from "@werft-ai/contracts";
import { UNKNOWN_AUTHOR } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { insideAgent } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanupHid } from "./cleanup-hidden.ts";
import { givenWith } from "./counted-turns.ts";
import { inParts, TURNS_AT_ONCE } from "./in-parts.ts";
import { wordsFrom } from "./words-from.ts";

/** An author, and no turn: a row beside those of who wrote to the turns. */
export type Caller = { author: unknown; turn_id: null };

/**
 * A session, and when what a later one read of its work was last written: of a
 * fork, by its checkpoint, through which turn.
 */
type WorkBack = {
  session_id: string;
  written_at: string;
  through: number | null;
};

const SESSIONS_AT_ONCE = 100;

/** Whether account `l` is the one whoever wrote comment `m` linked. */
const linkedTo = (m: SQL, l: SQL) => sql`${l}.workspace_id = ${m}.workspace_id
    AND ${l}.provider = 'github' AND ${l}.external_tenant = ${GITHUB_LINK_TENANT}
    AND ${l}.external_user_id = ${m}.author_id::text AND ${l}.status = 'active'`;

/**
 * Who called for the turns on GitHub, of rows of their columns. What a purge
 * empties is asked of the comment's own row, which goes on to name a later turn
 * of the session where its work goes on: of a session cleaned up, every comment
 * there was by `until` counts, beside the others and not for each, which is
 * estimated too high. What was kept of them before
 * (`unknown-callers.ts`) is one more that is not known.
 */
const callersOf = (turns: SQL, kept = true) => sql`
  SELECT DISTINCT CASE WHEN l.user_id IS NULL
      THEN ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb -> 0
      ELSE jsonb_build_object('kind', 'user', 'id', l.user_id) END AS author,
    NULL::bigint AS turn_id
  FROM (SELECT found.* FROM (${turns}) t CROSS JOIN LATERAL (
    SELECT c.workspace_id, c.author_id FROM github_mentions c
    WHERE c.id = (t.requester_auth -> 'root' ->> 'mention_id')::uuid
    UNION ALL
    SELECT c.workspace_id, c.author_id FROM github_mentions c
    WHERE t.requester_auth IS NULL AND c.session_id = t.session_id
      AND c.turn_sequence = t.sequence
    UNION ALL
    SELECT NULL::uuid, NULL::bigint WHERE ${kept} AND t.caller_unknown) found
    UNION ALL
    SELECT c.workspace_id, c.author_id FROM (${turns}) t
    JOIN github_mentions c ON c.session_id = t.session_id
      AND c.received_at <= t.until
    WHERE t.requester_auth IS NULL
      AND ${sessionCleanupHid(sql`t.session_id`)}) m
  LEFT JOIN linked_accounts l ON ${linkedTo(sql`m`, sql`l`)}`;

const calledBy = (until: SQL) => sql`r.session_id, r.sequence, r.requester_auth,
  r.caller_unknown, ${until} AS until`;

/**
 * Who wrote the comment on GitHub each of the turns goes on for; but for
 * `kept`, with none for what was kept of one.
 */
export const turnCallers = (ids: readonly number[], kept = true) =>
  callersOf(
    sql`SELECT ${calledBy(sql`'infinity'::timestamptz`)} FROM turns r
    WHERE r.id = ANY(${sql.param(ids)}::bigint[])`,
    kept,
  );

/**
 * Whether whoever wrote each of these comments on GitHub is known, by the
 * account they linked, to be somebody inside the agent now.
 */
export async function callersInside(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  mentionIds: readonly string[],
): Promise<boolean> {
  const [row] = rowsOf<{ inside: boolean | null }>(
    await db.execute(sql`
      SELECT bool_and(l.user_id IS NOT NULL AND ${insideAgent(
        db,
        agent.workspaceId,
        sql`l.user_id`,
        agent.agentId,
      )}) AS inside
      FROM unnest(${sql.param(mentionIds)}::uuid[]) AS called (id)
      LEFT JOIN github_mentions m ON m.id = called.id
      LEFT JOIN linked_accounts l ON ${linkedTo(sql`m`, sql`l`)}`),
  );
  return row?.inside === true;
}

/**
 * The same of the sessions whose work came back to the turns, as of when it
 * was written: of the turns run by then, and those whose input one of them was
 * given (`givenWith`).
 */
export async function callersBehind(
  db: Database,
  ids: readonly number[],
): Promise<Caller[]> {
  const callers: Caller[] = [];
  for (const some of inParts(await workBackTo(db, ids), SESSIONS_AT_ONCE)) {
    const given = await givenWith(
      db,
      sql`SELECT r.session_id, r.sequence, r.prepended_turn
        FROM ${timesOf(some)} JOIN turns r ON ${RAN_BY_THEN}`,
    );
    callers.push(
      ...rowsOf<Caller>(
        await db.execute(
          callersOf(
            sql`SELECT ${calledBy(sql`back.written_at`)} FROM ${timesOf(some)}
            JOIN turns r ON ${RAN_BY_THEN}
            UNION ALL
            SELECT ${calledBy(sql`back.written_at`)} FROM ${timesOf(some)}
            JOIN turns r ON r.session_id = back.session_id
              AND r.id = ANY(${sql.param(given)}::bigint[])`,
          ),
        ),
      ),
    );
  }
  return callers;
}

/**
 * What came back of work handed on from `giver`: which session wrote it and
 * when, and since when a turn of the giver may read it. `read_handoffs` shows
 * what a turn was told of, and work the giver stopped as soon as it did.
 */
const backFrom = (giver: SQL) => sql`
  SELECT h.receiver_session_id AS session_id, h.ended_at AS written_at,
    CASE h.end_reason WHEN 'giver_stopped' THEN h.ended_at
      ELSE h.end_told_at END AS shown_at
  FROM agent_handoffs h
  WHERE h.giver_session_id = ${giver} AND h.receiver_session_id IS NOT NULL
  UNION ALL
  SELECT h.receiver_session_id, m.created_at, m.delivered_at
  FROM agent_handoffs h JOIN handoff_messages m ON m.handoff_id = h.id
  WHERE h.giver_session_id = ${giver} AND m.kind = 'question'
    AND m.delivered_at IS NOT NULL`;

/**
 * What the sessions `first` picks by their first turn `f` began with: of the
 * threads before them, and of the session each goes on from or is a fork of
 * (`wordsFrom`), a fork's through the turn whose checkpoint it copied: turns
 * are told apart by their number, which no clock has a part in. Beside what came back
 * and not within it: as one of its rows, each is estimated to cost what a
 * handoff does.
 */
const begunWith = (first: SQL) => sql`
  SELECT (e.value ->> 'session_id')::uuid AS session_id,
    f.created_at AS written_at, NULL::int AS through
  FROM turns f
  CROSS JOIN jsonb_array_elements(f.talk_before -> 'earlier') e
  WHERE f.sequence = 1 AND ${first}
  UNION ALL
  SELECT w.source_id, CASE WHEN held.sequence IS NULL
      THEN least(f.created_at, cp.committed_at)
      ELSE greatest(held.started_at, cp.committed_at) END, held.sequence
  FROM turns f
  JOIN ${wordsFrom} w ON w.session_id = f.session_id
  JOIN sessions own ON own.id = f.session_id
  LEFT JOIN checkpoints cp ON own.forked_from_session_id = w.source_id
    AND cp.session_id = w.source_id AND cp.revision = own.forked_from_revision
  LEFT JOIN turns held ON held.id = cp.turn_id
  WHERE f.sequence = 1 AND ${first}`;

const timesOf = (back: readonly WorkBack[]) => sql`
  unnest(${sql.param(back.map((one) => one.session_id))}::uuid[],
    ${sql.param(back.map((one) => one.written_at))}::timestamptz[],
    ${sql.param(back.map((one) => one.through))}::int[])
    AS back (session_id, written_at, through)`;

/** That turn `r` is of the session `back`, and had begun by what was read. */
const RAN_BY_THEN = sql`r.session_id = back.session_id
  AND CASE WHEN back.through IS NULL THEN r.started_at <= back.written_at
    ELSE r.sequence <= back.through AND r.started_at IS NOT NULL END`;

/** A time to the microsecond, as text in the same order. */
const exactly = (at: SQL) =>
  sql`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * The sessions whose work the turns, one after another, were the first that may
 * have read, and those whose work these may have read by then. What is shown
 * between two turns is the later one's. Most sessions handed nothing on, and
 * read the first statement alone. One statement that goes all the way is
 * estimated so high that PostgreSQL compiles it, which takes a second on any
 * data.
 */
async function workBackTo(
  db: Database,
  ids: readonly number[],
): Promise<WorkBack[]> {
  let found: WorkBack[] = [];
  for (const some of inParts(ids, TURNS_AT_ONCE)) {
    found.push(
      ...rowsOf<WorkBack>(
        await db.execute(sql`
          SELECT r.session_id, r.through,
            ${exactly(sql`max(r.written_at)`)} AS written_at
          FROM (SELECT b.session_id, b.written_at, NULL::int AS through
            FROM (SELECT session_id, min(sequence) AS first,
                min(created_at) AS since,
                max(coalesce(ended_at, 'infinity')) AS until
              FROM turns WHERE id = ANY(${sql.param(some)}::bigint[])
              GROUP BY session_id) giver
            CROSS JOIN LATERAL (${backFrom(sql`giver.session_id`)}) b
            WHERE b.shown_at < giver.until AND b.shown_at >= least(giver.since,
              (SELECT p.ended_at FROM turns p
                WHERE p.session_id = giver.session_id
                  AND p.sequence < giver.first
                ORDER BY p.sequence DESC LIMIT 1))
            UNION ALL
            ${begunWith(sql`f.id = ANY(${sql.param(some)}::bigint[])`)}) r
          GROUP BY r.session_id, r.through`),
      ),
    );
  }
  // The latest of a session counts all that an earlier one does, so one is
  // taken again only for a later time, of which there are so many: it ends.
  const known = new Map<string, WorkBack>();
  while (found.length > 0) {
    const later = found.filter((one) => {
      const key = `${one.session_id} ${one.through}`;
      if (one.written_at <= (known.get(key)?.written_at ?? "")) return false;
      known.set(key, one);
      return true;
    });
    found = [];
    for (const some of inParts(later, SESSIONS_AT_ONCE)) {
      found.push(
        ...rowsOf<WorkBack>(
          await db.execute(sql`
            SELECT r.session_id, r.through,
              ${exactly(sql`max(r.written_at)`)} AS written_at
            FROM (SELECT b.session_id, b.written_at, NULL::int AS through
              FROM ${timesOf(some)}
              CROSS JOIN LATERAL (${backFrom(sql`back.session_id`)}) b
              WHERE b.shown_at <= back.written_at
              UNION ALL
              ${begunWith(
                sql`f.session_id = ANY(${sql.param(
                  some.map((one) => one.session_id),
                )}::uuid[])`,
              )}) r
            GROUP BY r.session_id, r.through`),
        ),
      );
    }
  }
  return [...known.values()];
}
