import { type Column, type GetColumnData, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, type turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { CLOSE } from "./drain.ts";
import type { SessionAlias } from "./session-fragments.ts";

// What a session row says, as another domain's statement reads it: one
// statement, one snapshot. A builder statement over several tables names a
// table of this domain and its columns with the functions here, which give
// the text the table and the column give it there, each column read as its
// own values are read.

type StoredSourceSet = NonNullable<(typeof turns.$inferSelect)["sources"]>;

/** `c` as a builder statement over several tables writes it, read as `c` reads. */
export const columnAsJoined = <C extends Column>(c: C) =>
  sql`${c}`.mapWith(c) as SQL<GetColumnData<C>>;

/** The sessions table as a builder statement joins it, and its columns. */
export const sessionsJoined = () => ({
  table: sql`${sessions}`,
  id: columnAsJoined(sessions.id),
  ownerId: columnAsJoined(sessions.ownerId),
});

/** The outer statement's sessions rows under `as`, as its FROM names them. */
export const fromSessions = (as: "s") => sql`FROM sessions ${sql.raw(as)}`;

/**
 * `session`'s row joined to the outer statement, under `as`; the table
 * spelled quoted when `quoted`, as a statement that interpolates it has it.
 */
export const joinSession = (
  as: "s" | "sessions",
  session: "l.session_id" | "l2.session_id" | "session_links.session_id",
  quoted = false,
) => {
  const at = sql.raw(as);
  const of = sql.raw(session);
  const table = quoted ? sql`${sessions}` : sql.raw("sessions");
  return as === "sessions"
    ? sql`JOIN ${table} ON ${at}.id = ${of}`
    : sql`JOIN ${table} ${at} ON ${at}.id = ${of}`;
};

/**
 * The conversation of the session the outer row's `"session_id"` names, if
 * any: a scalar subquery.
 */
export const parentConversationOf = (session: '"session_id"') =>
  sql`(SELECT s.parent_conversation_id FROM sessions s
               WHERE s.id = ${sql.raw(session)})`;

/**
 * Why closed task `session` closed: its own close reason; else completed
 * when its owner closed it (an accepted or succeeded close receipt); else
 * abandoned.
 */
export const taskCloseReason = (session: SessionAlias) =>
  sql`CASE WHEN ${session}.task_closed_reason IS NOT NULL
            THEN ${session}.task_closed_reason
          WHEN EXISTS (
            SELECT 1 FROM idempotency_keys k
            JOIN receipts r ON r.id = k.receipt_id
            WHERE k.principal = ${session}.owner_id::text
              AND k.operation = ${CLOSE}
              AND k.resource = ${session}.id::text
              AND r.status IN ('accepted', 'succeeded')
          ) THEN 'completed' ELSE 'abandoned' END`;

/**
 * The direct sources of `sessionId`'s first message, when its title was cut
 * or made from that message (derived or generated) and the message has a
 * list of them; none otherwise.
 */
export async function titleSources(
  tx: Database,
  sessionId: string,
): Promise<{ sources: StoredSourceSet } | undefined> {
  const [title] = rowsOf<{ sources: StoredSourceSet }>(
    await tx.execute(sql`
                  SELECT jsonb_build_object(
                    'direct', tt.sources -> 'direct', 'inherited', '[]'::jsonb
                  ) AS sources
                  FROM sessions s
                  JOIN turns tt ON tt.session_id = s.id AND tt.sequence = 1
                  WHERE s.id = ${sessionId}
                    AND s.title_source IN ('derived', 'generated')
                    AND jsonb_typeof(tt.sources -> 'direct') = 'array'`),
  );
  return title;
}
