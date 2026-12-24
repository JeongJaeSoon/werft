import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  type ConversationId,
  modelCallBusyResponseSchema,
  modelCallConnectionsResponseSchema,
  modelCallDetailResponseSchema,
  modelCallFindResponseSchema,
  modelCallListResponseSchema,
  modelCallSummaryResponseSchema,
  WEB_SESSION_COOKIE_NAME,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  addUpModelCallDays,
  agentAdmins,
  attempts,
  conversations,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresModelCallStore,
  executions,
  memberships,
  modelCallAddedDays,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  sessionShares,
  sessions,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  createAuthorizationPolicy,
  createModelCallService,
  type IdentityStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateWebSessionToken, hashWebSessionToken } from "../../auth.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { keyBearerFor } from "../../test-support/bearer.ts";
import { registerModelCallRoutes } from "./model-calls.ts";

const createApiApp = recordRouteErrors("routes/usage/model-calls.test.ts");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Midnight: the day before is over, and added up. */
const NOW = new Date(Math.floor(Date.now() / DAY) * DAY - DAY + 90 * 60_000);
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const workspaceId = randomUUID();
const AGENTS = { a: randomUUID(), b: randomUUID() };
const PEOPLE = {
  admin: randomUUID(),
  /** An admin of agent A alone. */
  lead: randomUUID(),
  member: randomUUID(),
  other: randomUUID(),
};
type Person = keyof typeof PEOPLE;
const COOKIES = Object.fromEntries(
  Object.keys(PEOPLE).map((who) => [who, generateWebSessionToken()]),
) as Record<Person, string>;
const signedOut = new Set<Person>();
const hex = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
const roleOf = (who: Person): WorkspaceRole =>
  who === "admin" ? "admin" : "member";

let client: PGlite;
let db: schema.Database;
let app: ReturnType<typeof createApiApp>;

beforeAll(async () => {
  client = await migratedPGlite();
  // What a call hangs on is not under test: no foreign keys, no triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as schema.Database;
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "calls", name: "Calls" });
  for (const [who, id] of Object.entries(PEOPLE)) {
    await db
      .insert(users)
      .values({ id, email: `${who}@example.com`, displayName: who });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: id, role: roleOf(who as Person) });
  }
  const managingTeamId = await fixtureTeam(db, workspaceId);
  for (const [slug, id, userId] of [
    ["agent-a", AGENTS.a, PEOPLE.lead],
    ["agent-b", AGENTS.b, PEOPLE.other],
  ] as const) {
    await fixtureAgent(
      db,
      { id, workspaceId, managingTeamId, slug, name: slug },
      { userId },
    );
  }
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
  });
  app = createApiApp({
    authorization,
    identity: {
      resolveWebSession: async (hash: Uint8Array) => {
        const who = (Object.keys(COOKIES) as Person[]).find(
          (name) => hex(hashWebSessionToken(COOKIES[name])) === hex(hash),
        );
        if (who === undefined || signedOut.has(who)) return null;
        return {
          sessionId: PEOPLE[who],
          userId: PEOPLE[who],
          email: `${who}@example.com`,
          displayName: who,
          locale: null,
          workspaceId,
          role: roleOf(who),
          expiresAt: new Date(Date.now() + HOUR),
        };
      },
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    registerRoutes: (router) =>
      registerModelCallRoutes(
        router,
        createModelCallService({
          authorization,
          store: createPostgresModelCallStore(db),
          connectionIds: () => ["conn-a", "conn-b", "conn-idle"],
          traceIds: {
            turn: (sessionId, turn) => `trace-${sessionId}-${turn}`,
            conversationTurn: (turnId) => `trace-${turnId}`,
          },
          now: () => NOW,
        }),
      ),
  });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  signedOut.clear();
  for (const table of [
    modelCalls,
    sessions,
    sessionShares,
    conversations,
    attempts,
    executions,
    modelCallAddedDays,
    modelCallDayHours,
    modelCallDayPlaces,
    modelCallDaySums,
  ]) {
    await db.delete(table);
  }
});

const get = (who: Person, path: string) =>
  app.request(`/v1/usage/model-calls${path}`, {
    headers: { Cookie: `${WEB_SESSION_COOKIE_NAME}=${COOKIES[who]}` },
  });
async function read<T>(
  who: Person,
  path: string,
  schemaOf: { parse(value: unknown): T },
): Promise<T> {
  const response = await get(who, path);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return schemaOf.parse(body);
}

async function session(by: Person, title: string, id = randomUUID()) {
  await db.insert(sessions).values({
    id,
    ownerId: workspaceId,
    workspaceId,
    createdByUserId: PEOPLE[by],
    title,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
  });
  return id;
}
/** 나만 보기: only its starter sees it from now on. */
const narrow = (sessionId: string) =>
  db.insert(sessionShares).values({
    sessionId,
    ownerId: workspaceId,
    workspaceId,
    scope: "people",
  });
async function dm(who: Person, agentId: string) {
  const id = randomUUID() as ConversationId;
  await db.insert(conversations).values({
    id,
    workspaceId,
    agentId,
    kind: "dm",
    personUserId: PEOPLE[who],
  });
  return id;
}
async function call(values: Partial<typeof modelCalls.$inferInsert>) {
  const exchangeId = values.exchangeId ?? randomUUID();
  const endedAt = values.endedAt ?? ago(HOUR);
  await db.insert(modelCalls).values({
    kind: values.conversationId ? "m2" : "session",
    workspaceId,
    agentId: AGENTS.a,
    connectionId: "conn-a",
    model: "model-a",
    endedAs: "succeeded",
    httpStatus: 200,
    firstHeaderMs: 900,
    durationMs: 9_000,
    recordedAt: endedAt,
    ...values,
    endedAt,
    exchangeId,
  });
  return exchangeId;
}

/** Calls of agents A and B, each person's own, and one session of the member's. */
async function calls() {
  const [ownA, openA, openB] = [
    await session("member", "Fix the login"),
    await session("other", "Sweep the logs"),
    await session("other", "Read the plan"),
  ];
  const memberDm = await dm("member", AGENTS.b);
  return {
    ownA,
    openA,
    openB,
    calls: {
      ownA: await call({
        sessionId: ownA,
        turnSequence: 1,
        attemptId: "att-1",
      }),
      openA: await call({ sessionId: openA }),
      openB: await call({
        sessionId: openB,
        agentId: AGENTS.b,
        connectionId: "conn-b",
        model: "model-b",
      }),
      dm: await call({
        conversationId: memberDm,
        agentId: AGENTS.b,
        requesterUserId: PEOPLE.member,
        connectionId: "conn-b",
        model: "model-b",
        endedAt: ago(2 * HOUR),
      }),
    },
  };
}

const EVERY = "scope=all&period=24h";
const idsOf = ({ items }: { items: { id: string }[] }) =>
  items.map(({ id }) => id).sort();

test("a member is told of their own calls, an agent's admin of the agent's too, and the workspace's admin of every agent's, wherever they ask", async () => {
  const it = await calls();
  const { ownA, openA, openB, dm: own } = it.calls;
  for (const [who, scope, seen] of [
    ["member", "all", [ownA, own]],
    ["member", "me", [ownA, own]],
    ["lead", "all", [ownA, openA]],
    ["lead", "me", []],
    // The member's direct message is theirs, not even the admin's.
    ["admin", "all", [ownA, openA, openB]],
    ["admin", "me", []],
  ] as const) {
    const query = `scope=${scope}&period=24h`;
    const label = `${who} ${scope}`;
    const list = await read(who, `?${query}`, modelCallListResponseSchema);
    expect(idsOf(list), label).toEqual([...seen].sort());
    const summary = await read(
      who,
      `/summary?${query}`,
      modelCallSummaryResponseSchema,
    );
    expect(summary.period_call_count, label).toBe(seen.length);
    const counted = (of: { results: Record<string, number> }[]) =>
      of.reduce((sum, { results }) => sum + (results.succeeded ?? 0), 0);
    expect(counted(summary.buckets), label).toBe(seen.length);
    for (const choices of [
      summary.filters.models,
      summary.filters.agents,
      summary.filters.connections,
      summary.filters.kinds,
    ]) {
      expect(counted(choices), label).toBe(seen.length);
    }
    const file = await (await get(who, `/file?${query}`)).text();
    expect(file.trim().split("\r\n"), label).toHaveLength(seen.length + 1);
  }
});

test("only the admin is told of connections with no call they may see, and each connection's figures are of the calls the asker sees", async () => {
  await calls();
  const told = async (who: Person) =>
    (
      await read(
        who,
        "/connections?period=24h",
        modelCallConnectionsResponseSchema,
      )
    ).connections.map((of) => [of.connection_id, of.state, of.call_count]);
  expect(await told("admin")).toEqual([
    ["conn-a", "ok", 2],
    ["conn-b", "ok", 1],
    ["conn-idle", "idle", 0],
  ]);
  expect(await told("lead")).toEqual([["conn-a", "ok", 2]]);
  expect(await told("member")).toEqual([
    ["conn-a", "ok", 1],
    ["conn-b", "ok", 1],
  ]);
});

/** All each path tells `who`; a file's lines too. */
async function everything(who: Person, id: string) {
  const answers: string[] = [];
  for (const path of [
    ...["1h", "24h", "7d", "30d"].flatMap((period) => [
      `/summary?scope=all&period=${period}`,
      `/duration?scope=all&period=${period}`,
      `/connections?period=${period}`,
      `/busy?scope=all&period=${period}`,
      `?scope=all&period=${period}&sort=longest`,
      `/file?scope=all&period=${period}`,
    ]),
    `/summary?${EVERY}&result=busy&result=succeeded&model=model-a`,
    `/summary?${EVERY}&q=secret`,
    `?${EVERY}&q=secret`,
    `/find?number=${id}`,
    `/${id}`,
  ]) {
    const response = await get(who, path);
    expect(response.status, path).toBe(200);
    answers.push(`${path} ${await response.text()}`);
  }
  return answers;
}

test("a call one may not see changes no answer at all, nor does its number answer unlike one there is none of", async () => {
  const it = await calls();
  const before = {
    lead: await everything("lead", it.calls.ownA),
    admin: await everything("admin", it.calls.ownA),
  };
  const secret = await session("other", "secret plan");
  await narrow(secret);
  const hidden = await dm("member", AGENTS.a);
  const sent: string[] = [];
  for (const place of [{ sessionId: secret }, { conversationId: hidden }]) {
    for (const [nth, endedAs] of [
      "succeeded",
      "busy",
      "busy",
      "busy",
    ].entries()) {
      for (const seen of [
        {},
        { model: "secret-model", connectionId: "conn-secret" },
      ]) {
        sent.push(
          await call({
            ...place,
            ...seen,
            endedAs: endedAs as "succeeded" | "busy",
            httpStatus: endedAs === "busy" ? 429 : 200,
            firstHeaderMs: 100,
            durationMs: 50_000,
            endedAt: ago(30 * 60_000 + nth * 1_000),
            providerRequestId: `req_${nth}`,
            attemptId: "att-secret",
          }),
        );
      }
    }
  }
  const [firstHidden = ""] = sent;
  for (const who of ["lead", "admin"] as const) {
    expect(await everything(who, it.calls.ownA)).toEqual(before[who]);
    const unknown = await (
      await get(who, `/find?number=${randomUUID()}`)
    ).text();
    for (const number of [firstHidden, secret, "att-secret", "req_1"]) {
      const found = await get(who, `/find?number=${number}`);
      expect(await found.text(), number).toBe(unknown);
    }
    const [shut, none] = await Promise.all(
      [firstHidden, randomUUID()].map(async (id) => {
        const response = await get(who, `/${id}`);
        const { error } = apiErrorResponseSchema.parse(await response.json());
        return { status: response.status, ...error, request_id: null };
      }),
    );
    expect(shut).toEqual(none as NonNullable<typeof none>);
    expect(shut?.status).toBe(404);
  }
  // What was hidden is there for whom it is.
  const theirs = await read(
    "other",
    `/find?number=${secret}`,
    modelCallFindResponseSchema,
  );
  expect(theirs).toMatchObject({ found: "session" });
  expect(theirs.items).toHaveLength(8);
});

test("another agent's number finds an agent's admin nothing, and an execution's is looked for only for the workspace's admin", async () => {
  const it = await calls();
  const found = async (who: Person, number: string) =>
    (await read(who, `/find?number=${number}`, modelCallFindResponseSchema))
      .found;
  expect(await found("lead", AGENTS.a)).toBe("agent");
  expect(await found("lead", AGENTS.b)).toBeNull();
  expect(await found("lead", it.openB)).toBeNull();
  expect(await found("admin", AGENTS.b)).toBe("agent");
  await db.insert(attempts).values({
    id: "att-1",
    sessionId: it.ownA,
    executionId: "exec-1",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: NOW,
  });
  await db.insert(executions).values({
    id: "exec-1",
    sessionId: it.ownA,
    backend: "fake",
    generation: 1,
    desiredState: "running",
    observedState: "running",
  });
  expect(await found("admin", "exec-1")).toBe("execution");
  expect(await found("lead", "exec-1")).toBeNull();
  const detail = (who: Person) =>
    read(who, `/${it.calls.ownA}`, modelCallDetailResponseSchema);
  expect(await detail("admin")).toMatchObject({
    execution_id: "exec-1",
    trace_id: `trace-${it.ownA}-1`,
  });
  expect(await detail("lead")).toMatchObject({
    attempt_id: "att-1",
    execution_id: null,
    trace_id: null,
  });
});

test("a session narrowed to its starter is gone from the next answer, from its days added up too", async () => {
  const [ownA, openA] = [
    await session("member", "Fix the login"),
    await session("other", "Sweep the logs"),
  ];
  for (const day of [2, 3, 4]) {
    await call({ sessionId: ownA, endedAt: ago(day * DAY) });
    await call({ sessionId: openA, endedAt: ago(day * DAY) });
  }
  await addUpModelCallDays(db, { budgetMs: 60_000 });
  expect(
    (await db.select().from(modelCallAddedDays)).length,
  ).toBeGreaterThanOrEqual(3);
  const counted = async (who: Person) => {
    const month = "scope=all&period=30d";
    const { period_call_count } = await read(
      who,
      `/summary?${month}`,
      modelCallSummaryResponseSchema,
    );
    const { connections } = await read(
      who,
      "/connections?period=30d",
      modelCallConnectionsResponseSchema,
    );
    const { items } = await read(who, `?${month}`, modelCallListResponseSchema);
    return [period_call_count, connections[0]?.call_count, items.length];
  };
  expect(await counted("lead")).toEqual([6, 6, 6]);
  expect(await counted("admin")).toEqual([6, 6, 6]);
  await narrow(ownA);
  expect(await counted("lead")).toEqual([3, 3, 3]);
  expect(await counted("admin")).toEqual([3, 3, 3]);
  expect(await counted("member")).toEqual([3, 3, 3]);
  const [lead] = await db
    .delete(agentAdmins)
    .where(eq(agentAdmins.userId, PEOPLE.lead))
    .returning();
  expect(await counted("lead")).toEqual([0, undefined, 0]);
  if (lead) await db.insert(agentAdmins).values(lead);
});

test("a call a person stopped and one of an unknown end count, and are of no ratio", async () => {
  const sessionId = await session("member", "Fix the login");
  for (const [endedAs, httpStatus] of [
    ["succeeded", 200],
    ["busy", 429],
    ["error", 401],
    ["error", 500],
    ["broken", 200],
    ["stopped", 200],
    ["cut", null],
    ["unreported", null],
  ] as const) {
    await call({ sessionId, endedAs, httpStatus });
  }
  const summary = await read(
    "admin",
    `/summary?${EVERY}`,
    modelCallSummaryResponseSchema,
  );
  expect(summary.filters.results).toEqual({
    succeeded: 1,
    busy: 1,
    refused: 1,
    model_error: 1,
    interrupted: 1,
    stopped: 1,
    unknown: 2,
  });
  const { connections } = await read(
    "admin",
    "/connections?period=24h",
    modelCallConnectionsResponseSchema,
  );
  expect(connections[0]).toMatchObject({
    connection_id: "conn-a",
    state: "failing",
    call_count: 5,
    failed_count: 4,
  });
});

test("a filter given more than once keeps the calls of any of its values", async () => {
  const it = await calls();
  const list = (query: string) =>
    read("admin", `?${EVERY}&${query}`, modelCallListResponseSchema);
  expect(idsOf(await list("model=model-b"))).toEqual([it.calls.openB]);
  expect(idsOf(await list("model=model-b&model=model-a"))).toHaveLength(3);
  expect(idsOf(await list("q=SWEEP"))).toEqual([it.calls.openA]);
  expect(idsOf(await list("connection_id=conn-idle"))).toEqual([]);
});

test("a picked time is one bucket, and one the period has left behind still has its connections", async () => {
  const sessionId = await session("member", "Fix the login");
  await call({ sessionId, endedAt: ago(20 * HOUR) });
  const [from, to] = [ago(20 * HOUR + 60_000), ago(20 * HOUR - 60_000)].map(
    (at) => at.toISOString(),
  );
  const picked = `period=1h&from=${from}&to=${to}`;
  const summary = await read(
    "admin",
    `/summary?scope=all&${picked}`,
    modelCallSummaryResponseSchema,
  );
  expect(summary.period).toEqual({ since: from ?? "", until: to ?? "" });
  expect(summary.buckets).toHaveLength(1);
  expect(summary.period_call_count).toBe(1);
  const { connections } = await read(
    "admin",
    `/connections?${picked}`,
    modelCallConnectionsResponseSchema,
  );
  expect(connections[0]).toMatchObject({
    connection_id: "conn-a",
    state: "ok",
  });
});

test("a model's busy hours are told of from every call one sees, and counted by the scope", async () => {
  const [own, others] = [
    await session("lead", "Fix the login"),
    await session("other", "Sweep the logs"),
  ];
  const at = ago(3 * HOUR);
  for (const nth of [0, 1, 2]) {
    await call({
      sessionId: others,
      endedAs: "busy",
      httpStatus: 429,
      endedAt: new Date(at.getTime() + nth),
    });
  }
  const spells = async (scope: string) =>
    (
      await read(
        "lead",
        `/busy?scope=${scope}&period=24h`,
        modelCallBusyResponseSchema,
      )
    ).spells;
  expect(await spells("all")).toMatchObject([
    { model: "model-a", failed_count: 3, connection_ids: ["conn-a"] },
  ]);
  expect(await spells("me")).toEqual([]);
  // One of their own that failed once the busy hour was over is not of it.
  await call({ sessionId: own, endedAs: "unreached", endedAt: ago(HOUR) });
  expect(await spells("me")).toEqual([]);
  await call({ sessionId: own, endedAs: "busy", httpStatus: 429, endedAt: at });
  expect(await spells("me")).toMatchObject([{ failed_count: 1 }]);
});

test("the file has a line a call, oldest first, in the asked language, and runs no text as a formula", async () => {
  const titles = ["=1+1", "+cmd", "-2", "@sum", "\tx", "\nx", 'a "b", c'];
  const rows: string[] = [];
  for (const [nth, title] of titles.entries()) {
    const sessionId = await session("member", title);
    rows.push(
      await call({
        sessionId,
        turnSequence: 1,
        endedAt: ago(HOUR - nth * 1_000),
        inputTokens: 1,
        outputTokens: 2,
        cacheCreationInputTokens: 3,
        cacheReadInputTokens: 4,
      }),
    );
  }
  const response = await get("admin", `/file?${EVERY}&language=ko`);
  expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Content-Disposition")).toStartWith(
    'attachment; filename="model-calls-',
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const file = new TextDecoder().decode(bytes);
  const endedAt = ago(HOUR).toISOString().slice(0, 19).replace("T", " ");
  expect(file).toStartWith("끝난 시각 (UTC),결과,모델,연결,");
  expect(file).toContain(
    `\r\n${endedAt},성공,model-a,conn-a,agent-a,세션,'=1+1,1,1,0.9,9,1,4,3,2,,${rows[0]},`,
  );
  for (const cell of ["'+cmd", "'-2", "'@sum", "'\tx", `"'\nx"`]) {
    expect(file).toContain(`,세션,${cell},1,1,`);
  }
  expect(file).toContain(',"a ""b"", c",');
  expect(rows.map((id) => file.indexOf(id))).toEqual(
    rows.map((id) => file.indexOf(id)).sort((a, b) => a - b),
  );
  const english = await (await get("admin", `/file?${EVERY}`)).text();
  expect(english).toStartWith("Ended (UTC),Result,");
});

test("a file breaks off, and does not end as a whole one, once its reader has signed out", async () => {
  const sessionId = await session("member", "Fix the login");
  await db.insert(modelCalls).values(
    Array.from({ length: 1_001 }, (_, nth) => ({
      exchangeId: randomUUID(),
      kind: "session" as const,
      workspaceId,
      agentId: AGENTS.a,
      sessionId,
      connectionId: "conn-a",
      model: "model-a",
      endedAs: "succeeded" as const,
      endedAt: ago(HOUR - nth),
    })),
  );
  const whole = await (await get("admin", `/file?${EVERY}`)).text();
  expect(whole.trim().split("\r\n")).toHaveLength(1_002);
  const response = await get("admin", `/file?${EVERY}`);
  expect(response.status).toBe(200);
  signedOut.add("admin");
  await expect(response.text()).rejects.toThrow("signed out");
});

test("a query it cannot read answers 400", async () => {
  const at = ago(HOUR).toISOString();
  for (const path of [
    "/summary?period=24h",
    "/summary?scope=team&period=24h",
    "/summary?scope=all&period=2d",
    `/summary?${EVERY}&result=lost`,
    `/summary?${EVERY}&from=${at}`,
    `/summary?${EVERY}&from=${at}&to=${ago(2 * HOUR).toISOString()}`,
    `/duration?scope=all&period=1h&from=${ago(3 * HOUR).toISOString()}&to=${at}`,
    "/connections?period=2d",
    "/busy?period=24h",
    "/find",
    "/find?number=%20",
    `/find?number=${randomUUID()}&limit=0`,
    `/file?${EVERY}&language=fr`,
    `?${EVERY}&sort=cheapest`,
    `?${EVERY}&cursor=x`,
  ]) {
    const response = await get("admin", path);
    expect(response.status, path).toBe(400);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  }
});

test("no key reads the model calls, and nobody who is not signed in", async () => {
  for (const path of [
    `/summary?${EVERY}`,
    `/duration?${EVERY}`,
    "/connections?period=24h",
    `/busy?${EVERY}`,
    `/find?number=${randomUUID()}`,
    `/file?${EVERY}`,
    `?${EVERY}`,
    `/${randomUUID()}`,
  ]) {
    const url = `/v1/usage/model-calls${path}`;
    const byKey = await app.request(url, {
      headers: { Authorization: keyBearerFor(workspaceId) },
    });
    expect(byKey.status, path).toBe(403);
    expect((await app.request(url)).status, path).toBe(401);
  }
});
