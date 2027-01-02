import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const GOES = "20270102002001_github_packages_token_goes";

let client: PGlite;
let before: string;

beforeAll(async () => {
  client = await PGlite.create();
  before = migrationsThrough(GOES, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test("the GitHub Packages token is gone after an upgrade, and no other secret nor the list a rollback reads", async () => {
  const workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'w', 'w')",
    [workspaceId],
  );
  for (const purpose of ["github_packages_token", "slack_config_token"]) {
    await client.query(
      `INSERT INTO secret_values (id, workspace_id, owner_ref, purpose,
         secret_version, key_version, nonce, ciphertext, last4)
       VALUES ($1, $2, 'workspace', $3, 1, 1, $4, $5, 'last')`,
      [randomUUID(), workspaceId, purpose, randomBytes(12), randomBytes(48)],
    );
  }
  await client.query(
    `INSERT INTO github_packages_settings (workspace_id, allowlist, token_login)
     VALUES ($1, '[{"registry":"npm"}]', 'bot')`,
    [workspaceId],
  );

  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

  expect(
    (await client.query("SELECT purpose FROM secret_values")).rows,
  ).toEqual([{ purpose: "slack_config_token" }]);
  expect(
    (await client.query("SELECT allowlist FROM github_packages_settings")).rows,
  ).toEqual([{ allowlist: [{ registry: "npm" }] }]);
});
