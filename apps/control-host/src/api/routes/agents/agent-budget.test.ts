import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  listAgentBudgetsResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  agentAdmins,
  budgetAccounts,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentBudgetStore,
  createPostgresDecisionLog,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type AgentBudgetService,
  type Caller,
  callerFor,
  createAgentBudgetService,
  createAuthorizationPolicy,
  InvalidCursorError,
  type Principal,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentBudgetRoutes } from "./agent-budget.ts";

const createApiApp = recordRouteErrors("routes/agents/agent-budget.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";
const LIMIT = { cost_usd: 50 };

const app = (service: Partial<AgentBudgetService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentBudgetRoutes(router, service as AgentBudgetService),
  });

const call = (
  api: ReturnType<typeof app>,
  method: "GET" | "PUT",
  path: string,
  body?: unknown,
) =>
  api.request(path, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const failing =
  (code: "FORBIDDEN" | "NOT_FOUND" | "REVISION_CONFLICT") => async () => {
    throw new SessionServiceError(code, code);
  };

describe("/v1/agents/{id}/budget-limit, the route alone", () => {
  const path = `/v1/agents/${AGENT}/budget-limit`;

  test("a bad amount, another field or a body too large is refused before the service", async () => {
    for (const body of [
      { cost_usd: -1 },
      { cost_usd: 100_000_000 },
      { cost_usd: null },
      { cost_usd: "50" },
      {},
      { ...LIMIT, tokens: 1000 },
      { ...LIMIT, agent_id: AGENT },
      { ...LIMIT, expected_revision: "" },
    ]) {
      expect((await call(app({}), "PUT", path, body)).status).toBe(400);
    }
    expect(
      (
        await call(app({}), "PUT", path, {
          ...LIMIT,
          pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
        })
      ).status,
    ).toBe(413);
  });

  test("the service's refusals keep their status", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
    ] as const) {
      expect(
        (await call(app({ getAgentBudgetLimit: failing(code) }), "GET", path))
          .status,
      ).toBe(status);
    }
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["REVISION_CONFLICT", 409],
    ] as const) {
      expect(
        (
          await call(
            app({ putAgentBudgetLimit: failing(code) }),
            "PUT",
            path,
            LIMIT,
          )
        ).status,
      ).toBe(status);
    }
    const saved = await call(
      app({
        putAgentBudgetLimit: async (_caller, agentId, body) => ({
          agent_id: agentId,
          limit: { cost_usd: body.cost_usd },
          revision: "2",
          receipt_id: RECEIPT,
        }),
      }),
      "PUT",
      path,
      LIMIT,
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      agent_id: AGENT,
      limit: { cost_usd: 50 },
      revision: "2",
      receipt_id: RECEIPT,
    });
  });
});

test("/v1/agent-budgets, the route alone: a page as the service gives it, a bad page refused, refusals keep their status", async () => {
  const queries: unknown[] = [];
  const page = {
    items: [
      {
        agent_id: AGENT,
        name: "release keeper",
        team: null,
        limit: LIMIT,
        revision: null,
        usage: {
          period_start: "2026-12-01",
          time_zone: "UTC",
          agent_stop_percent: 100,
          estimated_call_count: 0,
          cost_usd: {
            spent: 41.6,
            billed: 40,
            converted: 1.6,
            converted_in_workspace: true,
            reserved: 0,
            agent_stopped: false,
            stopped: false,
          },
          tokens: { spent: 1200, reserved: 0 },
        },
        unpriced_model: null,
        days: [{ date: "2026-12-01", cost_usd: 41.6, tokens: 1200 }],
      },
    ],
    next_cursor: "next",
  };
  const listed = app({
    listAgentBudgets: async (_caller, query) => {
      queries.push(query);
      if (query.cursor === "forged") throw new InvalidCursorError();
      return page;
    },
  });
  const read = await call(listed, "GET", "/v1/agent-budgets?limit=100");
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual(page);
  expect((await call(listed, "GET", "/v1/agent-budgets")).status).toBe(200);
  expect(queries).toEqual([{ limit: 100 }, { limit: 50 }]);
  for (const bad of ["?cursor=forged", "?limit=0", "?limit=101"]) {
    expect(
      (await call(listed, "GET", `/v1/agent-budgets${bad}`)).status,
      bad,
    ).toBe(400);
  }
  expect(
    (
      await call(
        app({ listAgentBudgets: failing("FORBIDDEN") }),
        "GET",
        "/v1/agent-budgets",
      )
    ).status,
  ).toBe(403);
});

describe("/v1/agents/{id}/budget-limit over the real policy and stores", () => {
  let pool: PGlite;
  let db: schema.Database;
  let service: AgentBudgetService;
  const ws = { a: "", b: "" };
  const agentOf = { a: "", b: "" };
  const people: Record<"admin" | "agentAdmin" | "member", Caller> = {
    admin: undefined as never,
    agentAdmin: undefined as never,
    member: undefined as never,
  };

  async function person(workspaceId: string, role: WorkspaceRole) {
    const id = crypto.randomUUID();
    await db.insert(users).values({
      id,
      email: `${id}@example.invalid`,
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId: id, role });
    const caller = callerFor(
      {
        kind: "user",
        id,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
    return { id, caller };
  }

  async function agentIn(workspaceId: string) {
    const id = crypto.randomUUID();
    await fixtureAgent(db, {
      id,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `agent-${id.slice(0, 8)}`,
      name: "budgeted",
    });
    return id;
  }

  beforeEach(async () => {
    pool = await migratedPGlite({ agentBudgets: false });
    db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
    for (const key of ["a", "b"] as const) {
      ws[key] = crypto.randomUUID();
      await db
        .insert(workspaces)
        .values({ id: ws[key], slug: `ws-${key}`, name: key });
      agentOf[key] = await agentIn(ws[key]);
    }
    people.admin = (await person(ws.a, "owner")).caller;
    people.member = (await person(ws.a, "member")).caller;
    const agentAdmin = await person(ws.a, "member");
    people.agentAdmin = agentAdmin.caller;
    await db.insert(agentAdmins).values({
      workspaceId: ws.a,
      agentId: agentOf.a,
      userId: agentAdmin.id,
    });
    service = createAgentBudgetService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      }),
      store: createPostgresAgentBudgetStore(db),
    });
  });

  afterEach(async () => {
    await pool.close();
  });

  // The routes' caller is a key; the person given stands for it.
  const as = (who: Caller) =>
    createApiApp({
      registerRoutes: (router) =>
        registerAgentBudgetRoutes(router, {
          getAgentBudgetLimit: (_key, id) =>
            service.getAgentBudgetLimit(who, id),
          putAgentBudgetLimit: (_key, id, body) =>
            service.putAgentBudgetLimit(who, id, body),
          listAgentBudgets: (_key, query) =>
            service.listAgentBudgets(who, query),
        }),
    });
  const read = async (who: Caller, agentId = agentOf.a) => {
    const response = await call(
      as(who),
      "GET",
      `/v1/agents/${agentId}/budget-limit`,
    );
    return { status: response.status, body: (await response.json()) as never };
  };
  const save = async (who: Caller, body: unknown, agentId = agentOf.a) => {
    const response = await call(
      as(who),
      "PUT",
      `/v1/agents/${agentId}/budget-limit`,
      body,
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  const limitOf = async (who: Caller) =>
    ((await read(who)).body as { limit: unknown; revision: unknown }).limit;
  const receiptRows = async () =>
    (
      await pool.query<{ resource: unknown; result: unknown }>(
        "SELECT target_ref->'resource' AS resource, result FROM receipts WHERE operation = 'set_agent_budget_limit'",
      )
    ).rows;
  const serviceKey = () =>
    callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: ws.a,
        workspace_id: ws.a,
        scopes: [...scopesForRole("owner")],
      },
      { kind: "api" },
      crypto.randomUUID(),
      { creatorId: null },
    );
  // This month's account row of the agent, as the ledger would keep it.
  const account = (spentCostUsd: number, reservedCostUsd: number) =>
    db.insert(budgetAccounts).values({
      id: crypto.randomUUID() as never,
      workspaceId: ws.a,
      ownerKind: "agent",
      ownerId: agentOf.a,
      periodStart:
        sql`date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date` as never,
      spentCostUsd,
      reservedCostUsd,
    });

  test("an owner's PUT is what the next GET reads, with one receipt", async () => {
    const saved = await save(people.admin, {
      cost_usd: 120.5,
      expected_revision: null,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.limit).toEqual({ cost_usd: 120.5 });
    const got = await read(people.admin);
    expect(got.status).toBe(200);
    const body = got.body as {
      agent_id: string;
      limit: unknown;
      revision: string;
      usage: unknown;
    };
    expect(body.agent_id).toBe(agentOf.a);
    expect(body.limit).toEqual({ cost_usd: 120.5 });
    expect(body.revision).toBe(saved.body.revision as string);
    expect(await receiptRows()).toEqual([
      {
        resource: { kind: "agent", id: agentOf.a },
        result: {
          from: { cost_usd: 0 },
          to: { cost_usd: 120.5 },
        },
      },
    ]);
  });

  test("an agent no budget was set for reads 0 and stopped, as one set to 0 does", async () => {
    const zero = {
      status: 200,
      body: {
        limit: { cost_usd: 0 },
        usage: { cost_usd: { agent_stopped: true, stopped: true } },
      },
    };
    expect(await read(people.admin)).toMatchObject(zero);
    await save(people.admin, { cost_usd: 40 });
    expect((await save(people.admin, { cost_usd: 0 })).body.limit).toEqual({
      cost_usd: 0,
    });
    expect(await read(people.admin)).toMatchObject(zero);
  });

  test("a revision other than the one now held is 409 and writes nothing", async () => {
    const first = await save(people.admin, { cost_usd: 10 });
    await save(people.admin, {
      cost_usd: 20,
      expected_revision: first.body.revision,
    });
    const late = await save(people.admin, {
      cost_usd: 30,
      expected_revision: first.body.revision,
    });
    expect(late.status).toBe(409);
    expect((late.body as { error: { code: string } }).error.code).toBe(
      "REVISION_CONFLICT",
    );
    expect(await limitOf(people.admin)).toEqual({ cost_usd: 20 });
    expect((await receiptRows()).length).toBe(2);
  });

  test("the agent's manager reads it (200) and may not set it (403)", async () => {
    await save(people.admin, { cost_usd: 75 });
    expect(await read(people.agentAdmin)).toMatchObject({
      status: 200,
      body: { limit: { cost_usd: 75 } },
    });
    const refused = await save(people.agentAdmin, {
      cost_usd: 1000,
    });
    expect(refused.status).toBe(403);
    expect(await limitOf(people.admin)).toEqual({ cost_usd: 75 });
  });

  test("a member who neither manages the workspace nor administers the agent: GET and PUT 403", async () => {
    expect((await read(people.member)).status).toBe(403);
    expect((await save(people.member, { cost_usd: 5 })).status).toBe(403);
  });

  test("another workspace's agent is 404 to an owner, read or set", async () => {
    await pool.query(
      "INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd) VALUES ($1, 'agent', $2, 9)",
      [ws.b, agentOf.b],
    );
    expect((await read(people.admin, agentOf.b)).status).toBe(404);
    expect((await save(people.admin, { cost_usd: 5 }, agentOf.b)).status).toBe(
      404,
    );
    expect(
      (
        await pool.query(
          "SELECT workspace_id::text, cost_usd::float8 AS cost_usd FROM budget_limits WHERE subject_id = $1",
          [agentOf.b],
        )
      ).rows,
    ).toEqual([{ workspace_id: ws.b, cost_usd: 9 }]);
  });

  test("/v1/agent-budgets: an owner reads this workspace's agents alone (200); the agent's manager, a member and an API key are 403", async () => {
    await save(people.admin, { cost_usd: 75 });
    await account(1.5, 0.5);
    const list = (who: Caller) => call(as(who), "GET", "/v1/agent-budgets");
    const read = await list(people.admin);
    expect(read.status).toBe(200);
    expect(
      listAgentBudgetsResponseSchema.parse(await read.json()),
    ).toMatchObject({
      items: [
        {
          agent_id: agentOf.a,
          name: "budgeted",
          team: { name: "fixture team" },
          limit: { cost_usd: 75 },
          usage: { cost_usd: { spent: 1.5, billed: 1.5, reserved: 0.5 } },
        },
      ],
      next_cursor: null,
    });
    for (const who of [people.agentAdmin, people.member, serviceKey()]) {
      const refused = await list(who);
      expect(refused.status).toBe(403);
      expect(await refused.json()).not.toHaveProperty("items");
    }
  });

  test("the same limit sent again is unchanged: no receipt, receipt_id null", async () => {
    const first = await save(people.admin, { cost_usd: 50 });
    const again = await save(people.admin, { cost_usd: 50 });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      agent_id: agentOf.a,
      limit: { cost_usd: 50 },
      revision: first.body.revision,
      receipt_id: null,
    });
    expect((await receiptRows()).length).toBe(1);
  });

  // The store, called past the policy, as after a decision made before a
  // change of the person's right committed.
  const storeSet = (principal: Principal) =>
    createPostgresAgentBudgetStore(db).set({
      workspaceId: ws.a,
      agentId: agentOf.a,
      principal,
      receiptId: crypto.randomUUID(),
      limit: { costUsd: 5 },
    });
  const noLimitRow = async () =>
    expect(
      (
        await pool.query(
          "SELECT 1 FROM budget_limits WHERE subject = 'agent' AND subject_id = $1",
          [agentOf.a],
        )
      ).rows,
    ).toEqual([]);

  test("the store reads the right again: an owner demoted since is outranked", async () => {
    const demoted = await person(ws.a, "owner");
    await pool.query(
      "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
      [ws.a, demoted.id],
    );
    expect(await storeSet(demoted.caller)).toEqual({ outcome: "outranked" });
    await noLimitRow();
  });

  test("the store reads the right again: a disabled owner or a service key is actor_inactive", async () => {
    const disabled = await person(ws.a, "owner");
    await pool.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
      disabled.id,
    ]);
    expect(await storeSet(disabled.caller)).toEqual({
      outcome: "actor_inactive",
    });
    expect(await storeSet(serviceKey())).toEqual({ outcome: "actor_inactive" });
    await noLimitRow();
  });

  test("the store reads the right again: the agent's own manager is outranked", async () => {
    expect(await storeSet(people.agentAdmin)).toEqual({
      outcome: "outranked",
    });
    await noLimitRow();
  });

  test("a month cut in Asia/Seoul: usage names the zone and that zone's 1st", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('budget_time_zone', $1::jsonb)",
      [JSON.stringify("Asia/Seoul")],
    );
    // clock_timestamp() on the search path ahead of pg_catalog's: 2026-12-31
    // 16:00 UTC is 2027-01-01 01:00 in Seoul.
    const path = (await pool.query<{ search_path: string }>("SHOW search_path"))
      .rows[0]?.search_path;
    await pool.exec(`CREATE SCHEMA IF NOT EXISTS frozen_clock;
      CREATE OR REPLACE FUNCTION frozen_clock.clock_timestamp()
        RETURNS timestamptz LANGUAGE sql VOLATILE
        AS 'SELECT ''2026-12-31T16:00:00Z''::timestamptz';
      SET search_path = ${path}, frozen_clock, pg_catalog`);
    try {
      const got = await read(people.admin);
      expect(got.status).toBe(200);
      expect(got.body).toMatchObject({
        usage: { period_start: "2027-01-01", time_zone: "Asia/Seoul" },
      });
    } finally {
      await pool.exec(`SET search_path = ${path}`);
    }
  });

  test("stopped: spent reaching 100% is true, 99% is false, held beside it or not; what nobody is billed for is told apart", async () => {
    await save(people.admin, { cost_usd: 100 });
    await account(99, 0);
    const usage = async () =>
      ((await read(people.admin)).body as { usage: Record<string, unknown> })
        .usage;
    expect((await usage()).cost_usd).toEqual({
      spent: 99,
      billed: 99,
      converted: 0,
      converted_in_workspace: false,
      reserved: 0,
      agent_stopped: false,
      stopped: false,
    });
    const set = (columns: string) =>
      pool.query(
        `UPDATE budget_accounts SET ${columns} WHERE owner_kind = 'agent' AND owner_id = $1`,
        [agentOf.a],
      );
    await set("reserved_cost_usd = 1, spent_converted_usd = 40.5");
    expect(await usage()).toMatchObject({
      agent_stop_percent: 100,
      short_of_percent: null,
      cost_usd: {
        spent: 99,
        billed: 58.5,
        converted: 40.5,
        converted_in_workspace: true,
        reserved: 1,
        agent_stopped: false,
        stopped: false,
      },
      tokens: { spent: 0, reserved: 0 },
    });
    await set("reserved_cost_usd = 0, spent_cost_usd = 100");
    expect(await usage()).toMatchObject({
      cost_usd: { spent: 100, agent_stopped: true, stopped: true },
    });
  });
});
