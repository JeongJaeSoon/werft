import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentAdmins,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentBudgetAlertStore,
  createPostgresDecisionLog,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type AgentBudgetAlertService,
  type Caller,
  callerFor,
  createAgentBudgetAlertService,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentBudgetAlertRoutes } from "./agent-budget-alerts.ts";

const createApiApp = recordRouteErrors(
  "routes/agents/agent-budget-alerts.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";

const call = (api: ReturnType<typeof createApiApp>) =>
  api.request("/v1/agent-budget-alerts", {
    headers: { Authorization: bearerFor(WORKSPACE) },
  });

type Item = { agent_id: string; agent_name: string; line: number };

describe("/v1/agent-budget-alerts over the real policy and stores", () => {
  let pool: PGlite;
  let db: schema.Database;
  let service: AgentBudgetAlertService;
  const ws = { a: "", b: "" };
  const agentOf = { mine: "", other: "", elsewhere: "" };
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

  async function agentIn(workspaceId: string, name: string) {
    const id = crypto.randomUUID();
    await fixtureAgent(db, {
      id,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `agent-${id.slice(0, 8)}`,
      name,
    });
    return id;
  }

  // The agent's account of a month (0 this one, -1 the last) with its lines.
  async function alerts(
    workspaceId: string,
    agentId: string,
    lines: number[],
    monthsAgo = 0,
  ) {
    const account = crypto.randomUUID();
    await pool.query(
      `INSERT INTO budget_accounts (id, workspace_id, owner_kind, owner_id, period_start)
       VALUES ($1, $2, 'agent', $3,
         (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')
           - make_interval(months => $4))::date)`,
      [account, workspaceId, agentId, monthsAgo],
    );
    for (const line of lines) {
      await pool.query(
        "INSERT INTO agent_budget_alerts (account_id, line, workspace_id) VALUES ($1, $2, $3)",
        [account, line, workspaceId],
      );
    }
  }

  beforeEach(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema }) as unknown as schema.Database;
    for (const key of ["a", "b"] as const) {
      ws[key] = crypto.randomUUID();
      await db
        .insert(workspaces)
        .values({ id: ws[key], slug: `ws-${key}`, name: key });
    }
    agentOf.mine = await agentIn(ws.a, "mine");
    agentOf.other = await agentIn(ws.a, "other");
    agentOf.elsewhere = await agentIn(ws.b, "elsewhere");
    people.admin = (await person(ws.a, "admin")).caller;
    people.member = (await person(ws.a, "member")).caller;
    const agentAdmin = await person(ws.a, "member");
    people.agentAdmin = agentAdmin.caller;
    await db.insert(agentAdmins).values({
      workspaceId: ws.a,
      agentId: agentOf.mine,
      userId: agentAdmin.id,
    });
    service = createAgentBudgetAlertService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      }),
      store: createPostgresAgentBudgetAlertStore(db),
    });
    await alerts(ws.a, agentOf.mine, [80, 100]);
    await alerts(ws.a, agentOf.other, [80]);
    await alerts(ws.b, agentOf.elsewhere, [80, 100]);
  });

  afterEach(async () => {
    await pool.close();
  });

  // The route's caller is a key; the person given stands for it.
  const read = async (who: Caller) => {
    const response = await call(
      createApiApp({
        registerRoutes: (router) =>
          registerAgentBudgetAlertRoutes(router, {
            listAgentBudgetAlerts: () => service.listAgentBudgetAlerts(who),
          }),
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: Item[] }).items.map(
      ({ agent_id, agent_name, line }) => ({ agent_id, agent_name, line }),
    );
  };

  test("a workspace admin sees every line of the workspace's agents, both lines of one reserve as two", async () => {
    const items = await read(people.admin);
    expect(
      [...items].sort((x, y) =>
        `${x.agent_name}${x.line}`.localeCompare(`${y.agent_name}${y.line}`),
      ),
    ).toEqual([
      { agent_id: agentOf.mine, agent_name: "mine", line: 100 },
      { agent_id: agentOf.mine, agent_name: "mine", line: 80 },
      { agent_id: agentOf.other, agent_name: "other", line: 80 },
    ]);
  });

  test("an agent's admin sees that agent's lines and not another agent's", async () => {
    expect(
      (await read(people.agentAdmin)).map((item) => item.agent_id),
    ).toEqual([agentOf.mine, agentOf.mine]);
  });

  test("a member who administers no agent sees an empty list, not a refusal", async () => {
    expect(await read(people.member)).toEqual([]);
  });

  test("last month's lines and a deleted agent's lines are not shown", async () => {
    await alerts(ws.a, agentOf.other, [100], 1);
    await pool.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = (SELECT id FROM users LIMIT 1) WHERE id = $1",
      [agentOf.mine],
    );
    expect(await read(people.admin)).toEqual([
      { agent_id: agentOf.other, agent_name: "other", line: 80 },
    ]);
  });
});
