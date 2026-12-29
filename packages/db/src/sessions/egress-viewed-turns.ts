import type { SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sessionShownTo } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/** What tells lines of addresses apart. */
type AddressLine = {
  agent_id: string | null;
  host: string;
  port: number;
  route?: string;
  route_ref?: string;
  network?: string;
  /** Only what was refused from the one to the other. */
  first_at?: string;
  asked_at?: string;
};

/**
 * The turns of each line, by its place among `lines`, of the sessions `viewer`
 * may view; undefined where they may view none. `counted` counts the turns of
 * each `line.n` and `r.session_id`, reading the lines as `line`.
 */
export async function viewedTurns(
  db: Database,
  viewer: SessionViewer,
  lines: readonly AddressLine[],
  counted: SQL,
): Promise<(number | undefined)[]> {
  if (lines.length === 0) return [];
  const rows = rowsOf<{ n: number; turns: number | string }>(
    await db.execute(sql`
      WITH line AS MATERIALIZED (
        SELECT * FROM json_to_recordset(${JSON.stringify(
          lines.map((line, n) => ({ ...line, n })),
        )}::json) AS x(n integer, agent_id uuid, host text, port integer,
          route text, route_ref text, network text, first_at timestamptz,
          asked_at timestamptz)
      ), of_line AS MATERIALIZED (${counted}), shown AS MATERIALIZED (
        -- Asked once a session, however many of the lines are its.
        SELECT ${sessions.id} AS id FROM ${sessions}
        WHERE ${sessions.id} IN (SELECT o.session_id FROM of_line o)
          AND ${sessionShownTo(db, viewer)}
      )
      SELECT o.n, sum(o.turns) AS turns
      FROM of_line o JOIN shown ON shown.id = o.session_id
      GROUP BY o.n`),
  );
  const found = new Map(rows.map((row) => [Number(row.n), Number(row.turns)]));
  return lines.map((_, n) => found.get(n));
}
