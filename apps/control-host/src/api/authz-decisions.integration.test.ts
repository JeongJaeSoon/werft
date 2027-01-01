import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  authzDecisions,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { createAuthorizationPolicy } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { issuePersonalKey } from "../testing/personal-key.ts";
import { createApiApp } from "./app.ts";
import { DatabaseApiKeyStore } from "./keys.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("decision audit over HTTP on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;
  const workspaceId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  let readOnlyKey = "";
  let keyId = "";

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "authz_http_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "audit", name: "Audit" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: null,
      displayName: "member",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    ({ keyId, plaintext: readOnlyKey } = await issuePersonalKey(db, {
      workspaceId,
      userId,
      scopes: ["sessions:read"],
    }));
    app = createApiApp({
      keyStore: new DatabaseApiKeyStore(db),
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        decisions: createPostgresDecisionLog(db),
      }),
    });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  test("a key refused for a missing scope leaves the row its X-Request-Id names", async () => {
    const response = await app.request("http://localhost/v1/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${readOnlyKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: "{}",
    });
    expect(response.status).toBe(403);
    const requestId = response.headers.get("X-Request-Id");
    expect(requestId).not.toBeNull();

    const rows = await db
      .select()
      .from(authzDecisions)
      .where(eq(authzDecisions.requestId, requestId ?? ""));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ownerId: workspaceId,
      principalKind: "api_key",
      principalId: keyId,
      surface: { kind: "api" },
      action: "session.submit",
      resourceKind: "session",
      outcome: "deny",
      reasonCode: "role",
    });
  });

  test("a request the key may make leaves no row", async () => {
    const response = await app.request("http://localhost/v1", {
      headers: { Authorization: `Bearer ${readOnlyKey}` },
    });
    expect(response.status).toBe(200);
    const requestId = response.headers.get("X-Request-Id") ?? "";
    expect(
      await db
        .select()
        .from(authzDecisions)
        .where(eq(authzDecisions.requestId, requestId)),
    ).toEqual([]);
  });
});
