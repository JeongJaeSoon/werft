import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createSessionResponseSchema,
  getSessionResponseSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  agentReleases,
  agents,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  memberships,
  memberTeamMembers,
  receipts,
  sessionShares,
  sessions,
  users,
} from "@werft-ai/db";
import { createSessionService } from "@werft-ai/platform";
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

// GET /v1/sessions/{id} over the real reader: how many members read the
// session, and the agent stop that paused it. The reader is built from the
// database alone, so neither reaches Slack.

const catalog = testCatalog({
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
let agentId = "";
const admin = randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ({ releaseId } = await workspaceRelease(db, { workspaceId }));
  await allowRepositories(db, workspaceId, ["sample-app"]);
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  agentId = release.agentId;
  for (const id of [admin, randomUUID()]) {
    await db.insert(users).values({
      id,
      email: `${id}@example.invalid`,
      displayName: id === admin ? "the admin" : "a member",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: id, role: "member" });
  }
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

test("a session's read says how many members read it and the agent stop that paused it", async () => {
  const started = await app.request("/v1/sessions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: bearerFor(workspaceId),
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({
      repository_id: "sample-app",
      message: "Count who reads this.",
      agent_release_id: releaseId,
    }),
  });
  expect(started.status).toBe(201);
  const { session_id } = createSessionResponseSchema.parse(
    await started.json(),
  );
  const read = async () => {
    const response = await app.request(`/v1/sessions/${session_id}`, {
      headers: { Authorization: bearerFor(workspaceId) },
    });
    expect(response.status).toBe(200);
    return getSessionResponseSchema.parse(await response.json());
  };

  // The harness's key predates workspaces: no workspace, no count.
  expect((await read()).audience_count).toBeNull();
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, session_id));
  // Its agent's managing team limits a workspace share: of the two members,
  // the one inside that team.
  expect((await read()).audience_count).toBe(0);
  const [agent] = await db
    .select({ team: agents.managingTeamId })
    .from(agents)
    .where(eq(agents.id, agentId));
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId: agent?.team as string,
    userId: admin,
  });
  const first = await read();
  expect(first.audience_count).toBe(1);
  expect(first.agent_emergency_stop).toBeNull();

  const stoppedAt = new Date();
  await db
    .update(agents)
    .set({
      status: "paused",
      emergencyStoppedAt: stoppedAt,
      emergencyStoppedBy: admin,
      emergencyStopReason: "a leak",
    })
    .where(eq(agents.id, agentId));
  const [paused] = await db
    .update(sessions)
    .set({ admissionState: "paused", pauseReason: "emergency_stopped" })
    .where(eq(sessions.id, session_id))
    .returning({ ownerId: sessions.ownerId });
  // The receipts the stop's transaction writes: its own at the start, then
  // the session's pause.
  const before = (ms: number) => new Date(stoppedAt.getTime() - ms);
  await db.insert(receipts).values([
    {
      id: randomUUID(),
      ownerId: workspaceId,
      operation: "emergency_stop_agent",
      status: "succeeded",
      targetRef: {
        resource: { kind: "agent", id: agentId },
        workspace_id: workspaceId,
      },
      createdAt: before(2),
    },
    {
      id: randomUUID(),
      ownerId: paused?.ownerId as string,
      operation: "pause",
      status: "succeeded",
      targetRef: { session_id, turn_id: null, request_id: null },
      createdAt: before(1),
    },
  ]);
  // The key is not let use the agent, so the read hides the agent and the
  // stop says when alone; who reads who and why under the real policy is
  // session-agent-stop-read.test.ts's (platform).
  const hidden = await read();
  expect(hidden.agent).toBeNull();
  expect(hidden.agent_emergency_stop).toEqual({
    stopped_at: stoppedAt.toISOString(),
    stopped_by: null,
    reason: null,
  });
  expect(hidden.emergency_stopped).toBe(true);

  // On again: the reader learns that, and still not who or why.
  await db
    .update(agents)
    .set({
      status: "active",
      emergencyStoppedAt: null,
      emergencyStoppedBy: null,
      emergencyStopReason: null,
    })
    .where(eq(agents.id, agentId));
  await db.insert(receipts).values({
    id: randomUUID(),
    ownerId: workspaceId,
    operation: "reenable_agent",
    status: "succeeded",
    targetRef: {
      resource: { kind: "agent", id: agentId },
      workspace_id: workspaceId,
    },
    result: {
      reason: "closed",
      emergency_stop_ended: {
        stopped_at: stoppedAt.toISOString(),
        stopped_by_user_id: admin,
        reason: "a leak",
      },
    },
    createdAt: new Date(),
  });
  const onAgain = await read();
  expect(onAgain).toMatchObject({
    admission_state: "paused",
    pause_reason: "emergency_stopped",
    emergency_stopped: false,
    agent_emergency_stop: {
      stopped_at: stoppedAt.toISOString(),
      stopped_by: null,
      reason: null,
    },
  });
  expect(JSON.stringify(onAgain)).not.toContain("a leak");

  // A private channel's members decide who reads it: no count.
  await db.insert(sessionShares).values({
    sessionId: session_id,
    ownerId: workspaceId,
    workspaceId,
    scope: "private_channel",
  });
  expect((await read()).audience_count).toBeNull();
});
