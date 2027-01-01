import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { createSessionService, type SessionCatalog } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  agentOfRelease,
  allowingPolicy,
  allowRepositories,
  sessionReleases,
  startingInWorkspace,
  workspaceRelease,
} from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";
import { bearerFor, storedKeys } from "./test-support/bearer.ts";

// User variables are retired, but a release saved before that still names them
// in its card (`capabilities.env`), and starts sessions like any other. The
// session service reads the release through `sessionReleases`, the wiring the
// API and the Slack handler share.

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

let client: PGlite;
let db: Database;
let app: ReturnType<typeof createApiApp>;
const workspaceId = randomUUID();
let releaseId = "";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The card names a variable, as one saved before they were retired does.
  ({ releaseId } = await workspaceRelease(db, {
    workspaceId,
    card: { capabilities: { mcp: null, env: [{ name: "REGION" }] } },
  }));
  await allowRepositories(db, workspaceId, ["sample-app"]);

  const built = createSessionService({
    place: { observe: async () => {} },
    limits: {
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

test("a session whose release card still names a variable is accepted", async () => {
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
      agent_id: await agentOfRelease(db, releaseId),
    }),
  });
  expect(response.status).toBe(201);
});
