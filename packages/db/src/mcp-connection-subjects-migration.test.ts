import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0537_mcp_connection_subjects";

let client: PGlite;
let before: string;
const userId = randomUUID();

/** A server and its connection, as every release so far writes them. */
const insertOldForm = async (): Promise<string> => {
  const serverId = randomUUID();
  await client.query(
    `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind)
     VALUES ($1, $2, $3, 'https://mcp.example.invalid/v1/mcp', 'bearer')`,
    [serverId, randomUUID(), `tracker-${serverId.slice(0, 8)}`],
  );
  await client.query(
    `INSERT INTO workspace_mcp_connections (server_id, subject, state,
       generation, connected_by_user_id, connected_at)
     VALUES ($1, 'workspace', 'active', 1, $2, now())`,
    [serverId, userId],
  );
  return serverId;
};

const connections = async () =>
  (
    await client.query<{ server_id: string; subject: string; state: string }>(
      "SELECT server_id, subject, state FROM workspace_mcp_connections ORDER BY server_id",
    )
  ).rows;

let connectionsBefore: Awaited<ReturnType<typeof connections>>;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(MIGRATION, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspace a server names is not what is under test.
  await client.exec("SET session_replication_role = replica");
  await insertOldForm();
  await insertOldForm();
  connectionsBefore = await connections();
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe(`${MIGRATION}`, () => {
  test("every connection an older release wrote passes the widened CHECK, unchanged and validated", async () => {
    expect(await connections()).toEqual(connectionsBefore);
    expect(connectionsBefore.map((row) => row.subject)).toEqual([
      "workspace",
      "workspace",
    ]);
    const [check] = (
      await client.query<{ convalidated: boolean }>(
        `SELECT convalidated FROM pg_constraint
         WHERE conname = 'workspace_mcp_connections_subject_check'`,
      )
    ).rows;
    expect(check).toEqual({ convalidated: true });
  });

  test("an older release's insert still lands after the migration", async () => {
    const serverId = await insertOldForm();
    expect(
      (await connections()).filter((row) => row.server_id === serverId),
    ).toEqual([{ server_id: serverId, subject: "workspace", state: "active" }]);
  });
});
