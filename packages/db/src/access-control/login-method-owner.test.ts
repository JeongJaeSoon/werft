import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresLoginProviderAdminStore } from "./login-providers.ts";
import { createPostgresLoginSettingsStore } from "./login-settings.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

async function admin(workspaceId: string) {
  const id = randomUUID();
  await db.insert(schema.users).values({
    id,
    email: `${id}@example.invalid`,
    displayName: "admin",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId: id, role: "admin" });
  return id;
}

test("every login-method write is refused to an admin who is no longer the primary owner", async () => {
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const owner = await admin(workspaceId);
  const former = await admin(workspaceId);
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: owner })
    .where(eq(schema.workspaces.id, workspaceId));

  const providers = createPostgresLoginProviderAdminStore(
    db,
    SecretKey.fromHex(randomUUID().replaceAll("-", "").repeat(2), "test"),
  );
  const settings = createPostgresLoginSettingsStore(db);
  const audit = {
    userId: former,
    workspaceId,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  };
  const id = randomUUID();
  const endpoints: Parameters<typeof providers.create>[0]["endpoints"] = {
    issuer: "https://idp.example.invalid",
    authorizationEndpoint: "https://idp.example.invalid/authorize",
    tokenEndpoint: "https://idp.example.invalid/token",
    jwksUri: "https://idp.example.invalid/jwks",
    userinfoEndpoint: null,
    signingAlgs: ["RS256"],
    issParameterRequired: false,
    pkceAdvertised: true,
    tokenAuthMethods: ["client_secret_basic" as const],
  };
  const writes = {
    setPasswordLogin: () =>
      settings.setPasswordLogin({ value: "emergency_only", audit }),
    setEmergencyAdmin: () =>
      settings.setEmergencyAdmin({ userId: former, audit }),
    create: () =>
      providers.create({ id, displayName: "IdP", endpoints, audit }),
    update: () => providers.update({ id, ifMatch: 1, changes: {}, audit }),
    setJitRole: () => providers.setJitRole({ jitRole: null, read: [], audit }),
    refreshDiscovery: () =>
      providers.refreshDiscovery({ id, endpoints, audit }),
    setClientSecret: () =>
      providers.setClientSecret({ id, value: randomUUID(), audit }),
    enable: () => providers.enable({ id, audit }),
    disable: () => providers.disable({ id, audit }),
    delete: () => providers.delete({ id, audit }),
  };
  // Collected, so that one write left open does not hide the next.
  const open: string[] = [];
  for (const [name, write] of Object.entries(writes)) {
    const code = await write().then(
      () => null,
      (error) => error.code,
    );
    if (code !== "FORBIDDEN") open.push(name);
  }
  expect(open).toEqual([]);
  expect(await db.$count(schema.loginProviders)).toBe(0);
});
