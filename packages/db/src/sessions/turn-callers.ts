import { GITHUB_LINK_TENANT } from "@werft-ai/contracts";
import { UNKNOWN_AUTHOR } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { inParts, TURNS_AT_ONCE } from "./in-parts.ts";

/** An author, and no turn: a row beside those of who wrote to the turns. */
type Caller = { author: unknown; turn_id: null };

/** A session, and when what came back of its work was last written. */
type WorkBack = { session_id: string; written_at: string };

const SESSIONS_AT_ONCE = 100;

const callersOf = (turns: SQL) => sql`
  SELECT DISTINCT CASE WHEN l.user_id IS NULL
      THEN ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb -> 0
      ELSE jsonb_build_object('kind', 'user', 'id', l.user_id) END AS author,
    NULL::bigint AS turn_id
  FROM (${turns}) t
  JOIN github_mentions m
    ON m.id = (t.requester_auth -> 'root' ->> 'mention_id')::uuid
  LEFT JOIN linked_accounts l ON l.workspace_id = m.workspace_id
    AND l.provider = 'github' AND l.external_tenant = ${GITHUB_LINK_TENANT}
    AND l.external_user_id = m.author_id::text AND l.status = 'active'`;

/** Who wrote the comment on GitHub each of the turns goes on for. */
export const turnCallers = (ids: readonly number[]) =>
  callersOf(sql`SELECT requester_auth FROM turns
    WHERE id = ANY(${sql.param(ids)}::bigint[])`);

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
          callersOf(sql`SELECT r.requester_auth FROM ${timesOf(some)}
            JOIN turns r ON r.session_id = back.session_id
              AND r.started_at <= back.written_at`),
        ),
      ),
    );
  }
  return callers;
}

/**
 * What came back of work handed on from `giver`: which session wrote it and
 * when, and when a turn was told of it. That turn is the last one stored
 * before then, in the same transaction (`markTold`).
 */
const backFrom = (giver: SQL) => sql`
  SELECT h.receiver_session_id AS session_id, h.ended_at AS written_at,
    h.end_told_at AS told_at
  FROM agent_handoffs h
  WHERE h.giver_session_id = ${giver} AND h.end_told_at IS NOT NULL
    AND h.receiver_session_id IS NOT NULL
  UNION ALL
  SELECT h.receiver_session_id, m.created_at, m.delivered_at
  FROM agent_handoffs h JOIN handoff_messages m ON m.handoff_id = h.id
  WHERE h.giver_session_id = ${giver} AND m.kind = 'question'
    AND m.delivered_at IS NOT NULL`;

const timesOf = (back: readonly WorkBack[]) => sql`
  unnest(${sql.param(back.map((one) => one.session_id))}::uuid[],
    ${sql.param(back.map((one) => one.written_at))}::timestamptz[])
    AS back (session_id, written_at)`;

/** A time to the microsecond, as text in the same order. */
const exactly = (at: SQL) =>
  sql`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * The sessions whose work came back to the turns, and those whose work had
 * come back to these by then. Most sessions handed nothing on, and read the
 * first statement alone. One statement that goes all the way is estimated so
 * high that PostgreSQL compiles it, which takes a second on any data.
 */
async function workBackTo(
  db: Database,
  ids: readonly number[],
): Promise<WorkBack[]> {
  const back: (WorkBack & { giver: string; told_at: string })[] = [];
  for (const some of inParts(ids, TURNS_AT_ONCE)) {
    back.push(
      ...rowsOf<(typeof back)[number]>(
        await db.execute(sql`
          SELECT giver.session_id AS giver, b.session_id,
            ${exactly(sql`b.written_at`)} AS written_at,
            ${exactly(sql`b.told_at`)} AS told_at
          FROM (SELECT DISTINCT session_id FROM turns
            WHERE id = ANY(${sql.param(some)}::bigint[])) giver
          CROSS JOIN LATERAL (${backFrom(sql`giver.session_id`)}) b`),
      ),
    );
  }
  let found: WorkBack[] = [];
  for (const some of inParts(back, SESSIONS_AT_ONCE)) {
    const all = (key: keyof (typeof back)[number]) =>
      sql.param(some.map((one) => one[key]));
    found.push(
      ...rowsOf<WorkBack>(
        await db.execute(sql`
          SELECT b.session_id, b.written_at
          FROM unnest(${all("giver")}::uuid[], ${all("session_id")}::uuid[],
            ${all("written_at")}::text[], ${all("told_at")}::timestamptz[])
            AS b (giver, session_id, written_at, told_at)
          WHERE (SELECT n.id FROM turns n
            WHERE n.session_id = b.giver AND n.created_at <= b.told_at
            ORDER BY n.sequence DESC LIMIT 1) = ANY(${sql.param(ids)}::bigint[])`),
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
            SELECT b.session_id,
              ${exactly(sql`max(b.written_at)`)} AS written_at
            FROM ${timesOf(some)}
            CROSS JOIN LATERAL (${backFrom(sql`back.session_id`)}) b
            WHERE b.told_at <= back.written_at
            GROUP BY b.session_id`),
        ),
      );
    }
  }
  return [...known].map(([session_id, written_at]) => ({
    session_id,
    written_at,
  }));
}
