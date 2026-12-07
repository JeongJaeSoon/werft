import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { WORKSPACE_MANAGER_ROLES } from "@werft-ai/contracts";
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
import {
  githubSkillWithoutSource,
  repositorySkill,
  skill,
  startedWith,
  world,
} from "../../testing/default-install-world.ts";
import { idOf, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "../mcp/workspace-mcp.ts";
import { createPostgresSkillDefaultInstallStore } from "./default-installs.ts";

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

  test("a repository skill switched off or removed, and a GitHub version with no source, are not attached; a switched-on one is", async () => {
    expect(
      await startedWith(db, (w) => repositorySkill(db, w, "on", "on")),
    ).toEqual(["skills:on"]);
    expect(
      await startedWith(db, (w) => repositorySkill(db, w, "off", "off")),
    ).toEqual([]);
    expect(
      await startedWith(db, (w) => repositorySkill(db, w, "gone", "removed")),
    ).toEqual([]);
    expect(
      await startedWith(db, async (w) => {
        await githubSkillWithoutSource(db, w, "by-path");
        return "by-path";
      }),
    ).toEqual([]);
  });

  test("a skill name of another workspace is not found, and is not set", async () => {
    const mine = await world(db);
    const theirs = await world(db);
    await skill(db, theirs, "research", "current");
    const defaults = createPostgresSkillDefaultInstallStore(db);
    const set = (ws: string, owner: typeof mine.owner) =>
      defaults.set({
        workspaceId: ws,
        name: "research",
        defaultInstall: true,
        principal: owner,
        managerRoles: WORKSPACE_MANAGER_ROLES,
      });
    expect((await set(mine.ws, mine.owner)).outcome).toBe("not_found");
    expect(await defaults.names(mine.ws)).toEqual(new Set());
    expect((await set(theirs.ws, theirs.owner)).outcome).toBe("saved");
    expect(await defaults.names(mine.ws)).toEqual(new Set());
  });

  test("a member and a manager of another workspace may not set a server's default install", async () => {
    const w = await world(db);
    const other = await world(db);
    const servers = createPostgresWorkspaceMcpStore(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const serverId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind) VALUES ($1, $2, 'open', 'https://open.example.com/mcp', 'none')",
      [serverId, w.ws],
    );
    for (const by of [await person(db, w.ws, "member"), other.owner]) {
      const refused = await servers.setDefaultInstall({
        principal: by,
        actorUserId: idOf(by),
        workspaceId: w.ws,
        serverId,
        defaultInstall: false,
      });
      expect(refused.outcome).toBe("actor_inactive");
    }
    const row = await pool.query(
      "SELECT default_install FROM workspace_mcp_servers WHERE id = $1",
      [serverId],
    );
    expect(row.rows[0]?.default_install).toBe(true);
  });
});
