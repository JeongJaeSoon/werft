// Test fixtures only. Every agent is made with a manager row, checked at
// commit, so a fixture agent comes with one in the same transaction: by
// default a team with no members, which gives no one authority.
import { randomUUID } from "node:crypto";
import { getTableColumns, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentAdmins, agentAdminTeams, agents } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

export type FixtureAdmin = { userId: string } | { teamId: string };

/** Inserts the agent and its manager row in one transaction; returns its id. */
export async function fixtureAgent(
  db: Database,
  values: Omit<typeof agents.$inferInsert, "managingTeamId"> & {
    /** Of an agent; the assistant's is made for it. */
    managingTeamId?: string | null;
  },
  admin?: FixtureAdmin,
): Promise<string> {
  // Only the columns given are named, so a test on the schema of a migration
  // before a newer agents column still makes its agent.
  const columns = getTableColumns(agents);
  const closed =
    values.kind === "assistant"
      ? ({
          githubEnabled: false,
          packagesEnabled: false,
          dockerPolicy: "blocked",
        } as const)
      : {};
  const given = Object.entries({ ...closed, ...values }).flatMap(
    ([key, value]) => {
      const column = columns[key as keyof typeof columns];
      return value === undefined || !column ? [] : [{ column, value }];
    },
  );
  return db.transaction(async (tx) => {
    const [inserted] = rowsOf<{ id: string; workspace_id: string }>(
      await tx.execute(sql`
        INSERT INTO ${agents} (${sql.join(
          given.map(({ column }) => sql.identifier(column.name)),
          sql`, `,
        )})
        VALUES (${sql.join(
          given.map(({ column, value }) => sql.param(value, column)),
          sql`, `,
        )})
        RETURNING id, workspace_id`),
    );
    if (!inserted) throw new Error("fixture agent not inserted");
    const row = { id: inserted.id, workspaceId: inserted.workspace_id };
    if (values.kind === "assistant") return row.id;
    // Its trigger writes this row, save where the test turned triggers off.
    const [off] = rowsOf<{ off: boolean }>(
      await tx.execute(
        sql`SELECT current_setting('session_replication_role') = 'replica' AND to_regclass('agent_team_periods') IS NOT NULL AS off`,
      ),
    );
    if (off?.off) {
      await tx.execute(
        sql`INSERT INTO agent_team_periods (agent_id, workspace_id, team_id, started_at)
            SELECT id, workspace_id, managing_team_id, '-infinity' FROM agents WHERE id = ${row.id}`,
      );
    }
    if (admin && "userId" in admin) {
      await tx.insert(agentAdmins).values({
        workspaceId: row.workspaceId,
        agentId: row.id,
        userId: admin.userId,
      });
      return row.id;
    }
    let teamId = admin?.teamId;
    if (!teamId) {
      teamId = randomUUID();
      // Named columns, not a drizzle insert: that names every column of
      // today's schema, and a test on a database migrated only part way has
      // not got the newest ones.
      await tx.execute(
        sql`INSERT INTO member_teams (id, workspace_id, name)
            VALUES (${teamId}, ${row.workspaceId}, ${`admins-${row.id}`})`,
      );
    }
    await tx
      .insert(agentAdminTeams)
      .values({ workspaceId: row.workspaceId, agentId: row.id, teamId });
    return row.id;
  });
}

/**
 * Turns one raw `INSERT INTO agents …` statement (optionally after a WITH list,
 * without RETURNING) into a single statement that also gives each inserted
 * agent a new team with no members as its owner, so it holds in autocommit.
 * A row an upsert only updated (xmax <> 0) already had its owner and gets none.
 */
export function withAdminTeam(insert: string): string {
  const text = insert.trim().replace(/;$/, "");
  const at = text.search(/INSERT INTO agents\b/i);
  if (at < 0) throw new Error("not an INSERT INTO agents statement");
  const head = text
    .slice(0, at)
    .trim()
    .replace(/^WITH\s+/i, "");
  return `WITH ${head ? `${head},` : ""}
    fixture_agent AS (
      ${text.slice(at)} RETURNING id, workspace_id, xmax = 0 AS inserted
    ),
    fixture_team AS (
      INSERT INTO member_teams (id, workspace_id, name)
      SELECT gen_random_uuid(), workspace_id, 'admins-' || id
      FROM fixture_agent WHERE inserted
      RETURNING id, workspace_id, name
    )
    INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id)
    SELECT t.workspace_id, a.id, t.id
    FROM fixture_agent a JOIN fixture_team t ON t.name = 'admins-' || a.id`;
}
