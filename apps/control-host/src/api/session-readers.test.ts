import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type ListAdminSessionsResponse,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  createAnswerCheckService,
  createAuthorizationPolicy,
  createSessionAchievementService,
  createSessionService,
  createSessionShareService,
  createUsageService,
  type IdentityStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import { sessionReleases, workspaceRelease } from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "./auth.ts";
import { registerSessionShareRoutes } from "./routes/access-control/session-shares.ts";
import { registerSessionAchievementRoutes } from "./routes/sessions/achievements.ts";
import { registerAnswerCheckRoutes } from "./routes/sessions/answer-checks.ts";
import { registerEventRoutes } from "./routes/sessions/events.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";

// What each person who may see a session is told of it, read through the
// routes with the stores behind them.

const workspaceId = randomUUID();
/** The starter's, open to the onlooker by name. */
const sessionId = randomUUID();
/** Private, with no person who started it; paused past its request's expiry. */
const unstarted = randomUUID();
const COST = "5.125000";
const JUDGE_COST = 0.000321;
const MISMATCH = {
  kind: "no_record" as const,
  quote: "All tests pass.",
  tool_calls: [],
};
const WHO = {
  admin: { role: "owner", told: true },
  agentAdmin: { role: "member", told: true },
  teammate: { role: "member", told: true },
  starter: { role: "member", told: true },
  onlooker: { role: "member", told: false },
} as const;
type Who = keyof typeof WHO;

const cookies = new Map<string, string>();
let client: PGlite;
let app: ReturnType<typeof createApiApp>;

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const { releaseId } = await workspaceRelease(db, { workspaceId });
  const [agent] = await db
    .select({ id: schema.agents.id, team: schema.agents.managingTeamId })
    .from(schema.agentReleases)
    .innerJoin(
      schema.agents,
      eq(schema.agents.id, schema.agentReleases.agentId),
    )
    .where(eq(schema.agentReleases.id, releaseId));
  if (!agent?.team) throw new Error("no agent");
  const ids = new Map<Who, string>();
  const signedIn = new Map<string, { userId: string; role: string }>();
  for (const [who, { role }] of Object.entries(WHO)) {
    const userId = randomUUID();
    ids.set(who as Who, userId);
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: who,
    });
    await db.insert(schema.memberships).values({ workspaceId, userId, role });
    const token = generateWebSessionToken();
    signedIn.set(Buffer.from(hashWebSessionToken(token)).toString("hex"), {
      userId,
      role,
    });
    cookies.set(who, `${WEB_SESSION_COOKIE_NAME}=${token}`);
  }
  const idOf = (who: Who) => ids.get(who) ?? "";
  await db.insert(schema.agentAdmins).values({
    workspaceId,
    agentId: agent.id,
    userId: idOf("agentAdmin"),
  });
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId: agent.team,
    userId: idOf("teammate"),
  });

  for (const [id, starter, scope] of [
    [sessionId, idOf("starter"), "people"],
    [unstarted, null, "private"],
  ] as const) {
    await client.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, created_by_user_id, cost_usd, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', $4, $5, ${sessionPinSqlValues()})`,
      [id, workspaceId, releaseId, starter, COST],
    );
    await db.insert(schema.sessionShares).values({
      sessionId: id,
      ownerId: workspaceId,
      workspaceId,
      scope,
    });
  }
  await db
    .update(schema.sessions)
    .set({ admissionState: "paused", pauseReason: "awaiting_input" })
    .where(eq(schema.sessions.id, unstarted));
  for (const who of ["agentAdmin", "teammate", "admin", "onlooker"] as const) {
    await db.insert(schema.sessionShareTargets).values({
      id: randomUUID(),
      workspaceId,
      sessionId,
      userId: idOf(who),
    });
  }
  const answered = await db
    .insert(schema.turns)
    .values([
      {
        sessionId,
        sequence: 1,
        message: "go",
        status: "completed",
        actorId: idOf("starter"),
        resultJson: {
          result: { subtype: "success" },
          usage: { output_tokens: 7 },
          cost_usd: Number(COST),
        },
      },
      {
        sessionId: unstarted,
        sequence: 1,
        message: "go",
        status: "completed",
      },
    ])
    .returning({ turnId: schema.turns.id, sessionId: schema.turns.sessionId });
  await db.insert(schema.answerChecks).values(
    answered.map((turn) => ({
      ...turn,
      outcome: "differs" as const,
      mismatches: [MISMATCH],
      checkedAt: new Date(),
    })),
  );
  await db.insert(schema.events).values({
    sessionId,
    type: "result",
    payload: { type: "result", usage: { output_tokens: 7 } },
  });
  await db.insert(schema.achievementJudgments).values({
    id: randomUUID(),
    workspaceId,
    ownerId: workspaceId,
    sessionId,
    trigger: "evidence",
    status: "succeeded",
    calls: 1,
    costUsd: JUDGE_COST,
    nextAttemptAt: new Date(),
    finishedAt: new Date(),
  });

  const catalog = testCatalog({ repositories: {} });
  const limits = {
    storageLimitBytes: 1e15,
    sessionCostLimitUsd: 1_000,
    sessionTokenLimit: null,
  };
  const sessionShares = schema.createPostgresSessionShareStore(db);
  const authorization = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
    agents: schema.createDatabaseAgentAuthority(db),
    sessions: sessionShares,
  });
  const sessions = createSessionService({
    place: { observe: async () => {} },
    limits,
    authorization,
    inputs: schema.createPostgresSessionUnitOfWork(db),
    controls: schema.createPostgresSessionControl(db),
    reader: schema.createPostgresSessionReader(db),
    catalog,
    releases: sessionReleases(db, catalog),
    fleet: schema.createPostgresSessionFleet(db),
  });
  const reader = schema.createPostgresUsageReader(db);
  app = createApiApp({
    identity: {
      async resolveWebSession(candidate: Uint8Array) {
        const person = signedIn.get(Buffer.from(candidate).toString("hex"));
        return person === undefined
          ? null
          : {
              ...person,
              sessionId: randomUUID(),
              email: `${person.userId}@example.invalid`,
              displayName: "person",
              locale: null,
              workspaceId,
              expiresAt: new Date(Date.now() + 60_000),
            };
      },
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    registerRoutes: (router) => {
      registerSessionRoutes(router, sessions);
      registerSessionShareRoutes(
        router,
        createSessionShareService({ authorization, store: sessionShares }),
        sessions,
      );
      registerEventRoutes(router, sessions, {
        wakeup: { wait: () => new Promise<void>(() => {}) },
      });
      registerUsageRoutes(
        router,
        createUsageService({ authorization, reader, limits } as never),
      );
      registerSessionAchievementRoutes(
        router,
        createSessionAchievementService({
          authorization,
          store: schema.createPostgresAchievementJudgments(db),
          judgeConnections: { ids: async () => [] },
        }),
      );
      registerAnswerCheckRoutes(
        router,
        createAnswerCheckService({
          authorization,
          store: schema.createPostgresAnswerCheckStore(db),
        }),
      );
    },
  });
}, 60_000);

afterAll(async () => {
  await client?.close();
});

const get = (who: Who, path: string) =>
  app.request(path, { headers: { cookie: cookies.get(who) ?? "" } });

async function read(who: Who, path: string) {
  const response = await get(who, path);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text);
}

describe.each(
  Object.entries(WHO).map(([who, { told }]) => [who as Who, told] as const),
)("%s, who is told what the session cost: %p", (who, told) => {
  const cost = told ? COST : undefined;

  test("in the list, the counts and the detail", async () => {
    const { items } = await read(who, "/v1/sessions");
    expect(items).toHaveLength(1);
    expect([items[0].id, items[0].cost_usd]).toEqual([sessionId, cost]);
    expect((await read(who, "/v1/sessions/counts")).cost_usd).toBe(cost);
    expect((await read(who, `/v1/sessions/${sessionId}`)).cost_usd).toBe(cost);
  });

  test("in its usage, refused whole to who is not", async () => {
    const response = await get(who, `/v1/sessions/${sessionId}/usage`);
    const body = await response.json();
    expect([response.status, body.cost?.amount_usd]).toEqual([
      told ? 200 : 403,
      cost,
    ]);
    expect(JSON.stringify(body).includes(COST)).toBe(told);
  });

  test("in what judging its achievements cost, a cost of its own", async () => {
    const listed = await read(who, `/v1/sessions/${sessionId}/achievements`);
    expect(listed.judgment_count).toBe(1);
    expect([listed.judge_cost_usd, listed.judge_estimated_call_count]).toEqual(
      told ? [JUDGE_COST, 0] : [undefined, undefined],
    );
  });

  test("not in what checking its answers found, which everyone reads", async () => {
    const listed = await read(who, `/v1/sessions/${sessionId}/answer-checks`);
    expect(listed).toEqual({
      items: [
        {
          turn_id: "1",
          outcome: "differs",
          mismatches: [MISMATCH],
          checked_at: expect.any(String),
        },
      ],
    });
  });

  test("never in its turns and events, whose token counts everyone reads", async () => {
    const turns = `/v1/sessions/${sessionId}/turns`;
    const detail = await read(who, `${turns}/1`);
    expect(detail.usage).toEqual({ output_tokens: 7 });
    const texts = [detail, await read(who, turns)].map((body) =>
      JSON.stringify(body),
    );
    const stream = await get(who, `/v1/sessions/${sessionId}/events`);
    expect(stream.status).toBe(200);
    const events = stream.body?.getReader();
    let text = "";
    while (events !== undefined && !text.includes("output_tokens")) {
      const { done, value } = await events.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await events?.cancel();
    expect(text).toContain("output_tokens");
    for (const body of [...texts, text]) {
      expect(body).not.toContain("cost_usd");
      expect(body).not.toContain("5.125");
    }
  });
});

test("nobody reads the answer checks of a session they do not see, nor of one that was hidden", async () => {
  const status = async (who: Who, id: string) =>
    (await get(who, `/v1/sessions/${id}/answer-checks`)).status;
  for (const who of Object.keys(WHO) as Who[]) {
    expect([who, await status(who, unstarted)]).toEqual([who, 404]);
  }
  await client.query(
    "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, $2, 'own')",
    [sessionId, randomUUID()],
  );
  for (const who of Object.keys(WHO) as Who[]) {
    expect([who, await status(who, sessionId)]).toEqual([who, 404]);
  }
  await client.query("DELETE FROM hidden_sessions WHERE session_id = $1", [
    sessionId,
  ]);
});

test("an owner finds a private session no person started, which they do not see, and ends it with a reason", async () => {
  expect((await get("admin", `/v1/sessions/${unstarted}`)).status).toBe(404);
  const { items }: ListAdminSessionsResponse = await read(
    "admin",
    "/v1/workspace/sessions",
  );
  expect(
    items
      .filter(
        (item) =>
          item.share_scope === "private" && item.created_by_user_id === null,
      )
      .map((item) => item.session_id as string),
  ).toEqual([unstarted]);

  const end = (path: string, body: Record<string, unknown>) =>
    app.request(path, {
      method: "POST",
      headers: {
        cookie: cookies.get("admin") ?? "",
        "content-type": "application/json",
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify(body),
    });
  const { rows } = await client.query<{ revision: number }>(
    "SELECT revision FROM sessions WHERE id = $1",
    [unstarted],
  );
  const expected_revision = rows[0]?.revision;
  expect(
    (await end(`/v1/sessions/${unstarted}/terminate`, { expected_revision }))
      .status,
  ).toBe(404);
  const ended = await end(`/v1/workspace/sessions/${unstarted}/terminate`, {
    expected_revision,
    justification: "nobody answers it",
  });
  expect(ended.status, await ended.clone().text()).toBe(202);
  const after = (await read("admin", "/v1/workspace/sessions"))
    .items as ListAdminSessionsResponse["items"];
  expect(
    after.find((item) => item.session_id === unstarted)?.admission_state,
  ).toBe("closed");
});
