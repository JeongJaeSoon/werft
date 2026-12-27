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
  usageToolCallsResponseSchema,
  WEB_SESSION_COOKIE_NAME,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  addUpModelCallDays,
  agentAdmins,
  archiveModelCalls,
  attempts,
  conversations,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresModelCallStore,
  createPostgresUsageReader,
  deletedSources,
  events,
  executions,
  memberships,
  modelCallAddedDays,
  modelCallArchives,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  providerUsage,
  sessionShares,
  sessions,
  toolCalls,
  turns,
  users,
  workspaces,
} from "@werft-ai/db";
import { memoryBucket } from "@werft-ai/db/testing/archive-bucket";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  createAuthorizationPolicy,
  createModelCallService,
  createUsageService,
  type IdentityStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateWebSessionToken, hashWebSessionToken } from "../../auth.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { keyBearerFor } from "../../test-support/bearer.ts";
import { registerModelCallRoutes } from "./model-calls.ts";
import { registerUsageRoutes } from "./usage.ts";

const createApiApp = recordRouteErrors("routes/usage/model-calls.test.ts");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Midnight: the day before is over, and added up. */
const NOW = new Date(Math.floor(Date.now() / DAY) * DAY - DAY + 90 * 60_000);
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const workspaceId = randomUUID();
const AGENTS = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
const PEOPLE = {
  admin: randomUUID(),
  /** An admin of agent A alone. */
  lead: randomUUID(),
  member: randomUUID(),
  other: randomUUID(),
};
type Person = keyof typeof PEOPLE;
const COOKIES = Object.fromEntries<string>(
  Object.keys(PEOPLE).map((who) => [who, generateWebSessionToken()]),
) as Record<Person, string>;
const signedOut = new Set<Person>();
const hex = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
const roleOf = (who: Person): WorkspaceRole =>
  who === "admin" ? "admin" : "member";

let client: PGlite;
let db: schema.Database;
let app: ReturnType<typeof createApiApp>;
const bucket = memoryBucket();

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
    ["agent-c", AGENTS.c, PEOPLE.other],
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
    registerRoutes: (router) => {
      registerUsageRoutes(
        router,
        createUsageService({
          authorization,
          reader: createPostgresUsageReader(db),
          modelCalls: createPostgresModelCallStore(db, { archive: bucket }),
          limits: {
            executionSeats: { seats: 1, basis: "configured" },
            storageLimitBytes: 1,
            maxTurnSeconds: 60,
            sessionCostLimitUsd: 1,
            sessionTokenLimit: null,
            providerMaxRetries: 0,
          },
        }),
      );
      registerModelCallRoutes(
        router,
        createModelCallService({
          authorization,
          store: createPostgresModelCallStore(db, { archive: bucket }),
          connectionIds: () => ["conn-a", "conn-b", "conn-idle"],
          traceIds: {
            turn: (sessionId, turn) => `trace-${sessionId}-${turn}`,
            conversationTurn: (turnId) => `trace-${turnId}`,
          },
          now: () => NOW,
        }),
      );
    },
  });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  signedOut.clear();
  bucket.objects.clear();
  bucket.fail = undefined;
  for (const table of [
    modelCalls,
    toolCalls,
    events,
    sessions,
    sessionShares,
    turns,
    deletedSources,
    conversations,
    attempts,
    executions,
    modelCallAddedDays,
    modelCallArchives,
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
/** The start of a day old enough to be moved. */
const OLD = Math.floor(NOW.getTime() / DAY) * DAY - 40 * DAY;
const between = (from: number, to: number) =>
  `from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`;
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

/** All that is told `who` of the calls `query` keeps. */
async function keptBy(
  who: Person,
  query: string,
  scopes = ["me", "all"],
  periods = ["24h", "30d"],
) {
  const answers: string[] = [];
  for (const scope of scopes) {
    for (const period of periods) {
      const asked = `scope=${scope}&period=${period}&${query}`;
      for (const path of ["/summary", "/duration", "/busy", "", "/file"]) {
        const response = await get(who, `${path}?${asked}`);
        expect(response.status, path).toBe(200);
        answers.push(`${path} ${scope} ${period} ${await response.text()}`);
      }
    }
  }
  return answers;
}

/** Calls in the lead's session, most of agents the sessions list does not name to them. */
async function callsOfHiddenAgents() {
  const gone = randomUUID();
  const sessionId = await session("lead", "Fix the login");
  const sent: string[] = [];
  for (const agentId of [AGENTS.a, AGENTS.b, AGENTS.b, AGENTS.c, gone]) {
    // Three that failed in one hour, for a busy one.
    for (const endedAs of ["succeeded", "busy"] as const) {
      sent.push(await call({ sessionId, agentId, endedAs }));
    }
  }
  const [, , ofHidden = ""] = sent;
  return { gone, sessionId, sent, ofHidden };
}
const findText = async (who: Person, number: string) =>
  (await get(who, `/find?number=${number}`)).text();

// Four tests: together their requests pass one test's time limit on a slow runner.
test("[보안] an agent the sessions list does not name to one has no name or id here; its calls count", async () => {
  const { gone, sessionId, sent, ofHidden } = await callsOfHiddenAgents();
  const told = async (who: Person) => {
    const month = "scope=all&period=30d";
    const summary = await read(
      who,
      `/summary?${month}`,
      modelCallSummaryResponseSchema,
    );
    expect(summary.period_call_count).toBe(sent.length);
    const everywhere = [
      ...(await keptBy(who, "")),
      ...(await Promise.all(
        [`/find?number=${sessionId}`, `/${ofHidden}`].map(async (path) =>
          (await get(who, path)).text(),
        ),
      )),
    ].join("\n");
    const { items } = await read(who, `?${month}`, modelCallListResponseSchema);
    return {
      named: ["agent-a", "agent-b", "agent-c"].filter((name) =>
        everywhere.includes(name),
      ),
      ids: Object.values(AGENTS).filter((id) => everywhere.includes(id)),
      hidden: items.filter((item) => item.agent_hidden).length,
      gone: items.filter((item) => item.agent_id === gone).length,
      choices: summary.filters.agents
        .map(({ key, label, agent_hidden, results }) => [
          key,
          label,
          agent_hidden ?? false,
          results.succeeded,
        ])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    };
  };
  expect(await told("lead")).toEqual({
    named: ["agent-a"],
    ids: [AGENTS.a],
    hidden: 6,
    gone: 2,
    choices: [
      [AGENTS.a, "agent-a", false, 1],
      [gone, null, false, 1],
      // Two agents and three calls, in one row that tells of neither.
      [null, null, true, 3],
    ],
  });
  expect(await told("admin")).toMatchObject({
    named: ["agent-a", "agent-b", "agent-c"],
    hidden: 0,
    gone: 2,
  });
});

test("[보안] the id of an agent the sessions list does not name to one finds what an id there is none of does", async () => {
  await callsOfHiddenAgents();
  const none = randomUUID();
  const kept = await keptBy("lead", `agent_id=${none}`);
  const found = await findText("lead", none);
  for (const id of [AGENTS.b, AGENTS.b.toUpperCase()]) {
    expect(await keptBy("lead", `agent_id=${id}`)).toEqual(kept);
    expect(await findText("lead", id)).toBe(found);
  }
});

test("[보안] the name of an agent the sessions list does not name to one finds what a name there is none of does", async () => {
  await callsOfHiddenAgents();
  expect(await keptBy("lead", "q=agent-b")).toEqual(
    await keptBy("lead", "q=agent-z"),
  );
});

test("an agent's id and its name find its calls for one told of it", async () => {
  const { ofHidden } = await callsOfHiddenAgents();
  expect(await findText("admin", AGENTS.b)).toContain(ofHidden);
  for (const query of [`agent_id=${AGENTS.b}`, "q=agent-b"]) {
    expect((await keptBy("admin", query)).join()).toContain(ofHidden);
  }
});

test("[보안] a session's title is told and looked through as the sessions list serves it, from the days added up and from the calls", async () => {
  const source = { team_id: "T1", channel_id: "C1", ts: "1700000001.000001" };
  const made = await session("lead", "Zebra stripes");
  const given = await session("lead", "Yellow submarine");
  for (const sessionId of [made, given]) {
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "go",
      status: "completed",
      actorId: PEOPLE.lead,
      sources: { direct: [source], inherited: [] },
    });
    for (const day of [0, 2, 3]) {
      await call({ sessionId, endedAt: ago(day * DAY + HOUR) });
    }
  }
  await db
    .update(sessions)
    .set({ titleSource: "generated" })
    .where(eq(sessions.id, made));
  const [ofMade = ""] = (
    await read("lead", `/find?number=${made}`, modelCallFindResponseSchema)
  ).items.map(({ id }) => id);
  // A lead's calls are read one by one, and an admin's month from its days.
  const month = (who: Person, query: string) =>
    keptBy(who, query, ["all"], ["30d"]);
  const answers = async (who: Person) => ({
    zebra: await month(who, "q=zebra"),
    yellow: (await month(who, "q=yellow")).join(),
    none: await month(who, "q=no-such-name"),
    everywhere: [
      ...(await month(who, "")),
      await (await get(who, `/find?number=${made}`)).text(),
      await (await get(who, `/${ofMade}`)).text(),
    ].join(),
  });
  for (const added of [false, true]) {
    if (added) await addUpModelCallDays(db, { budgetMs: 60_000 });
    for (const who of ["lead", "admin"] as const) {
      await db.delete(deletedSources);
      const before = await answers(who);
      expect(before.zebra).not.toEqual(before.none);
      expect(before.everywhere).toContain("Zebra");
      await db.insert(deletedSources).values({
        workspaceId,
        teamId: source.team_id,
        channelId: source.channel_id,
        ts: source.ts,
        deletedAt: NOW,
      });
      const after = await answers(who);
      expect(after.zebra).toEqual(after.none);
      expect(after.none).toEqual(before.none);
      expect(after.everywhere).not.toContain("Zebra");
      // One a person gave stays, and so do the calls themselves.
      expect(after.yellow).toBe(before.yellow);
      expect(after.everywhere).toContain("Yellow");
      expect(after.everywhere).toContain(ofMade);
    }
  }
  expect((await db.select().from(modelCallAddedDays)).length).toBeGreaterThan(
    0,
  );
});

test("recording began, for everyone and whatever they pick, with the workspace's own first call", async () => {
  const since = async (who: Person, query = "scope=all&period=24h") =>
    (await read(who, `/summary?${query}`, modelCallSummaryResponseSchema))
      .recorded_since;
  const other = randomUUID();
  await db.insert(workspaces).values({ id: other, slug: other, name: "Other" });
  await call({ workspaceId: other, endedAt: ago(90 * DAY) });
  await call({ workspaceId: null, endedAt: ago(91 * DAY) });
  for (const who of ["admin", "member"] as const) {
    expect(await since(who)).toBeNull();
  }
  const secret = await session("other", "secret plan");
  await narrow(secret);
  const first = ago(9 * DAY);
  await call({ sessionId: secret, endedAt: first });
  await call({ sessionId: await session("member", "Fix"), endedAt: ago(1) });
  const hour = new Date(Math.floor(first.getTime() / HOUR) * HOUR);
  for (const who of ["admin", "lead", "member", "other"] as const) {
    for (const query of [
      "scope=me&period=1h",
      "scope=all&period=30d",
      "scope=all&period=24h&model=model-z&q=none",
    ]) {
      expect(await since(who, query)).toBe(hour.toISOString());
    }
  }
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

test("a call names the tools it asked for and each use of a tool its call, but none of a session or a call one may not see", async () => {
  const [ownA, openA] = [
    await session("member", "Fix the login"),
    await session("other", "Sweep the logs"),
  ];
  const used = async (sessionId: string, messageId: string, name: string) => {
    const [event] = await db
      .insert(events)
      .values({
        sessionId,
        type: "tool_use",
        attemptId: "att-1",
        payload: {},
        neutral: { provider_message_id: messageId },
      })
      .returning({ id: events.id });
    if (event === undefined) throw new Error("no event");
    await db.insert(toolCalls).values({
      useEventId: event.id,
      ord: 1,
      sessionId,
      attemptKey: "att-1",
      toolUseId: `use-${event.id}`,
      name,
      at: ago(HOUR - event.id),
      createdAt: ago(HOUR),
      outcome: "ok",
      ms: 40,
    });
  };
  const of = (sessionId: string, providerMessageId: string | null) =>
    call({ sessionId, attemptId: "att-1", providerMessageId });
  const first = await of(ownA, "msg_1");
  const second = await of(ownA, "msg_2");
  const unnumbered = await of(ownA, null);
  const others = await of(openA, "msg_3");
  await used(ownA, "msg_1", "Bash");
  await used(ownA, "msg_1", "Read");
  await used(ownA, "msg_1", "Bash");
  await used(ownA, "msg_2", "Bash");
  await used(ownA, "msg_unknown", "Bash");
  await used(openA, "msg_3", "Bash");

  const toolsOf = async (who: Person, id: string) =>
    (await read(who, `/${id}`, modelCallDetailResponseSchema)).tools?.map(
      ({ name, duration_ms, outcome }) => [name, duration_ms, outcome],
    );
  expect(await toolsOf("member", first)).toEqual([
    ["Bash", 40, "ok"],
    ["Read", 40, "ok"],
    ["Bash", 40, "ok"],
  ]);
  expect(await toolsOf("member", second)).toEqual([["Bash", 40, "ok"]]);
  expect(await toolsOf("member", unnumbered)).toEqual([]);

  const callsOf = async (who: Person, scope: string) => {
    const since = ago(2 * HOUR).toISOString();
    const response = await app.request(
      `/v1/usage/tools/Bash/calls?scope=${scope}&since=${since}`,
      { headers: { Cookie: `${WEB_SESSION_COOKIE_NAME}=${COOKIES[who]}` } },
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return usageToolCallsResponseSchema
      .parse(body)
      .calls.map(({ session_id, model_call_id }) => [
        session_id,
        model_call_id,
      ]);
  };
  const own = [
    [ownA, undefined],
    [ownA, second],
    [ownA, first],
    [ownA, first],
  ];
  expect(await callsOf("member", "me")).toEqual(own);
  expect(await callsOf("admin", "installation")).toEqual([
    [openA, others],
    ...own,
  ]);
  await narrow(ownA);
  expect(await callsOf("admin", "installation")).toEqual([[openA, others]]);
  expect((await get("admin", `/${first}`)).status).toBe(404);
  expect(await callsOf("member", "me")).toEqual(own);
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
  const signs = ["+cmd", "-2", "@sum", "  =2+2", "\u3000+3", "＝4", "－5"];
  const titles = ["=1+1", ...signs, "\tx", "\nx", 'a "b", c', "6 = 6"];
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
  const quoted = signs.map((sign) => `'${sign}`);
  for (const cell of [...quoted, "'\tx", `"'\nx"`, "6 = 6"]) {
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
    ...[`/${randomUUID()}?`, `/find?number=${randomUUID()}&`].flatMap(
      (read) => [`${read}from=${at}`, `${read}${between(OLD, OLD + DAY + 1)}`],
    ),
    // No text PostgreSQL holds has a NUL.
    "/find?number=a%00b",
    ...["", "/summary", "/duration", "/busy", "/file"].flatMap((read) =>
      ["q", "model", "agent_id", "connection_id"].map(
        (asked) => `${read}?${EVERY}&${asked}=a%00b`,
      ),
    ),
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
  expect((await get("admin", "/a%00b")).status).toBe(404);
});

test("a picked time of a year PostgreSQL cannot read, or that rounds up to one, answers 400, and the years beside them are read", async () => {
  const statuses = async (from: string, to: string) =>
    Promise.all(
      ["", "/summary", "/duration", "/connections", "/file"].map(
        async (read) => {
          const asked = read === "/connections" ? "period=24h" : EVERY;
          const { status } = await get(
            "admin",
            `${read}?${asked}&from=${from}&to=${to}`,
          );
          return status;
        },
      ),
    );
  const all = (status: number) => Array.from({ length: 5 }, () => status);
  expect({
    zero: await statuses("0000-06-01T00:00:00Z", "0000-06-01T01:00:00Z"),
    intoOne: await statuses("0000-12-31T23:30:00Z", "0001-01-01T00:30:00Z"),
    one: await statuses("0001-01-01T00:00:00Z", "0001-01-01T00:30:00Z"),
    last: await statuses("9998-12-31T22:30:00Z", "9998-12-31T23:30:00Z"),
    rounded: await statuses("9999-12-31T22:30:00Z", "9999-12-31T23:30:00Z"),
    noTime: await statuses("x", "y"),
  }).toEqual({
    zero: all(400),
    intoOne: all(400),
    one: all(200),
    last: all(200),
    rounded: all(400),
    noTime: all(400),
  });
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

const THAT_DAY = between(OLD, OLD + DAY);
const oldDay = new Date(OLD).toISOString().slice(0, 10);

/** The calls of one old day: a member's, another's and a failed one. */
async function oldCalls() {
  const ownA = await session("member", "Fix the login");
  const openA = await session("other", "Sweep the logs");
  const endedAt = new Date(OLD + 5 * HOUR);
  const paid = await call({
    sessionId: ownA,
    attemptId: "att-1",
    turnSequence: 1,
    providerMessageId: "msg_1",
    endedAt,
  });
  await db.insert(providerUsage).values({
    exchangeId: paid,
    sessionId: ownA,
    attemptId: "att-1",
    model: "model-a",
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    estimated: false,
    costUsd: 0.25,
    pricedBy: "table",
    recordedAt: endedAt,
  });
  const failed = await call({
    sessionId: ownA,
    attemptId: "att-1",
    endedAs: "busy",
    httpStatus: 529,
    firstHeaderMs: null,
    endedAt: new Date(OLD + 6 * HOUR),
  });
  const others = await call({
    sessionId: openA,
    endedAt: new Date(OLD + 7 * HOUR),
  });
  return { ownA, openA, paid, failed, others };
}
async function moveOldCalls() {
  for (const _ of ["added up", "checked"]) {
    await addUpModelCallDays(db, { budgetMs: 60_000 });
  }
  const told = await archiveModelCalls(db, bucket, {
    afterDays: 30,
    dryRun: false,
  });
  expect(told.failed).toBe(0);
  expect(
    await db
      .select({ id: modelCalls.exchangeId })
      .from(modelCalls)
      .where(lt(modelCalls.endedAt, new Date(OLD + DAY))),
  ).toEqual([]);
}

test("[보안] a day moved to file storage is answered word for word as before, and each person is still told of their own calls alone", async () => {
  const it = await oldCalls();
  const asked = [
    `/summary?${EVERY}&${THAT_DAY}`,
    `/duration?${EVERY}&${THAT_DAY}`,
    `/connections?period=24h&${THAT_DAY}`,
    `?${EVERY}&${THAT_DAY}`,
    `?${EVERY}&${THAT_DAY}&result=busy`,
    `?${EVERY}&${THAT_DAY}&sort=longest`,
    `/file?${EVERY}&${THAT_DAY}&language=en`,
    `/${it.paid}`,
    ...[it.paid, it.failed, it.others].map((id) => `/${id}?${THAT_DAY}`),
    `/find?number=${it.ownA}&${THAT_DAY}`,
  ];
  const people = ["member", "other", "lead", "admin"] as const;
  const told = async () => {
    const answers: Record<string, unknown> = {};
    for (const who of people) {
      for (const path of asked) {
        const response = await get(who, path);
        const { status } = response;
        // A refusal has its request's own number.
        answers[`${who} ${path}`] =
          status === 200 ? await response.text() : status;
      }
    }
    return answers;
  };
  const before = await told();
  await moveOldCalls();
  expect(await told()).toEqual(before);

  const listOf = async (who: Person) =>
    idsOf(
      await read(who, `?${EVERY}&${THAT_DAY}`, modelCallListResponseSchema),
    );
  expect(await listOf("member")).toEqual([it.paid, it.failed].sort());
  expect(await listOf("other")).toEqual([it.others]);
  expect(await listOf("admin")).toEqual([it.paid, it.failed, it.others].sort());
  expect((await get("other", `/${it.paid}?${THAT_DAY}`)).status).toBe(404);
  // Narrowed after the move: gone for all but its starter.
  await narrow(it.ownA);
  expect(await listOf("admin")).toEqual([it.others]);
  expect(await listOf("member")).toEqual([it.paid, it.failed].sort());
});

test("a moved call is found by its number while its cost tells the day, and a failed one once its day is given", async () => {
  const it = await oldCalls();
  const find = (id: string, more = "") =>
    read("member", `/find?number=${id}${more}`, modelCallFindResponseSchema);
  expect(await find(it.failed)).not.toHaveProperty("moved_through");
  await moveOldCalls();
  expect(idsOf(await find(it.paid))).toEqual([it.paid]);
  expect(await find(it.failed)).toEqual({
    found: null,
    items: [],
    next_cursor: null,
    moved_through: oldDay,
  });
  const byDay = await find(it.failed, `&${THAT_DAY}`);
  expect([byDay.found, idsOf(byDay)]).toEqual(["call", [it.failed]]);
  // A call that may not be seen answers like a number there is none of.
  expect(await find(it.others)).toEqual(await find(randomUUID()));
  expect(await find(it.others, `&${THAT_DAY}`)).toEqual(
    await find(randomUUID(), `&${THAT_DAY}`),
  );
  expect((await get("member", `/${it.failed}`)).status).toBe(404);
  expect((await get("member", `/${it.failed}?${THAT_DAY}`)).status).toBe(200);
});

test("over 24 hours with moved calls in them are listed and written to a file, and counted for nobody", async () => {
  const it = await oldCalls();
  const month = `scope=all&period=30d&${between(OLD, OLD + 2 * DAY)}`;
  expect((await get("member", `/summary?${month}`)).status).toBe(200);
  await moveOldCalls();
  expect(
    idsOf(await read("member", `?${month}`, modelCallListResponseSchema)),
  ).toEqual([it.paid, it.failed].sort());
  expect((await get("member", `/file?${month}`)).status).toBe(200);
  // One with no call there is refused alike.
  for (const who of ["member", "lead"] as const) {
    for (const path of [
      `/summary?${month}`,
      `/duration?${month}`,
      `?${month}&sort=longest`,
    ]) {
      const response = await get(who, path);
      expect(response.status, path).toBe(400);
      expect(
        apiErrorResponseSchema.parse(await response.json()).error.details,
      ).toEqual({ reason_code: "moved_calls_over_a_day" });
    }
  }
});

test("a day that cannot be read from file storage answers 503, and never as one with no calls", async () => {
  const it = await oldCalls();
  await moveOldCalls();
  bucket.fail = "get";
  for (const path of [
    `/summary?${EVERY}&${THAT_DAY}`,
    `/duration?${EVERY}&${THAT_DAY}`,
    `?${EVERY}&${THAT_DAY}`,
    `/${it.paid}`,
    `/find?number=${it.paid}`,
  ]) {
    const response = await get("member", path);
    expect(response.status, path).toBe(503);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error.details,
    ).toEqual({ reason_code: "archived_calls_unreadable" });
  }
});

test("a tool leads to its call after the call was moved", async () => {
  const it = await oldCalls();
  const at = new Date(OLD + 5 * HOUR);
  const [event] = await db
    .insert(events)
    .values({
      sessionId: it.ownA,
      type: "tool_use",
      attemptId: "att-1",
      createdAt: at,
      payload: {},
      neutral: { provider_message_id: "msg_1" },
    })
    .returning({ id: events.id });
  if (event === undefined) throw new Error("no event");
  await db.insert(toolCalls).values({
    useEventId: event.id,
    ord: 1,
    sessionId: it.ownA,
    attemptKey: "att-1",
    toolUseId: `use-${event.id}`,
    name: "Bash",
    at,
    createdAt: at,
    outcome: "ok",
    ms: 40,
  });
  await moveOldCalls();
  const response = await app.request(
    `/v1/usage/tools/Bash/calls?scope=me&since=${new Date(OLD).toISOString()}`,
    { headers: { Cookie: `${WEB_SESSION_COOKIE_NAME}=${COOKIES.member}` } },
  );
  const { calls: uses } = usageToolCallsResponseSchema.parse(
    await response.json(),
  );
  expect(uses.map(({ model_call_id }) => model_call_id)).toEqual([it.paid]);
  const { tools } = await read(
    "member",
    `/${it.paid}`,
    modelCallDetailResponseSchema,
  );
  expect(tools?.map(({ name }) => name)).toEqual(["Bash"]);
});
