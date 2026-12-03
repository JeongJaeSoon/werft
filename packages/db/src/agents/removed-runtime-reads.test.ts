import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  getSessionResponseSchema,
  listAgentsResponseSchema,
  listSessionsResponseSchema,
  type SpecSource,
} from "@werft-ai/contracts";
import {
  createAgentService,
  createAuthorizationPolicy,
  createSessionService,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresCredentialBindingStore } from "../access-control/credential-bindings.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
} from "../index.ts";
import * as schema from "../schema.ts";
import { agentReleases, sessions } from "../schema.ts";
import { createPostgresSessionUnitOfWork } from "../sessions/postgres-unit-of-work.ts";
import { person } from "../testing/people.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  TEST_MODEL,
  TEST_RUNTIMES,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

/**
 * A runtime this build no longer runs, stored on an active release an older
 * replica made, or on one the purge has not reached yet, breaks no read: the
 * agent list keeps the agent and names the runtime as stored, and a session
 * of it reads with no runtime.
 */

const CODEX_SPEC = {
  runtime: { kind: "codex_app_server", version: "0.9.0" },
  connection: {
    id: "codex-main",
    kind: "openai_responses",
    endpoint: "https://api.openai.com/v1",
    billing: "per_token",
  },
} as unknown as Partial<SpecSource>;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

async function agentOf(releaseId: string): Promise<string> {
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!row) throw new Error(`no release ${releaseId}`);
  return row.agentId;
}

test("an agent whose active release runs a removed runtime stays in the summary list, its engine as stored", async () => {
  const workspaceId = randomUUID();
  // A summary reads the card's capabilities.
  const card = { capabilities: { mcp: null, forbidden: [] } };
  const codex = await agentOf(
    await makeFixtureRelease(db, {
      workspaceId,
      model: "gpt-5",
      spec: CODEX_SPEC,
      card,
    }),
  );
  const claude = await agentOf(
    await makeFixtureRelease(db, { workspaceId, card }),
  );
  const owner = await person(db, workspaceId, "admin");
  const agentsService = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    }),
    store: createPostgresAgentStore(db),
    catalog: testSessionCatalog(),
    credentials: createPostgresCredentialBindingStore(db),
    runtimes: TEST_RUNTIMES,
  });

  const page = await agentsService.listAgents(owner, {
    limit: 50,
    include: "summary",
  });
  // What the route checks before it answers 200.
  const engines = new Map(
    listAgentsResponseSchema
      .parse(page)
      .items.map((agent) => [agent.id, agent.summary?.engine]),
  );
  expect(engines).toEqual(
    new Map([
      [codex, "codex_app_server"],
      [claude, "claude_agent_sdk"],
    ]),
  );
});

test("a session whose stored spec runs a removed runtime reads in the list and alone, with no runtime", async () => {
  const owner = testCaller(randomUUID());
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: owner,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    repository: {
      id: "app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    message: "turn 1",
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  const codex = sql`'{"kind":"codex_app_server","version":"0.9.0"}'::jsonb`;
  await db
    .update(sessions)
    .set({
      runtimeSpec: sql`jsonb_set(${sessions.runtimeSpec}, '{runtime}', ${codex})`,
      specSource: sql`jsonb_set(${sessions.specSource}, '{runtime}', ${codex})`,
    })
    .where(eq(sessions.id, sessionId));
  const service = createSessionService({
    place: { observe: async () => {} },
    authorization: createAuthorizationPolicy(),
    inputs: createPostgresSessionUnitOfWork(db),
    controls: createPostgresSessionControl(db),
    reader: createPostgresSessionReader(db),
    catalog: testSessionCatalog({
      repositories: {
        app: {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    limits: {
      queuedInputLimitPerSession: 1_000,
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
  });

  const list = listSessionsResponseSchema.parse(
    await service.listSessions(owner, { limit: 50 }),
  );
  expect(list.items.map((item) => [item.id, item.runtime])).toEqual([
    [sessionId, null],
  ]);
  const detail = getSessionResponseSchema.parse(
    await service.getSession(owner, sessionId),
  );
  expect([detail.id, detail.runtime]).toEqual([sessionId, null]);
});
