import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";

let pool: PGlite;
let db: schema.Database;

beforeAll(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as schema.Database;
});

afterAll(async () => {
  await pool.close();
});

test("a key an admin revoked answers like a key that never was, and only that key does", async () => {
  const workspaceId = crypto.randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName: "Member",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "member" });
  const issue = async () => {
    const token = generateApiKey();
    const id = crypto.randomUUID();
    await db.insert(schema.apiKeys).values({
      id,
      keyHash: hashApiKey(token),
      ownerId: workspaceId,
      workspaceId,
      scopes: ["sessions:read"],
      kind: "personal",
      createdByUserId: userId,
    });
    return { id, token };
  };
  const leaked = await issue();
  const kept = await issue();
  const app = createApiApp({
    keyStore: new DatabaseApiKeyStore(db),
    registerRoutes: () => {},
  });
  const ask = async (token: string) => {
    const response = await app.request("/v1/limits", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await response.json()) as {
      error?: { code: string; message: string };
    };
    return {
      status: response.status,
      code: body.error?.code,
      message: body.error?.message,
    };
  };
  expect((await ask(leaked.token)).status).not.toBe(401);

  // What the admin's revoke writes to the key; the reason goes to the receipt.
  await db
    .update(schema.apiKeys)
    .set({ revokedAt: new Date() })
    .where(eq(schema.apiKeys.id, leaked.id));

  const unknown = await ask(generateApiKey());
  expect(unknown.status).toBe(401);
  expect(await ask(leaked.token)).toEqual(unknown);
  expect((await ask(kept.token)).status).not.toBe(401);
});
