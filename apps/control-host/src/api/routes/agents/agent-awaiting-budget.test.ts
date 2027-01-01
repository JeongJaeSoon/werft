import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  listAgentsQuerySchema,
  scopesForRole,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentBudgetStore,
  createPostgresAgentStore,
  createPostgresDecisionLog,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  type AgentStore,
  type Caller,
  callerFor,
  createAgentBudgetService,
  createAgentService,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { TEST_RUNTIMES, testCatalog } from "../../../testing/catalog.ts";

const WORKSPACE = crypto.randomUUID();
const TEAM = crypto.randomUUID();
const card = agentCardRequestSchema.parse({
  role: "r",
  instructions: "i",
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
});

let client: PGlite;
let db: schema.Database;
let store: AgentStore;

beforeEach(async () => {
  client = await migratedPGlite({ agentBudgets: false });
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  store = createPostgresAgentStore(db);
  await db.insert(workspaces).values({ id: WORKSPACE, slug: "ws", name: "ws" });
  await db
    .insert(memberTeams)
    .values({ id: TEAM, workspaceId: WORKSPACE, name: "team" });
});

afterEach(async () => {
  await client.close();
});

let joined = Date.now();

/**
 * A member of the workspace and of its team, a second after the last one: two
 * who joined in the same millisecond are named in the order of their ids.
 */
async function person(name: string, role: "owner" | "member"): Promise<Caller> {
  const id = crypto.randomUUID();
  joined += 1_000;
  await db
    .insert(users)
    .values({ id, email: `${id}@example.invalid`, displayName: name });
  await db.insert(memberships).values({
    workspaceId: WORKSPACE,
    userId: id,
    role,
    createdAt: new Date(joined),
  });
  await db.insert(memberTeamMembers).values({
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    role: "manager",
    teamId: TEAM,
    userId: id,
  });
  return callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const authorization = () =>
  createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
  });

const agentsOver = (over: AgentStore = store) =>
  createAgentService({
    authorization: authorization(),
    store: over,
    catalog: testCatalog(),
    runtimes: TEST_RUNTIMES,
  });

const wanted = (slug: string, monthly_budget_usd?: number) => ({
  slug,
  name: slug,
  managing_team_id: TEAM,
  card,
  ...(monthly_budget_usd === undefined ? {} : { monthly_budget_usd }),
});

const slugs = async () =>
  (
    await client.query<{ slug: string }>("SELECT slug FROM agents ORDER BY 1")
  ).rows.map((row) => row.slug);

test("an agent made without a budget waits for one, naming two owners and how many more, until an owner sets it", async () => {
  const admin = await person("Ada", "owner");
  await person("Ben", "owner");
  await person("Cho", "owner");
  const member = await person("Dee", "member");
  const agents = agentsOver();
  const made = await agents.createAgent(member, wanted("waits"));
  const awaiting_budget = { owners: ["Ada", "Ben"], more_owners: 1 };
  expect(made.agent.awaiting_budget).toEqual(awaiting_budget);
  await agents.createAgent(admin, wanted("runs", 25));

  const listed = async (query: Record<string, string>) =>
    (
      await agents.listAgents(member, listAgentsQuerySchema.parse(query))
    ).items.map((agent) => [agent.slug, agent.awaiting_budget]);
  expect(await listed({})).toEqual([
    ["runs", null],
    ["waits", awaiting_budget],
  ]);
  expect(await listed({ awaiting_budget: "true" })).toEqual([
    ["waits", awaiting_budget],
  ]);
  expect((await agents.countAgents(member)).counts.awaiting_budget).toBe(1);

  await createAgentBudgetService({
    authorization: authorization(),
    store: createPostgresAgentBudgetStore(db),
  }).putAgentBudgetLimit(admin, made.agent.id, { cost_usd: 1 });
  expect(await listed({ awaiting_budget: "true" })).toEqual([]);
  expect((await agents.countAgents(member)).counts.awaiting_budget).toBe(0);
});

test("a budget given with a new agent is an owner's to give: from a member the request is refused and no agent is made", async () => {
  const admin = await person("Ada", "owner");
  const member = await person("Dee", "member");
  const agents = agentsOver();
  await expect(
    agents.createAgent(member, wanted("refused", 25)),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    agents.createAgent(member, wanted("refused", 0)),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await slugs()).toEqual([]);

  const made = await agents.createAgent(admin, wanted("budgeted", 25.5));
  expect(made.agent.awaiting_budget).toBeNull();
  expect(
    (
      await client.query(
        `SELECT l.cost_usd::float8 AS cost_usd,
           (r.result->>'monthly_budget_usd')::float8 AS on_receipt
         FROM budget_limits l, receipts r
         WHERE l.subject_id = $1 AND r.operation = 'create_agent'`,
        [made.agent.id],
      )
    ).rows,
  ).toEqual([{ cost_usd: 25.5, on_receipt: 25.5 }]);
});

test("an owner demoted between the decision and the write gives no budget", async () => {
  const admin = await person("Ada", "owner");
  await person("Ben", "owner");
  const demoting: AgentStore = {
    ...store,
    create: async (input) => {
      await client.query(
        "UPDATE memberships SET role = 'member' WHERE user_id = $1",
        [admin.actor?.userId],
      );
      return store.create(input);
    },
  };
  await expect(
    agentsOver(demoting).createAgent(admin, wanted("late", 25)),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await slugs()).toEqual([]);
});
