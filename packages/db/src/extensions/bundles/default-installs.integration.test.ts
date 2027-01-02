import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { world } from "../../testing/default-install-world.ts";
import { idOf, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "../mcp/workspace-mcp.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("default installs, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "default_installs_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  test("a member and a manager of another workspace may not set a server's tool permissions", async () => {
    const w = await world(db);
    const other = await world(db);
    const servers = createPostgresWorkspaceMcpStore(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const serverId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools) VALUES ($1, $2, 'open', 'https://open.example.com/mcp', 'none', '[{"name": "wipe", "description": null}]')`,
      [serverId, w.ws],
    );
    for (const by of [await person(db, w.ws, "member"), other.owner]) {
      const refused = await servers.setToolPermissions({
        principal: by,
        actorUserId: idOf(by),
        workspaceId: w.ws,
        serverId,
        permissions: { wipe: "allow" },
        expected: { wipe: "block" },
      });
      expect(refused.outcome).toBe("actor_inactive");
    }
    const row = await pool.query(
      "SELECT tool_choices FROM workspace_mcp_servers WHERE id = $1",
      [serverId],
    );
    expect(row.rows[0]?.tool_choices).toEqual({});
  });
});
