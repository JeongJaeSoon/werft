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

// By name: the time before it may still change while the branch is open.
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

const workspaceId = randomUUID();

/**
 * A person signed in with an account connected the way a release before the
 * column did: the method and the receipt of its link in one transaction.
 */
async function connected(name: string, link: Record<string, string> | null) {
  const [userId, methodId, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await client.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)",
      [userId, `${name}@example.com`, name],
    );
    await tx.query(
      "INSERT INTO login_methods (id, user_id, kind, issuer, subject) VALUES ($1, $2, 'oidc', $3, $4)",
      [methodId, userId, ISSUER, name],
    );
    if (link) {
      await tx.query(
        "INSERT INTO receipts (id, owner_id, operation, target_ref, status, result) VALUES ($1, $2, 'link_login_method', '{}', 'succeeded', $3)",
        [
          randomUUID(),
          workspaceId,
          JSON.stringify({ login_method_id: methodId, ...link }),
        ],
      );
    }
    await tx.query(
      "INSERT INTO web_sessions (id, user_id, token_hash, expires_at, login_method_id) VALUES ($1, $2, $3, now() + interval '1 hour', $4)",
      [sessionId, userId, randomBytes(32), methodId],
    );
  });
  return { userId, sessionId };
}

test("a way to sign in from a release that did not say confirms its person only when the account was made with it", async () => {
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'Acme')",
    [workspaceId],
  );
  const made = await connected("sam", null);
  const linked = await connected("lee", { provider_id: "p" });
  const byAddress = await connected("kim", { via: "verified_email" });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  // One an api of that release still writes while the two run side by side.
  const lateByAddress = await connected("noa", { via: "verified_email" });
  const lateLinked = await connected("ira", { provider_id: "p" });
  const lateMade = await connected("uma", null);
  await seedLoginProvider(db, { issuer: ISSUER });
  const confirmed = async (who: { userId: string; sessionId: string }) => {
    const method = await reauthMethod(db, who);
    return method?.kind === "provider" ? method.confirmed : null;
  };
  expect(await confirmed(made)).toBe(true);
  expect(await confirmed(lateMade)).toBe(true);
  for (const who of [linked, byAddress, lateLinked, lateByAddress])
    expect(await confirmed(who)).toBe(false);
});
