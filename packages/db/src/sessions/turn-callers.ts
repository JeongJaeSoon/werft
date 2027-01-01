import { GITHUB_LINK_TENANT } from "@werft-ai/contracts";
import { UNKNOWN_AUTHOR } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanupHid } from "./cleanup-hidden.ts";
import { inParts, TURNS_AT_ONCE } from "./in-parts.ts";
import { wordsFrom } from "./words-from.ts";

/** An author, and no turn: a row beside those of who wrote to the turns. */
export type Caller = { author: unknown; turn_id: null };

/** A session, and when what a later one read of its work was last written. */
type WorkBack = { session_id: string; written_at: string };

const SESSIONS_AT_ONCE = 100;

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
  LEFT JOIN linked_accounts l ON l.workspace_id = m.workspace_id
    AND l.provider = 'github' AND l.external_tenant = ${GITHUB_LINK_TENANT}
    AND l.external_user_id = m.author_id::text AND l.status = 'active'`;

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
 * The same of the sessions whose work came back to the turns, as of when it
 * was written.
 */
export async function callersBehind(
  db: Database,
  ids: readonly number[],
): Promise<Caller[]> {
  const callers: Caller[] = [];
  for (const some of inParts(await workBackTo(db, ids), SESSIONS_AT_ONCE)) {
    callers.push(
      ...rowsOf<Caller>(
        await db.execute(
          callersOf(
            sql`SELECT ${calledBy(sql`back.written_at`)} FROM ${timesOf(some)}
            JOIN turns r ON r.session_id = back.session_id
              AND r.started_at <= back.written_at`,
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
 * (`wordsFrom`), a fork's as of the checkpoint it copied. Beside what came back
 * and not within it: as one of its rows, each is estimated to cost what a
 * handoff does.
 */
const begunWith = (first: SQL) => sql`
  SELECT (e.value ->> 'session_id')::uuid AS session_id,
    f.created_at AS written_at
  FROM turns f
  CROSS JOIN jsonb_array_elements(f.talk_before -> 'earlier') e
  WHERE f.sequence = 1 AND ${first}
  UNION ALL
  SELECT w.source_id, least(f.created_at, cp.committed_at)
  FROM turns f
  JOIN ${wordsFrom} w ON w.session_id = f.session_id
  JOIN sessions own ON own.id = f.session_id
  LEFT JOIN checkpoints cp ON own.forked_from_session_id = w.source_id
    AND cp.session_id = w.source_id AND cp.revision = own.forked_from_revision
  WHERE f.sequence = 1 AND ${first}`;

const timesOf = (back: readonly WorkBack[]) => sql`
  unnest(${sql.param(back.map((one) => one.session_id))}::uuid[],
    ${sql.param(back.map((one) => one.written_at))}::timestamptz[])
    AS back (session_id, written_at)`;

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
          SELECT r.session_id, ${exactly(sql`max(r.written_at)`)} AS written_at
          FROM (SELECT b.session_id, b.written_at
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
          GROUP BY r.session_id`),
      ),
    );
  }
  // The latest of a session counts all that an earlier one does, so one is
  // taken again only for a later time, of which there are so many: it ends.
  const known = new Map<string, string>();
  while (found.length > 0) {
    const later = found.filter(({ session_id, written_at }) => {
      if (written_at <= (known.get(session_id) ?? "")) return false;
      known.set(session_id, written_at);
      return true;
    });
    found = [];
    for (const some of inParts(later, SESSIONS_AT_ONCE)) {
      found.push(
        ...rowsOf<WorkBack>(
          await db.execute(sql`
            SELECT r.session_id,
              ${exactly(sql`max(r.written_at)`)} AS written_at
            FROM (SELECT b.session_id, b.written_at
              FROM ${timesOf(some)}
              CROSS JOIN LATERAL (${backFrom(sql`back.session_id`)}) b
              WHERE b.shown_at <= back.written_at
              UNION ALL
              ${begunWith(
                sql`f.session_id = ANY(${sql.param(
                  some.map((one) => one.session_id),
                )}::uuid[])`,
              )}) r
            GROUP BY r.session_id`),
        ),
      );
    }
  }
  return [...known].map(([session_id, written_at]) => ({
    session_id,
    written_at,
  }));
}
