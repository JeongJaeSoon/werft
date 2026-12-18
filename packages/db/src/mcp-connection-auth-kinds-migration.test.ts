import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0582_mcp_connection_auth_kinds";

let client: PGlite;
let before: string;

/**
 * A server and the workspace's connection as every release so far writes
 * them: neither `accepted_auth_kinds` nor the connection's `auth_kind`.
 */
const insertOldForm = async (authKind: "oauth" | "bearer" | "none") => {
  const serverId = randomUUID();
  await client.query(
    `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, oauth)
     VALUES ($1, $2, $3, 'https://mcp.example.invalid/v1/mcp', $4, $5)`,
    [
      serverId,
      randomUUID(),
      `tracker-${serverId.slice(0, 8)}`,
      authKind,
      authKind === "oauth"
        ? JSON.stringify({ issuer: "https://auth.example.invalid" })
        : null,
    ],
  );
  await client.query(
    `INSERT INTO workspace_mcp_connections (server_id, subject, state,
       generation, connected_at)
     VALUES ($1, 'workspace', 'active', 1, now())`,
    [serverId],
  );
  return serverId;
};

const rows = async () =>
  (
    await client.query<{
      id: string;
      auth_kind: string;
      has_oauth: boolean;
      subject: string;
      state: string;
    }>(
      `SELECT s.id, s.auth_kind, s.oauth IS NOT NULL AS has_oauth, c.subject, c.state
       FROM workspace_mcp_servers s
       JOIN workspace_mcp_connections c ON c.server_id = s.id
       ORDER BY s.id`,
    )
  ).rows;

let rowsBefore: Awaited<ReturnType<typeof rows>>;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(MIGRATION, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspace a server names is not what is under test.
  await client.exec("SET session_replication_role = replica");
  await insertOldForm("oauth");
  await insertOldForm("bearer");
  await insertOldForm("none");
  rowsBefore = await rows();
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe(`${MIGRATION}`, () => {
  test("every row an older release wrote is unchanged, names no kind in the new columns, and passes the validated CHECKs", async () => {
    expect(await rows()).toEqual(rowsBefore);
    expect(rowsBefore.map((row) => row.auth_kind).sort()).toEqual([
      "bearer",
      "none",
      "oauth",
    ]);
    const named = await client.query<{ servers: number; connections: number }>(
      `SELECT
         (SELECT count(*)::int FROM workspace_mcp_servers
            WHERE accepted_auth_kinds IS NOT NULL) AS servers,
         (SELECT count(*)::int FROM workspace_mcp_connections
            WHERE auth_kind IS NOT NULL) AS connections`,
    );
    expect(named.rows).toEqual([{ servers: 0, connections: 0 }]);
    const checks = await client.query<{
      conname: string;
      convalidated: boolean;
    }>(
      `SELECT conname, convalidated FROM pg_constraint
       WHERE conname IN (
         'workspace_mcp_connections_auth_kind_check',
         'workspace_mcp_servers_accepted_auth_kinds_check',
         'workspace_mcp_servers_oauth_check')
       ORDER BY conname`,
    );
    expect(checks.rows).toEqual([
      {
        conname: "workspace_mcp_connections_auth_kind_check",
        convalidated: true,
      },
      {
        conname: "workspace_mcp_servers_accepted_auth_kinds_check",
        convalidated: true,
      },
      { conname: "workspace_mcp_servers_oauth_check", convalidated: true },
    ]);
  });

  test("an older release's insert still lands after the migration, of every kind", async () => {
    const ids: string[] = [
      await insertOldForm("oauth"),
      await insertOldForm("bearer"),
      await insertOldForm("none"),
    ];
    const landed = (await rows()).filter((row) => ids.includes(row.id));
    expect(landed.map((row) => row.auth_kind).sort()).toEqual([
      "bearer",
      "none",
      "oauth",
    ]);
    expect(landed.every((row) => row.state === "active")).toBe(true);
  });

  test("an OAuth server still has to hold its metadata, and a token server may now hold it too", async () => {
    const without = client.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind)
       VALUES ($1, $2, $3, 'https://mcp.example.invalid/v1/mcp', 'oauth')`,
      [randomUUID(), randomUUID(), `tracker-${randomUUID().slice(0, 8)}`],
    );
    await expect(without).rejects.toThrow("workspace_mcp_servers_oauth_check");
    const tokenServer = await insertOldForm("bearer");
    await client.query(
      "UPDATE workspace_mcp_servers SET oauth = $1 WHERE id = $2",
      [JSON.stringify({ issuer: "https://auth.example.invalid" }), tokenServer],
    );
    const [row] = (await rows()).filter((found) => found.id === tokenServer);
    expect(row).toMatchObject({ auth_kind: "bearer", has_oauth: true });
  });
});
