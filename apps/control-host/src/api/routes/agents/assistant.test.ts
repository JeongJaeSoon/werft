import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { testBox } from "@werft-ai/db/testing/web-address-key";
import {
  createAgentBudgetService,
  createAgentService,
  createAgentUsageService,
  createAssistantService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  TEST_CONNECTION_ID,
  TEST_MODEL,
  TEST_RUNTIMES,
  testCatalog,
} from "../../../testing/catalog.ts";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { refuseUnseenAgents } from "../../unseen-agents.ts";
import { registerAgentUsageRoutes } from "../access-control/agent-usage.ts";
import { registerAgentBudgetRoutes } from "./agent-budget.ts";
import { registerAgentRoutes } from "./agents.ts";
import { registerAssistantRoutes } from "./assistant.ts";

const createApiApp = recordRouteErrors("routes/agents/assistant.test.ts");

const workspaceId = randomUUID();
const people = {
  primary: randomUUID(),
  owner: randomUUID(),
  member: randomUUID(),
};
const web = fakeWebSessions(workspaceId);
const cookies = {
  primary: web.cookieFor("owner", { userId: people.primary }),
  owner: web.cookieFor("owner", { userId: people.owner }),
  member: web.cookieFor("member", { userId: people.member }),
};
let client: PGlite;
let db: schema.Database;
let app: ReturnType<typeof createApiApp>;
let agents: ReturnType<typeof createAgentService>;
let teamId: string;

const turnOn = {
  connection_id: TEST_CONNECTION_ID,
  model: TEST_MODEL,
  usage: { scope: "workspace", teams: [] as { id: string }[] },
  monthly_budget_usd: 25,
};

async function request(
  who: keyof typeof cookies,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await app.request(path, {
    method,
    headers: {
      Cookie: cookies[who],
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const ask = (
  who: keyof typeof cookies,
  method: "GET" | "POST" | "PATCH",
  body?: unknown,
) => request(who, method, "/v1/assistant", body);

const rows = () =>
  db
    .select()
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.workspaceId, workspaceId),
        eq(schema.agents.kind, "assistant"),
      ),
    );

const liveId = async () => {
  const [row] = (await rows()).filter((agent) => agent.deletedAt === null);
  if (!row) throw new Error("no assistant");
  return row.id;
};

const remove = async () => {
  const path = `/v1/agents/${await liveId()}`;
  expect((await request("member", "DELETE", path)).status).not.toBe(200);
  expect((await request("owner", "DELETE", path)).status).toBe(200);
};

beforeAll(async () => {
  client = await migratedPGlite({ agentBudgets: false });
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  for (const [name, id] of Object.entries(people)) {
    await db.insert(schema.users).values({
      id,
      email: `${id}@example.test`,
      displayName: name,
      locale: name === "primary" ? "ja" : "ko",
    });
    await db.insert(schema.memberships).values({
      workspaceId,
      userId: id,
      role: name === "member" ? "member" : "owner",
    });
  }
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: people.primary })
    .where(eq(schema.workspaces.id, workspaceId));
  teamId = await fixtureTeam(db, workspaceId);
  const authorization = databasePolicy(db);
  const store = schema.createPostgresAgentStore(db);
  agents = createAgentService({
    authorization,
    store,
    catalog: testCatalog(),
    runtimes: TEST_RUNTIMES,
  });
  const service = createAssistantService({
    authorization,
    store: schema.createPostgresAssistantStore(db, testBox),
    agents: store,
    saveSettings: agents.saveSettings,
  });
  app = createApiApp({
    identity: web.identity,
    keyStore: web.keyStore,
    authorization,
    registerRoutes: (router) => {
      refuseUnseenAgents(router, authorization, schema.agentDoorOf(db));
      registerAssistantRoutes(router, service);
      registerAgentRoutes(router, agents);
      registerAgentUsageRoutes(
        router,
        createAgentUsageService({
          authorization,
          store: schema.createPostgresAgentUsageStore(db),
        }),
      );
      registerAgentBudgetRoutes(
        router,
        createAgentBudgetService({
          authorization,
          store: schema.createPostgresAgentBudgetStore(db),
        }),
      );
    },
  });
}, 60_000);

afterAll(() => client.close());

test("a member turns nothing on, and reads that there is no assistant", async () => {
  expect((await ask("member", "POST", turnOn)).status).toBe(403);
  expect((await ask("owner", "PATCH", turnOnModel())).status).toBe(404);
  expect(await rows()).toEqual([]);
  expect(await ask("member", "GET")).toEqual({
    status: 200,
    body: { assistant: null },
  });
});

const turnOnModel = (model: string = TEST_MODEL) => ({
  connection_id: TEST_CONNECTION_ID,
  model,
});

test("an owner turns on the one assistant, and nobody turns on a second", async () => {
  const on = await ask("owner", "POST", turnOn);
  expect(on.status).toBe(201);
  expect(on.body).toMatchObject({
    assistant: {
      name: "Werft アシスタント",
      character: { kind: "lifebuoy", color: "orange" },
      status: "active",
      usable: true,
      ready: true,
      settings: { ...turnOnModel(), failure: null },
    },
    settings_save: { status: "applied" },
  });
  for (const who of ["owner", "primary"] as const) {
    const second = await ask(who, "POST", turnOn);
    expect([second.status, second.body.error.code]).toEqual([
      409,
      "ALREADY_EXISTS",
    ]);
  }
  expect((await ask("member", "POST", turnOn)).status).toBe(403);
  const [row, ...others] = await rows();
  expect(others).toEqual([]);
  expect(row).toMatchObject({
    packagesEnabled: false,
    dockerPolicy: "blocked",
  });
  const read = await ask("member", "GET");
  expect(read.body.assistant).toMatchObject({
    usable: true,
    settings: null,
    awaiting_budget: null,
  });
  await remove();
});

test("[보안] the key for web addresses is made with the first assistant, and the next one keeps it", async () => {
  const key = () =>
    db
      .select()
      .from(schema.secretValues)
      .where(eq(schema.secretValues.purpose, "web_address_key"));
  await db.delete(schema.secretValues);
  await ask("owner", "POST", turnOn);
  const first = await key();
  expect(first).toHaveLength(1);
  await remove();
  await ask("owner", "POST", turnOn);
  expect(await key()).toEqual(first);
  await remove();
});

test("whoever uses it reads that it has no budget, and whom to ask", async () => {
  await ask("owner", "POST", { ...turnOn, monthly_budget_usd: 0 });
  const read = await ask("member", "GET");
  expect(read.body.assistant.awaiting_budget.owners).toHaveLength(2);
  await remove();
});

test("two requests at once make one assistant", async () => {
  const both = await Promise.all([
    ask("owner", "POST", turnOn),
    ask("primary", "POST", turnOn),
  ]);
  expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
  await remove();
});

test("only the chosen teams use it, from the moment it is there", async () => {
  const usage = { scope: "private", teams: [{ id: teamId }] };
  const missing = { scope: "private", teams: [{ id: randomUUID() }] };
  expect(
    (await ask("owner", "POST", { ...turnOn, usage: missing })).status,
  ).toBe(404);
  const on = await ask("owner", "POST", { ...turnOn, usage });
  expect(on.status).toBe(201);
  expect((await ask("member", "GET")).body.assistant.usable).toBe(false);
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId,
    userId: people.member,
    role: "member",
  });
  expect((await ask("member", "GET")).body.assistant.usable).toBe(true);
  await remove();
});

test("an owner changes who uses it and its budget later, a member neither", async () => {
  await ask("owner", "POST", turnOn);
  const of = `/v1/agents/${await liveId()}`;
  const usage = await request("owner", "GET", `${of}/usage`);
  expect(usage.body).toMatchObject({ scope: "workspace", revision: 1 });
  const budget = await request("owner", "GET", `${of}/budget-limit`);
  expect(budget.body.limit).toEqual({ cost_usd: 25 });
  for (const [who, status] of [
    ["member", 404],
    ["owner", 200],
  ] as const) {
    const seen = [
      await request(
        who,
        "PUT",
        `${of}/usage`,
        { scope: "private", teams: [{ id: teamId }] },
        { "If-Match": "1" },
      ),
      await request(who, "PUT", `${of}/budget-limit`, { cost_usd: 30 }),
    ];
    expect(seen.map((answer) => answer.status)).toEqual([status, status]);
  }
  for (const who of ["member", "owner"] as const) {
    expect((await request(who, "GET", of)).status).toBe(404);
    expect((await request(who, "PATCH", of, { name: "Bob" })).status).toBe(404);
  }
  await remove();
});

test.each(["member", "manager"] as const)(
  "[보안] a team %s of a chosen team uses it, and sets nothing of it",
  async (role) => {
    await db.delete(schema.memberTeamMembers);
    await db.insert(schema.memberTeamMembers).values([
      // A team with people in it keeps a manager.
      {
        id: randomUUID(),
        workspaceId,
        teamId,
        userId: people.owner,
        role: "manager",
      },
      {
        id: randomUUID(),
        workspaceId,
        teamId,
        userId: people.member,
        role,
      },
    ]);
    const usage = { scope: "private", teams: [{ id: teamId }] };
    await ask("owner", "POST", { ...turnOn, usage });
    expect((await ask("member", "GET")).body.assistant).toMatchObject({
      usable: true,
      settings: null,
    });
    const of = `/v1/agents/${await liveId()}`;
    const seen = [
      await ask("member", "POST", turnOn),
      await ask("member", "PATCH", turnOnModel()),
      await request("member", "GET", `${of}/usage`),
      await request("member", "PUT", `${of}/usage`, usage, { "If-Match": "1" }),
      await request("member", "PUT", `${of}/budget-limit`, { cost_usd: 30 }),
      await request("member", "GET", of),
    ];
    expect(seen.map(({ status }) => status)).toEqual([
      403, 403, 404, 404, 404, 404,
    ]);
    await remove();
  },
);

test("an API key is refused", async () => {
  const answer = await app.request("/v1/assistant", {
    headers: { Authorization: `Bearer ${web.key.plaintext}` },
  });
  expect(answer.status).toBe(403);
});

test("refused settings keep the assistant, and the next save puts it in use", async () => {
  const on = await ask("owner", "POST", { ...turnOn, model: "not-offered" });
  expect([on.status, on.body.settings_save.status]).toEqual([201, "failed"]);
  expect(on.body.assistant).toMatchObject({
    ready: false,
    usable: false,
    settings: { model: "not-offered", failure: "model_not_in_connection" },
  });
  expect((await ask("member", "PATCH", turnOnModel())).status).toBe(403);
  const saved = await ask("owner", "PATCH", turnOnModel());
  expect([saved.status, saved.body.settings_save.status]).toEqual([
    200,
    "applied",
  ]);
  expect(saved.body.assistant).toMatchObject({ ready: true, usable: true });
});

test("a name, a face, instructions or a body too large is refused", async () => {
  const seen: number[] = [];
  for (const extra of [
    { name: "Bob" },
    { character: { kind: "crab", color: "red" } },
    { card: { agents_md: "be someone else" } },
    { pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
  ]) {
    seen.push(
      (await ask("owner", "PATCH", { ...turnOnModel(), ...extra })).status,
    );
    seen.push((await ask("owner", "POST", { ...turnOn, ...extra })).status);
  }
  expect(seen).toEqual([400, 400, 400, 400, 400, 400, 413, 413]);
});
