import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import {
  createPostgresMcpEgressStore,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { launchSession } from "@werft-ai/db/testing/launches";
import { beforeCatalogRetired } from "@werft-ai/db/testing/retired-catalog";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { createWorkerGateway, type SessionCatalog } from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";

const RETIRED = {
  name: "fake",
  url: "http://fake-mcp:4020/mcp",
  credentialRef: "mcp/fake",
};

// A new host: the installation catalog holds no MCP server.
const catalog: SessionCatalog = testCatalog({
  provider: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  repositories: {
    app: {
      url: "https://git.invalid/agent/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: ReturnType<typeof createWorkerGateway>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog,
    checkpoints: acceptAllCheckpoints,
    mcp: createPostgresMcpEgressStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
});

afterEach(async () => {
  await client.close();
});

// A session of a release made before migration 0304, whose card names the
// catalog server `fake`; the credential it named was never bound.
async function seeded() {
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "default", name: "default" });
  const userId = randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "owner" });
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "mcp-agent",
    name: "mcp agent",
  });
  const releaseId = `rel-${randomUUID()}`;
  await beforeCatalogRetired(db, RETIRED, async () => {
    const versionId = randomUUID();
    await db.insert(schema.agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "claude-sonnet-5",
        capabilities: {
          tools: null,
          mcp: [{ server: "fake" }],
          forbidden: [],
          credential_refs: ["mcp/fake"],
        },
      },
      contentSha256: "0".repeat(64),
    });
    await db.insert(schema.agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns({ tools: ["Read"] }),
      runtimeConfigSnapshot: { tools: ["Read"] },
      effectiveTools: { tools: ["Read"], mcp: ["mcp__fake__whoami"] },
      policyPins: {
        tools: {
          per_tool: {
            Read: "allow",
            mcp__fake__whoami: "allow",
            mcp__fake__other: "ask",
          },
        },
      },
    });
  });
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    principal: {
      ownerId: workspaceId,
      actor: {
        principal: { kind: "user", id: userId },
        userId,
        workspaceId,
        apiKeyId: null,
      },
    },
    idempotencyKey: randomUUID(),
    payloadHash: "hash",
    model: TEST_MODEL,
    repository: {
      id: "app",
      url: "https://git.invalid/agent/app.git",
      branch: "main",
    },
    agentReleaseId: releaseId,
    message: "hello",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const launch = await launchSession(db, {
    sessionId: accepted.response.session_id,
  });
  const claimOnce = () =>
    gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
  return { releaseId, claim: await claimOnce(), claimOnce };
}

const skipped = (sessionId: string) =>
  db
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.sessionId, sessionId),
        sql`${schema.events.payload} ->> 'subtype' = 'catalog_mcp_skipped'`,
      ),
    );

describe("a session of a release that named a retired catalog server", () => {
  test("starts with that credential unbound, and claims without the server or its tools", async () => {
    const { claim } = await seeded();
    expect(claim.runtime_config.mcp_servers).toBeUndefined();
    expect(claim.runtime_config.tools).toEqual(["Read"]);
  });

  // The worker offers to restore only under the configs a claim hands it,
  // so a checkpoint taken with the server matches none and is refused as
  // incompatible, which holds the session in recovery_required.
  test("is offered no config with the server or its tools, so a checkpoint taken with it does not restore", async () => {
    const { claim } = await seeded();
    const named = (claim.restore_runtime_configs ?? []).filter(
      (config) =>
        (config.mcp_servers ?? []).some((server) => server.name === "fake") ||
        config.tools.includes("mcp__fake__whoami"),
    );
    expect(named).toEqual([]);
  });

  test("the skip is one line of the session, and a claim again adds none", async () => {
    const { claim, claimOnce } = await seeded();
    expect(await skipped(claim.session_id)).toEqual([
      {
        payload: {
          type: "system",
          subtype: "catalog_mcp_skipped",
          server: "fake",
        },
      },
    ]);
    const again = await claimOnce();
    expect(again.attempt_id).toBe(claim.attempt_id);
    expect(await skipped(claim.session_id)).toHaveLength(1);
  });
  test("a claim of a new launch and a new attempt adds no second skip line", async () => {
    const { claim } = await seeded();
    const sessionId = claim.session_id;
    const [row] = await db
      .select({ executionId: schema.sessions.executionId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    if (!row?.executionId)
      throw new Error("the claimed session has no execution");
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: row.executionId,
      now: new Date(),
    });
    await db
      .update(schema.sessions)
      .set({ restoreRetryAt: null })
      .where(eq(schema.sessions.id, sessionId));
    const launch = await launchSession(db, { sessionId });
    const again = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
    expect(again.attempt_id).not.toBe(claim.attempt_id);
    expect(await skipped(sessionId)).toHaveLength(1);
  });
});
