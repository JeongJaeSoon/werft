import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  agentReleases,
  agents,
  checkpoints,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  memberships,
  memberTeamMembers,
  sessions,
  turns,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  type Caller,
  callerFor,
  createSessionService,
  type SessionService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { count, eq } from "drizzle-orm";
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

// An agent whose monthly budget is 0 runs for no one: a session is refused
// before a workspace is launched for it, whoever starts it, and so is what
// would launch one again. A budget above 0 holds from the next request on.

const catalog = testCatalog({
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});
const workspaceId = randomUUID();
const person = randomUUID();

let client: PGlite;
let db: Database;
let app: ReturnType<typeof createApiApp>;
let service: SessionService;
let releaseId = "";
let agentId = "";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ({ releaseId } = await workspaceRelease(db, { workspaceId }));
  await allowRepositories(db, workspaceId, ["sample-app"]);
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  agentId = release?.agentId as string;
  await db.insert(users).values({
    id: person,
    email: `${person}@example.invalid`,
    displayName: "a member",
  });
  await db
    .insert(memberships)
    .values({ workspaceId, userId: person, role: "member" });
  // Inside the agent's managing team, so they may use the agent.
  const [agent] = await db
    .select({ team: agents.managingTeamId })
    .from(agents)
    .where(eq(agents.id, agentId));
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    role: "manager",
    teamId: agent?.team as string,
    userId: person,
  });
  service = createSessionService({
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
  app = createApiApp({
    keyStore: storedKeys(db),
    registerRoutes: (router) =>
      registerSessionRoutes(router, startingInWorkspace(service, service)),
  });
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(() => budget(0));

/** As an owner's save leaves it; null for one never set. */
async function budget(usd: number | null) {
  await client.query(
    "DELETE FROM budget_limits WHERE subject = 'agent' AND subject_id = $1",
    [agentId],
  );
  if (usd === null) return;
  await client.query(
    "INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd) VALUES ($1, 'agent', $2, $3)",
    [workspaceId, agentId, usd],
  );
}

const post = (path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: bearerFor(workspaceId),
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(body),
  });

const start = () =>
  post("/v1/sessions", {
    repository_id: "sample-app",
    message: "Fix the flaky test.",
    agent_id: agentId,
  });

const rows = async () => {
  const [made] = await db.select({ n: count() }).from(sessions);
  const [queued] = await db.select({ n: count() }).from(turns);
  return { sessions: made?.n, turns: queued?.n };
};

const REFUSED = {
  code: "AGENT_NOT_RUNNABLE",
  details: { reason_code: "agent_budget_zero" },
};

async function refused(response: Response) {
  expect(response.status).toBe(409);
  expect((await response.json()).error).toMatchObject(REFUSED);
}

const human = (surface: Parameters<typeof callerFor>[1]) =>
  callerFor(
    {
      kind: "user",
      id: person,
      workspace_id: workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    surface,
    randomUUID(),
  );

/** An installation speaking for the person in Slack. */
const slack = (): Caller => ({
  ownerId: workspaceId,
  actor: {
    principal: { kind: "installation", id: randomUUID() },
    userId: person,
    workspaceId,
    apiKeyId: null,
  },
  subject: {
    principal: {
      kind: "installation",
      id: randomUUID(),
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: [],
    },
    actor_user_id: person,
    surface: { kind: "slack", channel_id: "C0OPS", agent_id: agentId },
  } as Caller["subject"],
  requestId: randomUUID(),
});

test.each([
  ["a person in the console", () => human({ kind: "web" })],
  ["a person's mention or DM in Slack", slack],
])(
  "%s: no session and no turn on a budget of 0 or one never set, and one is made as soon as there is a budget",
  async (_who, caller) => {
    const create = () =>
      service.createSession(caller(), {
        idempotencyKey: randomUUID(),
        body: {
          repository_id: "sample-app",
          message: "Fix the flaky test.",
          agent_release_id: releaseId,
        },
      } as Parameters<SessionService["createSession"]>[1]);
    const before = await rows();
    for (const usd of [0, null]) {
      await budget(usd);
      await expect(create()).rejects.toMatchObject(REFUSED);
    }
    expect(await rows()).toEqual(before);

    await budget(0.01);
    await create();
    expect(await rows()).toEqual({
      sessions: Number(before.sessions) + 1,
      turns: Number(before.turns) + 1,
    });
  },
);

test("an API key: the start is 409 AGENT_NOT_RUNNABLE agent_budget_zero with nothing kept, and the next one after a raise from 0 is 201", async () => {
  const before = await rows();
  await refused(await start());
  expect(await rows()).toEqual(before);
  await budget(5);
  expect((await start()).status).toBe(201);
  // Lowered again, the next start is refused again.
  await budget(0);
  await refused(await start());
});

test("a session made before the budget went to 0 takes no message and no resume until there is one again", async () => {
  await budget(5);
  const { session_id: id } = await (await start()).json();
  await budget(0);
  const before = await rows();
  const send = () =>
    post(`/v1/sessions/${id}/messages`, { message: "Go on.", mode: "enqueue" });
  await refused(await send());

  await db.insert(checkpoints).values({
    sessionId: id,
    revision: 0,
    manifestRef: `manifests/${id}/0`,
    manifestSha256: "0".repeat(64),
  });
  const [stopped] = await db
    .update(sessions)
    .set({
      admissionState: "stopped",
      status: "stopped",
      checkpointRevision: 0,
      checkpointCommittedAt: new Date(),
    })
    .where(eq(sessions.id, id))
    .returning({ revision: sessions.revision });
  const resume = () =>
    post(`/v1/sessions/${id}/resume`, { expected_revision: stopped?.revision });
  await refused(await resume());
  // Refused as it was: still stopped, nothing queued.
  const [now] = await db
    .select({ state: sessions.admissionState, revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, id));
  expect(now).toEqual({
    state: "stopped",
    revision: stopped?.revision as number,
  });
  expect(await rows()).toEqual(before);

  await budget(5);
  expect((await resume()).status).toBe(202);
  expect((await send()).status).toBe(202);
});
