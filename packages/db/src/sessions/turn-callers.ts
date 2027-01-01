import { GITHUB_LINK_TENANT } from "@werft-ai/contracts";
import { UNKNOWN_AUTHOR } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { insideAgent } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { inParts, TURNS_AT_ONCE } from "./in-parts.ts";

/** An author, and no turn: a row beside those of who wrote to the turns. */
type Caller = { author: unknown; turn_id: null };

/** A session, and when what came back of its work was last written. */
type WorkBack = { session_id: string; written_at: string };

const SESSIONS_AT_ONCE = 100;

/** Whether account `l` is the one whoever wrote comment `m` linked. */
const linkedTo = (m: SQL, l: SQL) => sql`${l}.workspace_id = ${m}.workspace_id
    AND ${l}.provider = 'github' AND ${l}.external_tenant = ${GITHUB_LINK_TENANT}
    AND ${l}.external_user_id = ${m}.author_id::text AND ${l}.status = 'active'`;

const callersOf = (turns: SQL) => sql`
  SELECT DISTINCT CASE WHEN l.user_id IS NULL
      THEN ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb -> 0
      ELSE jsonb_build_object('kind', 'user', 'id', l.user_id) END AS author,
    NULL::bigint AS turn_id
  FROM (${turns}) t
  JOIN github_mentions m
    ON m.id = (t.requester_auth -> 'root' ->> 'mention_id')::uuid
  LEFT JOIN linked_accounts l ON ${linkedTo(sql`m`, sql`l`)}`;

/** Who wrote the comment on GitHub each of the turns goes on for. */
export const turnCallers = (ids: readonly number[]) =>
  callersOf(sql`SELECT requester_auth FROM turns
    WHERE id = ANY(${sql.param(ids)}::bigint[])`);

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
          SELECT b.session_id, ${exactly(sql`max(b.written_at)`)} AS written_at
          FROM (SELECT session_id, min(sequence) AS first,
              min(created_at) AS since,
              max(coalesce(ended_at, 'infinity')) AS until
            FROM turns WHERE id = ANY(${sql.param(some)}::bigint[])
            GROUP BY session_id) giver
          CROSS JOIN LATERAL (${backFrom(sql`giver.session_id`)}) b
          WHERE b.shown_at < giver.until AND b.shown_at >= least(giver.since,
            (SELECT p.ended_at FROM turns p
              WHERE p.session_id = giver.session_id AND p.sequence < giver.first
              ORDER BY p.sequence DESC LIMIT 1))
          GROUP BY b.session_id`),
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
            WHERE b.shown_at <= back.written_at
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
