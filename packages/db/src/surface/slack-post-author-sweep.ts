import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { expression } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { saidFromSlackSource } from "./slack-source-marks.ts";

/** How long a row is left before the sweep looks at it, again or first. */
export const SLACK_POST_AUTHOR_CHECK_MS = 24 * 60 * 60_000;

/**
 * Looks at the rows not looked at for a day, longest ago first, up to `limit`:
 * one whose post something still names is good for another day, and the rest
 * are deleted. Where a session's files came from is no such name: nothing
 * asks who wrote that message (`session_file_origins`). A row being written is passed over, and one read again is
 * written in the transaction that names it, so it is not taken for unused.
 * Returns how many went; a dry run counts them.
 */
export async function sweepSlackPostAuthors(
  db: Database,
  options: { limit: number; dryRun: boolean; checkMs?: number },
): Promise<number> {
  const checkMs = options.checkMs ?? SLACK_POST_AUTHOR_CHECK_MS;
  const row = {
    workspaceId: expression(sql`old.workspace_id`),
    teamId: expression(sql`old.team_id`),
    channelId: expression(sql`old.channel_id`),
    ts: expression(sql`old.ts`),
  };
  return db.transaction(async (tx) => {
    const old = rowsOf<{ at: string; known: boolean }>(
      await tx.execute(sql`
        WITH old AS MATERIALIZED (
          SELECT a.ctid, a.workspace_id, a.team_id, a.channel_id, a.ts
          FROM slack_post_authors a
          WHERE a.checked_at < now() - make_interval(secs => ${checkMs / 1000})
          ORDER BY a.checked_at LIMIT ${options.limit}
          FOR UPDATE SKIP LOCKED)
        SELECT old.ctid::text AS at, ${saidFromSlackSource(row)} AS known
        FROM old`),
    );
    // Locked above, so each row is still where it was.
    const among = (rows: readonly string[]) =>
      sql`ctid = ANY(${sql.param(rows)}::tid[])`;
    // Asked apart: every table in one statement costs enough to be compiled.
    const unused = rowsOf<{ at: string }>(
      await tx.execute(sql`
        SELECT old.ctid::text AS at FROM slack_post_authors old
        WHERE old.${among(old.flatMap(({ at, known }) => (known ? [] : [at])))}
          AND NOT EXISTS (
            SELECT 1 FROM task_proposal_sources p
            WHERE p.workspace_id = ${row.workspaceId}
              AND p.team_id = ${row.teamId} AND p.channel_id = ${row.channelId}
              AND p.ts = ${row.ts})
          AND NOT EXISTS (
            SELECT 1 FROM session_opened_files f
            WHERE f.workspace_id = ${row.workspaceId}
              AND f.team_id = ${row.teamId} AND f.channel_id = ${row.channelId}
              AND f.ts = ${row.ts})`),
    ).map(({ at }) => at);
    if (options.dryRun) return unused.length;
    const gone = new Set(unused);
    const used = old.flatMap(({ at }) => (gone.has(at) ? [] : [at]));
    await tx.execute(
      sql`UPDATE slack_post_authors SET checked_at = now() WHERE ${among(used)}`,
    );
    await tx.execute(
      sql`DELETE FROM slack_post_authors WHERE ${among(unused)}`,
    );
    return unused.length;
  });
}
