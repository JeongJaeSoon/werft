import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { createSessionResponseSchema } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  agentReleases,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  envVariables,
  receipts,
  sessions,
} from "@werft-ai/db";
import { createSessionService, type SessionCatalog } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  allowingPolicy,
  allowRepositories,
  sessionReleases,
  startingInWorkspace,
  workspaceRelease,
} from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";
import { bearerFor, storedKeys } from "./test-support/bearer.ts";

// A session runs without user variables. A release whose card still names
// `capabilities.env`, with a variable registered under that name, starts a
// session that takes nothing: the session service reads its release through
// `sessionReleases`, the wiring the API and the Slack handler share, so a
// reader that gave the card's names back would fail here.

const catalog: SessionCatalog = testCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "catalog-provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});

const DECLARED = "B1_DECLARED_REGION";

let client: PGlite;
let db: Database;
let app: ReturnType<typeof createApiApp>;
const workspaceId = randomUUID();
let agentId = "";
let releaseId = "";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The card names a variable, as one saved before they were retired does.
  ({ releaseId } = await workspaceRelease(db, {
    workspaceId,
    card: { capabilities: { mcp: null, env: [{ name: DECLARED }] } },
  }));
  await allowRepositories(db, workspaceId, ["sample-app"]);

  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  agentId = release.agentId;
  // The variable is registered for the agent, so an accept that did ask
  // for it would find a value.
  await db.insert(envVariables).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    name: DECLARED,
    kind: "plain",
    value: "must-not-reach-a-session",
  });

  const built = createSessionService({
    place: { observe: async () => {} },
    limits: {
      queuedInputLimitPerSession: 1_000,
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
    authorization: allowingPolicy,
    inputs: createPostgresSessionUnitOfWork(db),
    controls: createPostgresSessionControl(db),
    reader: createPostgresSessionReader(db),
    catalog,
    releases: sessionReleases(db, catalog),
  });
  const service = startingInWorkspace(built, built);
  app = createApiApp({
    keyStore: storedKeys(db),
    registerRoutes: (router) => registerSessionRoutes(router, service),
  });
}, 60_000);

afterAll(async () => {
  await client?.close();
});

test("a session whose release card names a registered variable is accepted and takes none", async () => {
  const response = await app.request("/v1/sessions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: bearerFor(workspaceId),
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({
      repository_id: "sample-app",
      message: "Run without variables.",
      agent_release_id: releaseId,
    }),
  });
  expect(response.status).toBe(201);
  const { session_id } = createSessionResponseSchema.parse(
    await response.json(),
  );

  const [row] = await db
    .select({ envStart: sessions.envStart })
    .from(sessions)
    .where(eq(sessions.id, session_id));
  expect(row?.envStart ?? null).toBeNull();

  const written = await db
    .select({ operation: receipts.operation })
    .from(receipts)
    .where(eq(receipts.ownerId, workspaceId));
  const operations = written.map((receipt) => receipt.operation);
  expect(operations).not.toContain("resolve_session_env");
  expect(operations).not.toContain("reject_session_env");
});
