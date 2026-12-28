import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("an agent is made with its first owner, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let workspaceId: string;
  let teamId: string;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_insert_admin" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    workspaceId = randomUUID();
    teamId = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    await pool.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'team')",
      [teamId, workspaceId],
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const insertAgent = (on: { query: Pool["query"] }, id: string) =>
    on.query(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4)",
      [id, workspaceId, `a-${id.slice(0, 8)}`, teamId],
    );
  const exists = async (id: string) =>
    (await pool.query("SELECT 1 FROM agents WHERE id = $1", [id])).rowCount;

  test("an agent committed alone is refused with check_violation, and no row stays", async () => {
    const id = randomUUID();
    const refused = await insertAgent(pool, id).then(
      () => null,
      (error: { code?: string; constraint?: string }) => error,
    );
    expect(refused?.code).toBe("23514");
    expect(refused?.constraint).toBe("agents_start_with_admin");
    expect(await exists(id)).toBe(0);
  });

  test("the same insert passes with a manager row later in its transaction", async () => {
    const id = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await insertAgent(client, id);
      await client.query(
        "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
        [workspaceId, id, teamId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    expect(await exists(id)).toBe(1);
  });
});
