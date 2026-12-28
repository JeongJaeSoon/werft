import type { SessionId } from "@werft-ai/contracts";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type Condition,
  condition,
  type Expression,
  held,
  joinOn,
  missing,
  type SourcesColumn,
  sourcesColumn,
} from "./session-fragments.ts";

/** The sources of the session's latest turn that has any. */
export async function latestTurnSources(
  tx: Database,
  sessionId: SessionId,
): Promise<unknown> {
  const [latest] = await tx
    .select({ sources: turns.sources })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), isNotNull(turns.sources)))
    .orderBy(desc(turns.sequence))
    .limit(1);
  return latest?.sources;
}

/**
 * Joins the turn an input became, aliased `t`, and its session, `s`;
 * `of` keeps the session's own turns, of the input's workspace.
 */
export const inputTurnOfSession = (input: {
  turnId: Expression;
  workspaceId: Expression;
  sessionId: SessionId;
}) => ({
  join: joinOn(sql`JOIN turns t ON t.id = ${input.turnId}
      JOIN sessions s ON s.id = t.session_id`),
  of: condition(sql`t.session_id = ${input.sessionId}::uuid
        AND ${input.workspaceId} = s.workspace_id`),
});

/** Holds the session row against a new input naming its sources. */
export async function shareSessionForSources(
  tx: Database,
  sessionId: SessionId,
): Promise<void> {
  await tx.execute(
    sql`SELECT 1 FROM sessions WHERE id = ${sessionId}::uuid FOR SHARE`,
  );
}

/** Holds the session row for update while an input names its sources. */
export async function lockSessionForSourceInput(
  tx: Database,
  sessionId: SessionId,
): Promise<void> {
  await tx.execute(
    sql`SELECT 1 FROM sessions WHERE id = ${sessionId}::uuid FOR UPDATE`,
  );
}

/**
 * Whether a turn of the workspace has sources `holds` tests true, or one a
 * session carries on from another. Each table is asked by itself, so that the
 * planner takes its index.
 */
export const turnsHoldPlace = (
  holds: (column: SourcesColumn) => Condition,
  workspaceId: Expression,
) => {
  const among = (table: "turns" | "session_carried_turns") => sql`EXISTS (
    SELECT 1 FROM ${sql.raw(table)} st JOIN sessions ss ON ss.id = st.session_id
    WHERE st.sources IS NOT NULL
      AND ${held(holds(sourcesColumn("st.sources")))}
      AND ss.workspace_id = ${workspaceId})`;
  return condition(
    sql`(${among("turns")} OR ${among("session_carried_turns")})`,
  );
};

/**
 * Rewrites, as `rename` gives them, the sources of the session's turns that
 * `holds` tests true, each row held for update.
 */
export async function renameTurnSources(
  tx: Database,
  sessionId: SessionId,
  holds: (column: SourcesColumn) => Condition,
  rename: (stored: unknown) => unknown,
): Promise<void> {
  // Without the caller's condition no turn is read, held or written.
  const held = holds?.(sourcesColumn("turns.sources"));
  if (missing(held)) return;
  const rows = rowsOf<{ id: string; sources: unknown }>(
    await tx.execute(sql`
        SELECT id::text, sources FROM turns
        WHERE session_id = ${sessionId}::uuid AND sources IS NOT NULL
          AND ${held}
        FOR UPDATE`),
  );
  for (const row of rows) {
    await tx.execute(sql`
        UPDATE turns SET sources = ${JSON.stringify(rename(row.sources))}::jsonb
        WHERE id = ${row.id}::bigint`);
  }
}

/**
 * Rewrites, as `name` gives them, the sources of the turn and of every turn
 * of its session after it.
 */
export async function nameTurnSourcesFrom(
  tx: Database,
  from: { sessionId: string; turnRowId: number },
  name: (
    stored: unknown,
    turnRowId: number,
  ) => (typeof turns.$inferSelect)["sources"],
): Promise<void> {
  const rows = await tx
    .select({ id: turns.id, sources: turns.sources })
    .from(turns)
    .where(
      sql`${turns.sessionId} = ${from.sessionId}::uuid AND ${turns.id} >= ${from.turnRowId}`,
    );
  for (const row of rows) {
    await tx
      .update(turns)
      .set({ sources: name(row.sources, row.id) })
      .where(eq(turns.id, row.id));
  }
}

/**
 * Has the collection of stored objects look again at the workspace's sessions
 * a turn of which names the source directly, one it had settled included.
 */
export async function collectObjectsAgain(
  tx: Database,
  workspaceId: string,
  source: { team_id: string; channel_id: string; ts: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE sessions SET checkpoint_collection_settled_at = NULL
    WHERE workspace_id = ${workspaceId}::uuid
      AND checkpoint_collection_settled_at IS NOT NULL
      AND id IN (SELECT t.session_id FROM turns t
        WHERE t.sources @> ${JSON.stringify({ direct: [source] })}::jsonb)`);
}

/** The same for sessions known by id. */
export async function collectObjectsOfSessionsAgain(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  await tx.execute(sql`
    UPDATE sessions SET checkpoint_collection_settled_at = NULL
    WHERE id = ANY(${sql.param(sessionIds)}::uuid[])
      AND checkpoint_collection_settled_at IS NOT NULL`);
}
