import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { reauthMethod } from "./access-control/reauth.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { seedLoginProvider } from "./testing/login-provider.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_login_methods_confirmed"),
  )?.tag ?? "login_methods_confirmed";
const ISSUER = "https://idp.example.com";

let client: PGlite;
let db: Database;
let before: string;

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
}, 60_000);

afterAll(async () => {
  await client?.close();
  if (before) rmSync(before, { recursive: true, force: true });
});

test("a way to sign in connected before the upgrade confirms its person as it did", async () => {
  const [userId, methodId, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, 'sam@example.com', 'Sam')",
    [userId],
  );
  await client.query(
    "INSERT INTO login_methods (id, user_id, kind, issuer, subject) VALUES ($1, $2, 'oidc', $3, 'sam')",
    [methodId, userId, ISSUER],
  );
  await client.query(
    "INSERT INTO web_sessions (id, user_id, token_hash, expires_at, login_method_id) VALUES ($1, $2, $3, now() + interval '1 hour', $4)",
    [sessionId, userId, randomBytes(32), methodId],
  );
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  const { id: providerId } = await seedLoginProvider(db, { issuer: ISSUER });
  expect(await reauthMethod(db, { sessionId, userId })).toEqual({
    kind: "provider",
    providerId,
    confirmed: true,
  });
});
