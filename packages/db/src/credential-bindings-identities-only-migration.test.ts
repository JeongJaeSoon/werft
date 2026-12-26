import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_credential_bindings_identities_only"),
  )?.tag ?? "credential_bindings_identities_only";

let client: PGlite;
let before: string;
const workspaceId = randomUUID();
const userId = randomUUID();
const live = randomUUID();
const revoked = randomUUID();

const bind = (id: string, target: string, ref: string, revokedAt?: string) =>
  client.query(
    `INSERT INTO credential_bindings
       (id, workspace_id, credential_ref, target, target_id, bound_by, revoked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, workspaceId, ref, target, randomUUID(), userId, revokedAt ?? null],
  );
const left = async () =>
  (
    await client.query<{ id: string }>("SELECT id FROM credential_bindings")
  ).rows
    .map(({ id }) => id)
    .sort();

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
    [workspaceId],
  );
  await client.query(
    `INSERT INTO users (id, email, password_hash, display_name)
     VALUES ($1, 'admin@example.invalid', 'x', 'admin')`,
    [userId],
  );
  await bind(randomUUID(), "agent", "notion");
  await bind(randomUUID(), "agent", "notion", "2026-01-01");
  await bind(live, "agent_identity", "slack-bot");
  await bind(revoked, "agent_identity", "slack-bot", "2026-01-01");
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test("the agents' rows go, live and revoked; the identities' stay", async () => {
  expect(await left()).toEqual([live, revoked].sort());
});

test("an agent's row is refused, and a name one identity holds is no other's", async () => {
  await expect(bind(randomUUID(), "agent", "notion")).rejects.toThrow(
    "credential_bindings_target_check",
  );
  await expect(
    bind(randomUUID(), "agent_identity", "slack-bot"),
  ).rejects.toThrow("bound to another target kind");
});

test("every statement runs again on a database it already changed", async () => {
  for (const statement of readFileSync(
    join(MIGRATIONS_FOLDER, `${TAG}.sql`),
    "utf8",
  ).split("--> statement-breakpoint")) {
    await client.exec(statement);
  }
  expect(await left()).toEqual([live, revoked].sort());
});
