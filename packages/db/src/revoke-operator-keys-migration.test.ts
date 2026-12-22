import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_revoke_operator_keys"),
  )?.tag ?? "revoke_operator_keys";

const REVOKED_BEFORE = "2026-01-02 03:04:05+00";

let client: PGlite;
let before: string;

async function insert(
  name: string,
  kind: "operator" | "personal" | "agent",
  revokedAt: string | null,
) {
  await client.query(
    `INSERT INTO api_keys (id, key_hash, owner_id, kind, name, workspace_id, created_by_user_id, agent_id, revoked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      randomUUID(),
      randomBytes(32),
      randomUUID(),
      kind,
      name,
      kind === "operator" ? null : randomUUID(),
      kind === "operator" ? null : randomUUID(),
      kind === "agent" ? randomUUID() : null,
      revokedAt,
    ],
  );
}

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspaces, agents and people these rows name are not under test.
  await client.exec("SET session_replication_role = replica");
  await insert("live operator", "operator", null);
  await insert("revoked operator", "operator", REVOKED_BEFORE);
  await insert("personal", "personal", null);
  await insert("agent", "agent", null);
  await client.exec("SET session_replication_role = origin");
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test("live operator keys are revoked; other keys and an earlier revocation stay as they were", async () => {
  const { rows } = await client.query<{
    name: string;
    revoked: boolean;
    kept: boolean | null;
  }>(
    `SELECT name, revoked_at IS NOT NULL AS revoked, revoked_at = $1::timestamptz AS kept
     FROM api_keys ORDER BY name`,
    [REVOKED_BEFORE],
  );
  expect(rows).toEqual([
    { name: "agent", revoked: false, kept: null },
    { name: "live operator", revoked: true, kept: false },
    { name: "personal", revoked: false, kept: null },
    { name: "revoked operator", revoked: true, kept: true },
  ]);
});
