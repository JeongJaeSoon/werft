import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { apiKeys, memberships, users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createApiKey, findApiKey, touchApiKey } from "./api-key-records.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

describe("API key queries", () => {
  test("stores only the digest and resolves one active key with its scopes", async () => {
    const plaintext = "csp_plaintext_is_never_stored";
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(plaintext),
      ),
    );
    const id = crypto.randomUUID();
    await createApiKey(db, {
      id,
      ownerId: "owner-a",
      keyHash: digest,
      scopes: ["sessions:read", "sessions:write"],
      kind: "operator",
    });

    const [stored] = await db.select().from(apiKeys);
    expect(stored?.keyHash).toEqual(digest);
    expect(new TextDecoder().decode(stored?.keyHash)).not.toContain(plaintext);
    expect(stored?.scopes).toEqual(["sessions:read", "sessions:write"]);
    expect(await findApiKey(db, digest)).toEqual({
      id,
      ownerId: "owner-a",
      workspaceId: null,
      scopes: ["sessions:read", "sessions:write"],
      kind: "operator",
      createdByUserId: null,
      creatorRole: null,
      agentId: null,
      touchDue: true,
    });
    expect(await findApiKey(db, new Uint8Array(32))).toBeNull();
  });

  test("a use is recorded once per interval, and never on a revoked key", async () => {
    const digest = new Uint8Array(32).fill(5);
    const id = crypto.randomUUID();
    await createApiKey(db, {
      id,
      ownerId: "owner-a",
      keyHash: digest,
      scopes: ["sessions:read"],
      kind: "operator",
    });
    const lastUsed = async () =>
      (
        await db
          .select({ at: apiKeys.lastUsedAt })
          .from(apiKeys)
          .where(eq(apiKeys.id, id))
      )[0]?.at ?? null;
    expect(await lastUsed()).toBeNull();

    expect(await touchApiKey(db, id)).toBe(true);
    const first = await lastUsed();
    expect(first).not.toBeNull();
    expect((await findApiKey(db, digest))?.touchDue).toBe(false);
    expect(await touchApiKey(db, id)).toBe(false);
    expect(await lastUsed()).toEqual(first);

    // Past the interval the next use moves it again.
    const stale = new Date(Date.now() - 61_000);
    await db
      .update(apiKeys)
      .set({ lastUsedAt: stale })
      .where(eq(apiKeys.id, id));
    expect((await findApiKey(db, digest))?.touchDue).toBe(true);
    expect(await touchApiKey(db, id)).toBe(true);
    expect((await lastUsed())?.getTime()).toBeGreaterThan(stale.getTime());

    await db
      .update(apiKeys)
      .set({ lastUsedAt: stale, revokedAt: new Date() })
      .where(eq(apiKeys.id, id));
    expect(await touchApiKey(db, id)).toBe(false);
    expect(await lastUsed()).toEqual(stale);
  });

  test("a key issued before scopes resolves with null scopes", async () => {
    const digest = new Uint8Array(32).fill(3);
    await createApiKey(db, {
      id: crypto.randomUUID(),
      ownerId: "owner-a",
      keyHash: digest,
      scopes: null,
      kind: "operator",
    });
    expect((await findApiKey(db, digest))?.scopes).toBeNull();
  });

  test("the scope CHECK refuses a word outside the vocabulary", async () => {
    expect(
      createApiKey(db, {
        id: crypto.randomUUID(),
        ownerId: "owner-a",
        keyHash: new Uint8Array(32).fill(4),
        scopes: ["sessions:admin" as "sessions:read"],
        kind: "operator",
      }),
    ).rejects.toThrow();
  });

  test("an operator key on a workspace's id is refused with where a member's key is made, naming no removed option, and nothing is stored", async () => {
    const workspaceId = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    const refused = await createApiKey(db, {
      id: crypto.randomUUID(),
      ownerId: workspaceId,
      keyHash: new Uint8Array(32).fill(9),
      scopes: ["sessions:read"],
      kind: "operator",
    }).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(refused).toBe(
      `${workspaceId} is a workspace; an operator key cannot be issued inside it, and a member makes their own key on the web console`,
    );
    expect(refused).not.toContain("--personal");
    expect(await db.select({ id: apiKeys.id }).from(apiKeys)).toEqual([]);
  });

  test("does not resolve revoked keys", async () => {
    const digest = new Uint8Array(32).fill(7);
    await db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      ownerId: "owner-a",
      keyHash: digest,
      kind: "operator",
      revokedAt: new Date(),
    });
    expect(await findApiKey(db, digest)).toBeNull();
  });

  test("does not resolve an expired key", async () => {
    const digest = new Uint8Array(32).fill(8);
    await createApiKey(db, {
      id: crypto.randomUUID(),
      ownerId: "owner-a",
      keyHash: digest,
      scopes: ["sessions:read"],
      kind: "operator",
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await findApiKey(db, digest)).toBeNull();
  });

  test("a personal key resolves only while its creator and their membership are live", async () => {
    const workspaceId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    await db.insert(users).values({
      id: userId,
      email: "c@example.com",
      passwordHash: "x",
      displayName: "C",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId, role: "member" });
    const personal = new Uint8Array(32).fill(9);
    const agentKey = new Uint8Array(32).fill(10);
    const agentId = crypto.randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "bot",
      name: "bot",
    });
    const id = crypto.randomUUID();
    await createApiKey(db, {
      id,
      ownerId: workspaceId,
      workspaceId,
      keyHash: personal,
      scopes: ["sessions:read"],
      kind: "personal",
      createdByUserId: userId,
    });
    await createApiKey(db, {
      id: crypto.randomUUID(),
      ownerId: workspaceId,
      workspaceId,
      keyHash: agentKey,
      scopes: ["sessions:read"],
      kind: "agent",
      agentId,
      createdByUserId: userId,
    });
    expect(await findApiKey(db, personal)).toMatchObject({
      id,
      kind: "personal",
      createdByUserId: userId,
    });

    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, userId));
    expect(await findApiKey(db, personal)).toBeNull();
    expect((await findApiKey(db, agentKey))?.kind).toBe("agent");

    await db
      .update(memberships)
      .set({ disabledAt: null })
      .where(eq(memberships.userId, userId));
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, userId));
    expect(await findApiKey(db, personal)).toBeNull();
    expect(await findApiKey(db, agentKey)).not.toBeNull();
  });
});
