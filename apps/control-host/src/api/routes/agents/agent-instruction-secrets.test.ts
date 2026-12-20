import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  JUDGMENT_INSTRUCTIONS_MAX_BYTES,
  scopesForRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentStore,
  createPostgresDecisionLog,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "@werft-ai/db";
import {
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  type ReleaseInstructionsSource,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import { drizzle } from "drizzle-orm/pglite";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testCatalog,
} from "../../../testing/catalog.ts";
import { m1ReleaseOf } from "../../../wiring/m1-judgments.ts";
import { createApiApp } from "../../app.ts";
import {
  asPerson,
  bearerFor,
  testKeyStore,
  withTestPeople,
} from "../../test-support/bearer.ts";
import { registerAgentRoutes } from "./agents.ts";

let pool: PGlite;
let db: schema.Database;

beforeAll(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as schema.Database;
});

afterAll(async () => {
  await pool.close();
});

const card = agentCardRequestSchema.parse({
  role: "데이터 분석가",
  instructions: "표를 읽고 요약한다.",
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
});

const secretOf = (shape: string) =>
  fakeSecrets().find((fake) => fake.shape === shape)?.value ?? "";

test("a secret-looking line of the instruction file leaves by none of the four release answers, nor by the judgment's input", async () => {
  const inside = secretOf("slack");
  const [keyBegin = "", keyBody = ""] = secretOf("private_key").split("\n");
  const outside = secretOf("model_key");
  const file = [
    "# Rules",
    `key ${inside}`,
    keyBegin,
    keyBody,
    keyBegin.replace("BEGIN", "END"),
    "a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES),
    `key ${outside}`,
  ].join("\n");
  const source: ReleaseInstructionsSource = {
    open: async () => ({
      kind: "tree",
      commit: "c".repeat(40),
      files: ["AGENTS.md"],
      tree: {
        entry: async (path) => ({
          mode: "100644",
          type: "blob",
          object: path,
        }),
        size: async () => new TextEncoder().encode(file).length,
        read: async () => file,
      },
    }),
  };

  const workspaceId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "w" });
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName: "admin",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "admin" });
  const teamId = crypto.randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: "data" });
  await db
    .insert(memberTeamMembers)
    .values({ id: crypto.randomUUID(), workspaceId, teamId, userId });
  const admin = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role: "admin",
      scopes: [...scopesForRole("admin")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  const store = createPostgresAgentStore(db);
  const catalog = testCatalog({
    repositories: {
      app: {
        url: "https://github.com/acme/app",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  });
  const service = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    }),
    store,
    catalog,
    credentials: { unboundRefs: async () => [] },
    runtimes: TEST_RUNTIMES,
    releaseInstructions: source,
  });
  const app = createApiApp({
    keyStore: testKeyStore,
    identity: withTestPeople(),
    registerRoutes: (router) =>
      registerAgentRoutes(router, {
        ...service,
        createRelease: (_key, id, request) =>
          service.createRelease(admin, id, request),
        updateAgent: (_key, id, request) =>
          service.updateAgent(admin, id, request),
        getAgent: (_key, id) => service.getAgent(admin, id),
      }),
  });
  const send = async (method: string, path: string, body?: unknown) => {
    const [url, init] = asPerson(path, {
      method,
      headers: {
        Authorization: bearerFor(workspaceId),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await app.request(url, init);
    expect(response.ok).toBe(true);
    return (await response.json()) as Answer;
  };
  type Release = { instructions_snapshot: { text: string } | null };
  type Answer = {
    release: Release & { id: string; status: string };
    releases: Release[];
    active_release: Release | null;
  };

  const created = await service.createAgent(admin, {
    slug: "data",
    name: "데이터 분석",
    managing_team_id: teamId,
    card,
  });
  const agentId = created.agent.id;
  const version = created.versions[0];
  if (!version) throw new Error("a new agent has a version");

  const released = await send("POST", `/v1/agents/${agentId}/releases`, {
    version_id: version.id,
    connection_id: TEST_CONNECTION_ID,
    repository_id: "app",
  });
  await service.activateAgent(admin, agentId, {
    release_id: released.release.id,
    expected_revision: -1,
  });
  const saved = await send("PATCH", `/v1/agents/${agentId}`, {
    card: { ...card, language: "ko" },
  });
  expect(saved.release.status).toBe("applied");
  const read = await send("GET", `/v1/agents/${agentId}`);

  const answered = [
    released.release,
    ...saved.releases,
    saved.active_release,
    ...read.releases,
    read.active_release,
  ];
  // One created, then two releases and the active one, in each of two answers.
  expect(answered).toHaveLength(7);
  for (const release of answered) {
    expect(release?.instructions_snapshot?.text).toStartWith(
      "# Rules\n[REDACTED]\n[REDACTED]\n[REDACTED]\n[REDACTED]\naaa",
    );
  }

  const active = (await store.get(workspaceId, agentId))?.active_release;
  if (!active) throw new Error("the saved release is active");
  const judged = m1ReleaseOf(catalog, active, ["claude_agent_sdk"]);
  if (judged.outcome !== "ready") throw new Error(judged.outcome);
  expect(judged.instructions).toStartWith("# Rules\n[REDACTED]\n");

  const left = JSON.stringify([released, saved, read, judged.instructions]);
  for (const secret of [inside, keyBody, outside]) {
    expect(secret).not.toBe("");
    expect(left).not.toContain(secret);
  }
});
