import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AgentCard,
  agentCardRequestSchema,
  type ListAgentsQuery,
  SESSION_SCOPE_VALUES,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type AgentService,
  type Caller,
  callerFor,
  cardContentSha256,
  createAgentService,
  createAuthorizationPolicy,
  deriveReleaseId,
  InvalidCursorError,
  releaseRunOf,
  resolveReleaseContent,
  type SessionCatalog,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresAgentAdminStore } from "../access-control/agent-admins.ts";
import { createPostgresCredentialBindingStore } from "../access-control/credential-bindings.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { createPostgresSessionReader } from "../index.ts";
import * as schema from "../schema.ts";
import {
  agentActivationEvents,
  agentAdmins,
  agentAdminTeams,
  agentGitHubSettings,
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  attempts,
  credentialBindings,
  memberships,
  memberTeamMembers,
  memberTeams,
  pendingRequests,
  receipts,
  sessionShares,
  sessions,
  slackApps,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "../schema.ts";
import { sessionPackagesSwitch } from "../sessions/package-holds.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import {
  clearSessionCleanup,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const PAGE = { limit: 50 };

// The runtime installs these four tools; a card is narrowed to them.
const CATALOG: SessionCatalog = {
  ...testSessionCatalog({
    repositories: {
      app: {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  }),
  tool_catalogs: testToolCatalogs(["Read", "Grep", "Edit", "Bash"]),
} as SessionCatalog;

// The run a release on the test connection gets, as the service resolves it.
const TEST_RUN = (() => {
  const found = releaseRunOf(CATALOG, TEST_RUNTIMES, TEST_CONNECTION_ID);
  if (!found.ok) throw new Error(found.message);
  return found.run;
})();

function cardWith(instructions: string, tools: string[] | null = ["Read"]) {
  return agentCardRequestSchema.parse({
    role: "재무 분석가",
    instructions,
    model: "claude-sonnet-5",
    capabilities: { tools, mcp: null, forbidden: [] },
  });
}

// What PostgreSQL said; Drizzle wraps it as the cause of its own error.
async function refusal(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    return String((error as { cause?: Error }).cause?.message ?? error);
  }
  return "accepted";
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof SessionServiceError) return error.code;
    throw error;
  }
  return "ok";
}

integration("agents, versions, releases and activation on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agents_it" });
    pool = new Pool({ connectionString: database.url, max: 16 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  function service(catalog: SessionCatalog = CATALOG): AgentService {
    return createAgentService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
      }),
      store: createPostgresAgentStore(db),
      catalog,
      credentials: createPostgresCredentialBindingStore(db),
      runtimes: TEST_RUNTIMES,
    });
  }

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  async function person(workspaceId: string, role: "admin" | "member") {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        // A member's own: a scope over the role makes a request malformed.
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    );
  }

  function serviceKey(workspaceId: string): Caller {
    return callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: null },
    );
  }

  // A live team with `keeper` in it: an agent's managing team keeps an
  // active member.
  async function liveTeam(workspaceId: string, keeper: Caller) {
    const teamId = randomUUID();
    await db.insert(memberTeams).values({
      id: teamId,
      workspaceId,
      name: `team-${teamId.slice(0, 8)}`,
    });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId,
      teamId,
      userId: keeper.actor?.userId ?? "",
    });
    return teamId;
  }

  async function newAgent(
    agents: AgentService,
    owner: Caller,
    card: ReturnType<typeof agentCardRequestSchema.parse> = cardWith("v1"),
  ) {
    return agents.createAgent(owner, {
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "재무 분석가",
      managing_team_id: await liveTeam(owner.ownerId, owner),
      card,
    });
  }

  // Rows straight into agents, so created_at can tie and differ by 1µs.
  async function seedAgents(workspaceId: string, createdAt: string[]) {
    const ids: string[] = createdAt.map(() => randomUUID());
    const teamId = await fixtureTeamSql(pool, workspaceId);
    await pool.query(
      withAdminTeam(`INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, created_at)
       SELECT id, $1, $4, 'seed-' || id, 'seed', at
       FROM unnest($2::uuid[], $3::timestamptz[]) AS seed(id, at)`),
      [workspaceId, ids, createdAt, teamId],
    );
    return ids;
  }

  async function walk(
    agentsService: AgentService,
    caller: Caller,
    limit: number,
  ) {
    const pages: { ids: string[]; next_cursor: string | null }[] = [];
    let cursor: string | undefined;
    do {
      const page = await agentsService.listAgents(caller, {
        limit,
        ...(cursor ? { cursor } : {}),
      });
      pages.push({
        ids: page.items.map((agent) => agent.id),
        next_cursor: page.next_cursor,
      });
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    return pages;
  }

  async function idsInOrder(workspaceId: string) {
    const rows = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, workspaceId))
      .orderBy(desc(agents.createdAt), desc(agents.id));
    return rows.map((row) => row.id);
  }

  test("pages walk created_at, id newest first through ties and microseconds, and only the last page has no next_cursor", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const tie = "2026-01-01 00:00:00.000001+00";
    const seeded = await seedAgents(workspaceId, [
      tie,
      tie,
      tie,
      "2026-01-01 00:00:00.000002+00",
      "2026-01-01 00:00:00+00",
      tie,
      "2026-01-02 00:00:00+00",
    ]);
    const pages = await walk(agentsService, owner, 3);
    expect(pages.map((page) => page.ids.length)).toEqual([3, 3, 1]);
    expect(pages.map((page) => page.next_cursor === null)).toEqual([
      false,
      false,
      true,
    ]);
    // Spelled out rather than read back with the query's own ORDER BY.
    const [
      t0 = "",
      t1 = "",
      t2 = "",
      micro2 = "",
      zero = "",
      t5 = "",
      day2 = "",
    ] = seeded;
    const newestFirst = [
      day2,
      micro2,
      ...[t0, t1, t2, t5].sort().reverse(),
      zero,
    ];
    expect(pages.flatMap((page) => page.ids)).toEqual(newestFirst);
    expect(await idsInOrder(workspaceId)).toEqual(newestFirst);

    // Exactly limit agents: one full page, nothing after it.
    const exact = await workspace();
    const exactOwner = await person(exact, "admin");
    await seedAgents(exact, [tie, tie, tie]);
    expect(await walk(agentsService, exactOwner, 3)).toEqual([
      { ids: await idsInOrder(exact), next_cursor: null },
    ]);
  });

  test("more than the old 500 cap are all listed, and no cursor reads the first 50", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    await seedAgents(
      workspaceId,
      Array.from({ length: 501 }, (_, i) =>
        new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      ),
    );
    const all = await idsInOrder(workspaceId);
    const first = await agentsService.listAgents(owner, PAGE);
    expect(first.items.map((agent) => agent.id)).toEqual(all.slice(0, 50));
    expect(first.next_cursor).not.toBeNull();
    const pages = await walk(agentsService, owner, 100);
    expect(pages.map((page) => page.ids.length)).toEqual([
      100, 100, 100, 100, 100, 1,
    ]);
    expect(pages.flatMap((page) => page.ids)).toEqual(all);
  });

  test("agents created during a walk never duplicate or hide the ones that were there", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const before = await seedAgents(
      workspaceId,
      Array.from({ length: 9 }, (_, i) => `2026-01-01 00:00:0${i}+00`),
    );
    const seen: string[] = [];
    const first = await agentsService.listAgents(owner, { limit: 4 });
    seen.push(...first.items.map((agent) => agent.id));
    let cursor = first.next_cursor;
    // Behind the cursor, between pages and after the end, while the walk runs.
    const inserts = Promise.all([
      seedAgents(workspaceId, ["2025-12-31 00:00:00+00"]),
      seedAgents(workspaceId, ["2026-01-01 00:00:03.5+00"]),
      seedAgents(workspaceId, ["2026-01-01 00:00:06.5+00"]),
      newAgent(agentsService, owner),
    ]);
    while (cursor) {
      const page = await agentsService.listAgents(owner, { limit: 4, cursor });
      seen.push(...page.items.map((agent) => agent.id));
      cursor = page.next_cursor;
    }
    await inserts;
    expect(new Set(seen).size).toBe(seen.length);
    for (const id of before) {
      expect(seen.filter((one) => one === id)).toHaveLength(1);
    }
  });

  test("a cursor only positions: another workspace's cursor shows nothing of that workspace, and a forged one is refused", async () => {
    const mine = await workspace();
    const theirs = await workspace();
    const me = await person(mine, "admin");
    const them = await person(theirs, "admin");
    const member = await person(theirs, "member");
    const agentsService = service();
    await seedAgents(mine, ["2026-01-01 00:00:00+00"]);
    const theirIds = await seedAgents(theirs, [
      "2026-01-01 00:00:00+00",
      "2026-01-01 00:00:01+00",
      "2026-01-01 00:00:02+00",
    ]);
    const theirCursor = (await agentsService.listAgents(them, { limit: 1 }))
      .next_cursor;
    expect(theirCursor).not.toBeNull();
    const page = await agentsService.listAgents(me, {
      limit: 50,
      cursor: theirCursor ?? "",
    });
    expect(page.items.some((agent) => theirIds.includes(agent.id))).toBe(false);
    expect(page.items.every((agent) => agent.workspace_id === mine)).toBe(true);

    // A member reads their own workspace's agents with it, and no other's.
    const members = await agentsService.listAgents(member, {
      limit: 50,
      cursor: theirCursor ?? "",
    });
    expect(members.items.every((agent) => agent.workspace_id === theirs)).toBe(
      true,
    );

    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const forged of [
      "not-a-cursor",
      encode({ created_at: "2026-01-01", id: randomUUID() }),
      encode({ created_at: "2026-13-01 00:00:00+00", id: randomUUID() }),
      encode({ created_at: "2026-01-01 00:00:00+00", id: "x" }),
    ]) {
      const refused = await agentsService
        .listAgents(them, { limit: 1, cursor: forged })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused, forged).toBeInstanceOf(InvalidCursorError);
    }
  });

  test("q keeps names or slugs containing it, ids keeps those named, and both page by the same cursor", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const ids = await seedAgents(
      workspaceId,
      Array.from({ length: 5 }, (_, i) => `2026-01-0${i + 1} 00:00:00+00`),
    );
    const [first = "", second = "", third = "", fourth = "", fifth = ""] = ids;
    await db
      .update(agents)
      .set({ name: "Release Notes" })
      .where(eq(agents.id, first));
    await db
      .update(agents)
      .set({ name: "100% notes_bot" })
      .where(eq(agents.id, second));
    const [other = ""] = await seedAgents(await workspace(), [
      "2026-01-01 00:00:00+00",
    ]);
    const listed = async (query: ListAgentsQuery): Promise<string[]> =>
      (await agentsService.listAgents(owner, query)).items.map(
        (agent) => agent.id,
      );

    expect(await listed({ limit: 50, q: "NOTES" })).toEqual([second, first]);
    // Slugs are seed-<id>, so part of an id finds that agent alone.
    expect(await listed({ limit: 50, q: third.slice(0, 13) })).toEqual([third]);
    // Wildcards match themselves.
    expect(await listed({ limit: 50, q: "100%" })).toEqual([second]);
    expect(await listed({ limit: 50, q: "_bot" })).toEqual([second]);
    expect(await listed({ limit: 50, q: "%" })).toEqual([second]);

    expect(
      await listed({ limit: 50, ids: [fifth, first.toUpperCase(), other] }),
    ).toEqual([fifth, first]);
    const named = [first, fourth, fifth];
    const page = await agentsService.listAgents(owner, {
      limit: 1,
      ids: named,
    });
    expect(page.items.map((agent) => agent.id)).toEqual([fifth]);
    expect(
      await listed({ limit: 50, ids: named, cursor: page.next_cursor ?? "" }),
    ).toEqual([fourth, first]);
  });

  test("counts are the list read to its end and the agents the caller administers now, as /v1/administered-agents lists them", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const userId = owner.actor?.userId ?? "";
    const agentsService = service();
    const seeded = await seedAgents(
      workspaceId,
      Array.from({ length: 6 }, () => "2026-01-01 00:00:00+00"),
    );
    const [direct, viaTeam, archivedTeam, removedFromTeam] = seeded;
    await seedAgents(await workspace(), ["2026-01-01 00:00:00+00"]);
    await db.insert(agentAdmins).values({
      workspaceId,
      agentId: direct ?? "",
      userId,
    });
    async function team(
      agentIds: (string | undefined)[],
      state: { archived?: boolean; removed?: boolean } = {},
    ) {
      const teamId = randomUUID();
      await db.insert(memberTeams).values({
        id: teamId,
        workspaceId,
        name: `team-${teamId.slice(0, 8)}`,
        archivedAt: state.archived ? new Date() : null,
      });
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        teamId,
        userId,
        removedAt: state.removed ? new Date() : null,
      });
      for (const agentId of agentIds) {
        await db
          .insert(agentAdminTeams)
          .values({ workspaceId, agentId: agentId ?? "", teamId });
      }
    }
    await team([viaTeam, direct]);
    await team([archivedTeam], { archived: true });
    await team([removedFromTeam], { removed: true });

    // Seeded agents have no release: drafts, until one is archived. The
    // fixture team has no lead, so only the two the admin administers have
    // someone; the admin's role counts for none of the others.
    expect(await agentsService.countAgents(owner)).toEqual({
      counts: {
        all: 6,
        administered: 2,
        active: 0,
        draft: 6,
        inactive: 0,
        ownerless: 4,
        slack_installed: 0,
      },
    });
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, removedFromTeam ?? ""));
    expect(await agentsService.countAgents(owner)).toEqual({
      counts: {
        all: 6,
        administered: 2,
        active: 0,
        draft: 5,
        inactive: 1,
        ownerless: 3,
        slack_installed: 0,
      },
    });
    expect(
      (
        await agentsService.listAgents(owner, { limit: 50, ownerless: "true" })
      ).items
        .map((agent) => agent.id)
        .sort(),
    ).toEqual(
      seeded
        .filter((id) => ![direct, viaTeam, removedFromTeam].includes(id))
        .sort(),
    );
    const listed = await createPostgresAgentAdminStore(db).listAdministered(
      workspaceId,
      userId,
      200,
    );
    // Created at the same moment: newest first falls back to id, descending.
    expect(listed.map((agent) => agent.id)).toEqual(
      [direct ?? "", viaTeam ?? ""].sort().reverse(),
    );

    // A disabled member administers nothing, as the admin list says. A second
    // admin keeps the workspace a live one.
    await person(workspaceId, "admin");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, userId));
    // A disabled member reads no agent either.
    expect(
      await createPostgresAgentStore(db).count(workspaceId, { userId }),
    ).toEqual({
      all: 0,
      administered: 0,
      active: 0,
      draft: 0,
      inactive: 0,
      ownerless: 0,
      slack_installed: 0,
    });

    // A member outside every agent finds none of them, in the list or counts.
    const member = await person(workspaceId, "member");
    expect(await agentsService.countAgents(member)).toEqual({
      counts: {
        all: 0,
        administered: 0,
        active: 0,
        draft: 0,
        inactive: 0,
        ownerless: 0,
        slack_installed: 0,
      },
    });
    expect(
      await codeOf(agentsService.countAgents(serviceKey(workspaceId))),
    ).toBe("FORBIDDEN");
  });

  test("activation is the counts bucket each listed agent is in, while a draft's status stays active", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    async function releasedAgent() {
      const created = await newAgent(agentsService, owner);
      const v1 = created.versions[0];
      if (!v1) throw new Error("no version 1");
      const { release } = await agentsService.createRelease(
        owner,
        created.agent.id,
        { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
      );
      await agentsService.activateAgent(owner, created.agent.id, {
        release_id: release.id,
        expected_revision: -1,
      });
      return created.agent.id;
    }
    const draft = (await newAgent(agentsService, owner)).agent.id;
    const live = await releasedAgent();
    // A status written over a released agent, with no deleted_at, so both
    // stay listed.
    const paused = await releasedAgent();
    const archived = await releasedAgent();
    await db
      .update(agents)
      .set({ status: "paused" })
      .where(eq(agents.id, paused));
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, archived));

    const { counts } = await agentsService.countAgents(owner);
    expect([counts.active, counts.draft, counts.inactive]).toEqual([1, 1, 2]);
    for (const include of [undefined, "summary"] as const) {
      const page = await agentsService.listAgents(owner, {
        ...PAGE,
        ...(include === undefined ? {} : { include }),
      });
      expect(
        page.items.map((agent) => [agent.id, agent.status, agent.activation]),
      ).toEqual([
        [archived, "archived", "inactive"],
        [paused, "paused", "inactive"],
        [live, "active", "active"],
        [draft, "active", "draft"],
      ]);
      // The three buckets add up to the rows listed, as to counts.all.
      expect(counts.active + counts.draft + counts.inactive).toBe(
        page.items.length,
      );
      expect(counts.all).toBe(page.items.length);
    }
  });

  test("a page's summaries say what reading each agent, its admins and bindings one by one says", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const userId = owner.actor?.userId ?? "";
    const agentsService = service();

    // A draft with a newer draft, asking for two names, one bound live.
    const longest = `${"a".repeat(299)}😀b`;
    const draft = await newAgent(agentsService, owner, {
      ...cardWith("v1"),
      capabilities: {
        ...cardWith("v1").capabilities,
        credential_refs: ["github", "slack"],
      },
    });
    await agentsService.updateAgent(owner, draft.agent.id, {
      card: {
        ...cardWith(longest),
        capabilities: {
          ...cardWith(longest).capabilities,
          credential_refs: ["github", "slack"],
        },
      },
    });
    await db.insert(credentialBindings).values([
      {
        id: randomUUID(),
        workspaceId,
        credentialRef: "github",
        target: "agent",
        targetId: draft.agent.id,
        boundBy: userId,
      },
      {
        id: randomUUID(),
        workspaceId,
        credentialRef: "slack",
        target: "agent",
        targetId: draft.agent.id,
        boundBy: userId,
        revokedAt: new Date(),
      },
    ]);
    // Its creator administers it already; a team is added.
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId, name: "재무팀" });
    await db
      .insert(agentAdminTeams)
      .values({ workspaceId, agentId: draft.agent.id, teamId });

    // Released at v1, then edited: people still talk to v1.
    const released = await newAgent(agentsService, owner);
    const v1 = released.versions[0];
    if (!v1) throw new Error("no version 1");
    const release = await agentsService.createRelease(
      owner,
      released.agent.id,
      { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
    );
    await agentsService.activateAgent(owner, released.agent.id, {
      release_id: release.release.id,
      expected_revision: -1,
    });
    await agentsService.updateAgent(owner, released.agent.id, {
      card: cardWith("v2"),
    });
    await newAgent(agentsService, await person(await workspace(), "admin"));

    const page = await agentsService.listAgents(owner, {
      ...PAGE,
      include: "summary",
    });
    expect(page.items.map((agent) => agent.id)).toEqual([
      released.agent.id,
      draft.agent.id,
    ]);
    // Listed newest first; the summaries below are in creation order.
    expect(page.items.map((agent) => agent.summary).reverse()).toEqual([
      {
        version: {
          version_no: 2,
          role: "재무 분석가",
          instructions: "a".repeat(299),
          mcp_servers: [],
          credential_refs: ["github", "slack"],
        },
        connection_id: null,
        release_label: null,
        release_model: null,
        bound_credential_refs: ["github"],
        admins: ["admin", "재무팀"],
        needs_input_count: 0,
        running_count: 0,
        parked_wait_count: 0,
        slack_action: null,
        pending_channel_count: 0,
        engine: null,
        channels: [],
        connection_counts: { slack_channels: 0, github_repositories: 0 },
        routine_count: 0,
      },
      {
        version: {
          version_no: 1,
          role: "재무 분석가",
          instructions: "v1",
          mcp_servers: [],
          credential_refs: [],
        },
        connection_id: TEST_CONNECTION_ID,
        release_label: release.release.label,
        release_model: release.release.runtime_config_snapshot.model as string,
        bound_credential_refs: [],
        admins: ["admin"],
        needs_input_count: 0,
        running_count: 0,
        parked_wait_count: 0,
        slack_action: null,
        pending_channel_count: 0,
        engine: "claude_agent_sdk",
        channels: [],
        connection_counts: { slack_channels: 0, github_repositories: 0 },
        routine_count: 0,
      },
    ]);
    // By the active release's connection: the draft has none, so only v1's
    // agent.
    const onConnection = async (connection_id: string) =>
      (
        await agentsService.listAgents(owner, { ...PAGE, connection_id })
      ).items.map((agent) => agent.id);
    expect(await onConnection(TEST_CONNECTION_ID)).toEqual([released.agent.id]);
    expect(await onConnection("analysis")).toEqual([]);
    // Without asking, the page is the agents as before.
    const plain = await agentsService.listAgents(owner, PAGE);
    expect(plain.items.map((agent) => Object.hasOwn(agent, "summary"))).toEqual(
      [false, false],
    );
    // Another workspace's agent is never summarised, even by id.
    const store = createPostgresAgentStore(db);
    const other = await workspace();
    const anyone = { userId: null, apiKeyId: null };
    expect(
      (await store.summaries(other, [draft.agent.id.toUpperCase()], anyone))
        .size,
    ).toBe(0);
    expect((await store.summaries(workspaceId, [], anyone)).size).toBe(0);
  });

  test("a summary carries the start of agents_md over a legacy instructions", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, {
      ...cardWith("옛 지시"),
      agents_md: "가".repeat(301),
    });
    const page = await agentsService.listAgents(owner, {
      ...PAGE,
      include: "summary",
    });
    const summary = page.items.find(
      (agent) => agent.id === created.agent.id,
    )?.summary;
    expect(summary?.version.instructions).toBe("가".repeat(300));
  });

  test("a summary names the Slack step its agent's tab asks for first, and none when nothing is left", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const newId = async () => (await newAgent(agentsService, owner)).agent.id;

    async function app(
      agentId: string,
      values: Partial<typeof slackApps.$inferInsert> = {},
    ) {
      const id = randomUUID();
      await db.insert(slackApps).values({
        id,
        workspaceId,
        kind: "agent",
        agentId,
        state: "created",
        appId: `A${id.slice(0, 8).toUpperCase()}`,
        clientId: `1.${id.slice(0, 8)}`,
        redirectUrl: "https://example.invalid/slack/callback",
        botTokenRef: `slack_app:${id}/slack_bot_token`,
        eventsState: "verified",
        eventsUrl: "https://example.invalid/slack/events",
        ...values,
      });
      return `A${id.slice(0, 8).toUpperCase()}`;
    }
    async function identity(
      agentId: string,
      status: "active" | "revoked" = "active",
      appId?: string,
    ) {
      const installationId = randomUUID();
      await db.insert(slackInstallations).values({
        id: installationId,
        workspaceId,
        appId: appId ?? `A${installationId.slice(0, 8).toUpperCase()}`,
        teamId: "T1",
      });
      await db.insert(agentIdentities).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        provider: "slack_bot",
        installationId,
        externalPrincipalId: "U1",
        credentialRef: `slack_app:${installationId}/slack_bot_token`,
        status,
        ...(status === "revoked" ? { revokedAt: new Date() } : {}),
      });
      return installationId;
    }
    async function home(
      agentId: string,
      installationId: string,
      revokedAt: Date | null = null,
    ) {
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: `C${randomUUID().slice(0, 8)}`,
        surfaceKind: "public_channel",
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "summary",
        home: true,
        ...(revokedAt ? { status: "revoked" as const, revokedAt } : {}),
      });
    }
    async function installed(agentId: string) {
      const installationId = await identity(agentId);
      await home(agentId, installationId);
      return installationId;
    }
    async function privateChannel(
      agentId: string,
      installationId: string,
      revokedAt: Date | null = null,
    ) {
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: `C${randomUUID().slice(0, 8)}`,
        surfaceKind: "private_channel",
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "summary",
        ...(revokedAt
          ? { status: "revoked" as const, revokedAt }
          : { status: "pending_approval" as const }),
      });
    }

    const none = await newId();
    const fine = await newId();
    await app(fine);
    await installed(fine);
    // Slack refused the Request URL, even with everything else in place.
    const failed = await newId();
    await app(failed, { eventsState: "failed" });
    await installed(failed);
    // Sent but not yet checked; before any was sent there is nothing to check.
    const unverified = await newId();
    await app(unverified, { eventsState: "pending" });
    await installed(unverified);
    const notSent = await newId();
    await app(notSent, { eventsState: "pending", eventsUrl: null });
    await installed(notSent);
    // Created, never installed: no bot token and no identity.
    const uninstalled = await newId();
    await app(uninstalled, { botTokenRef: null, eventsUrl: null });
    // A bot token whose identity was revoked (disconnected or uninstalled);
    // the events state it had while installed no longer shows in the tab.
    const reinstall = await newId();
    await app(reinstall, { eventsState: "failed" });
    await identity(reinstall, "revoked");
    // The tab asks for a home before the failed events row in Advanced.
    const failedHomeless = await newId();
    await app(failedHomeless, { eventsState: "failed" });
    await identity(failedHomeless);
    // An unverified URL locks the channels, home step included.
    const unverifiedHomeless = await newId();
    await app(unverifiedHomeless, { eventsState: "pending" });
    await identity(unverifiedHomeless);
    // Installed, and its only home binding was revoked.
    const homeless = await newId();
    await app(homeless);
    await home(homeless, await identity(homeless), new Date());
    // A deleted app is not the agent's app any more.
    const deleted = await newId();
    await app(deleted, { state: "deleted", eventsState: "failed" });
    // A hand-made app linked to the agent: an identity and no created app.
    const handMade = await newId();
    await identity(handMade);
    // Deleted while installed, before Slack sent app_uninstalled.
    const deletedInstalled = await newId();
    await identity(
      deletedInstalled,
      "active",
      await app(deletedInstalled, { state: "deleted", botTokenRef: null }),
    );
    // A private channel waiting for approval is no step: the summary counts
    // it apart, for those who may approve it.
    const waiting = await newId();
    await app(waiting);
    await privateChannel(waiting, await installed(waiting));
    // The home step shows, whatever channel waits.
    const waitingHomeless = await newId();
    await app(waitingHomeless);
    await privateChannel(waitingHomeless, await identity(waitingHomeless));
    // A request revoked before approval asks nothing.
    const waitingRevoked = await newId();
    await app(waitingRevoked);
    await privateChannel(
      waitingRevoked,
      await installed(waitingRevoked),
      new Date(),
    );

    const page = await agentsService.listAgents(owner, {
      ...PAGE,
      include: "summary",
    });
    const actions = new Map(
      page.items.map((agent) => [agent.id, agent.summary?.slack_action]),
    );
    expect(
      [
        none,
        fine,
        failed,
        unverified,
        notSent,
        uninstalled,
        reinstall,
        failedHomeless,
        unverifiedHomeless,
        homeless,
        deleted,
        waiting,
        waitingHomeless,
        waitingRevoked,
      ].map((id) => actions.get(id)),
    ).toEqual([
      null,
      null,
      "events_failed",
      "events_unverified",
      null,
      "install",
      "reinstall",
      "home_unset",
      "events_unverified",
      "home_unset",
      null,
      null,
      "home_unset",
      null,
    ]);
    // Slack is a channel once the app is installed, whatever steps remain.
    const channels = new Map(
      page.items.map((agent) => [agent.id, agent.summary?.channels]),
    );
    expect(
      [
        none,
        fine,
        failedHomeless,
        uninstalled,
        reinstall,
        deleted,
        handMade,
        deletedInstalled,
      ].map((id) => channels.get(id)),
    ).toEqual([[], ["slack"], ["slack"], [], [], [], ["slack"], []]);
  });

  test("a summary lists GitHub while the agent's switch is on and its settings name a repository", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const newId = async () => (await newAgent(agentsService, owner)).agent.id;
    async function settings(agentId: string, repositories: string[]) {
      await db.insert(agentGitHubSettings).values({
        agentId,
        workspaceId,
        repositories,
        pushApproval: true,
        features: {
          workflows: false,
          actions: false,
          checks: false,
          issues: false,
          review: false,
        },
        actionsAllow: [],
      });
    }
    const none = await newId();
    const withRepo = await newId();
    await settings(withRepo, ["app"]);
    const emptyRow = await newId();
    await settings(emptyRow, []);
    const switchedOff = await newId();
    await settings(switchedOff, ["app"]);
    await db
      .update(agents)
      .set({ githubEnabled: false })
      .where(eq(agents.id, switchedOff));

    const page = await agentsService.listAgents(owner, {
      ...PAGE,
      include: "summary",
    });
    const channels = new Map(
      page.items.map((agent) => [agent.id, agent.summary?.channels]),
    );
    expect(
      [none, withRepo, emptyRow, switchedOff].map((id) => channels.get(id)),
    ).toEqual([[], ["github"], [], []]);
  });

  test("a card counts the agent's waiting and working sessions the caller can list, in a fixed number of statements", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const member = await person(workspaceId, "member");
    const ownerId = owner.actor?.userId ?? "";
    const memberId = member.actor?.userId ?? "";
    const agentsService = service();

    async function activeAgent() {
      const created = await newAgent(agentsService, owner);
      const v1 = created.versions[0];
      if (!v1) throw new Error("no version 1");
      const { release } = await agentsService.createRelease(
        owner,
        created.agent.id,
        { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
      );
      await agentsService.activateAgent(owner, created.agent.id, {
        release_id: release.id,
        expected_revision: -1,
      });
      return { agentId: created.agent.id, releaseId: release.id };
    }

    // A session of the release in a stored status; `asking` adds a request a
    // person can still answer, which GET /v1/sessions shows as needs_input.
    async function session(
      releaseId: string,
      options: {
        status: "running" | "idle" | "queued";
        creator: string;
        asking?: boolean;
        share?: "private";
      },
    ) {
      const sessionId = randomUUID();
      await db.insert(sessions).values({
        id: sessionId,
        ownerId: workspaceId,
        workspaceId,
        repoUrl: "https://example.invalid/app.git",
        branch: "main",
        ...sessionPinColumns(),
        agentReleaseId: releaseId,
        status: options.status,
        createdByUserId: options.creator,
      });
      if (options.share)
        await db.insert(sessionShares).values({
          sessionId,
          ownerId: workspaceId,
          workspaceId,
          scope: options.share,
        });
      if (!options.asking) return sessionId;
      const attemptId = `att-${randomUUID()}`;
      await db.insert(attempts).values({
        id: attemptId,
        sessionId,
        executionId: `exec-${randomUUID()}`,
        leaseEpoch: 0,
        executionGeneration: 0,
        authRevision: 0,
        state: "running",
        leaseExpiresAt: new Date(Date.now() + 3_600_000),
      });
      const [turn] = await db
        .insert(turns)
        .values({
          sessionId,
          sequence: 1,
          message: "go",
          status: "running",
          attemptId,
          startedAt: new Date(),
        })
        .returning({ id: turns.id });
      if (!turn) throw new Error("no turn");
      await db.insert(pendingRequests).values({
        requestId: `req_${randomUUID()}`,
        sessionId,
        turnId: turn.id,
        attemptId,
        kind: "permission",
        payload: { kind: "permission", tool: "Bash", input: null },
        inputHash: "a".repeat(64),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      return sessionId;
    }

    const busy = await activeAgent();
    const idle = await activeAgent();
    await session(busy.releaseId, {
      status: "running",
      creator: ownerId,
      asking: true,
    });
    const hidden = await session(busy.releaseId, {
      status: "running",
      creator: ownerId,
    });
    await session(busy.releaseId, { status: "running", creator: memberId });
    // The owner's private ones: the member cannot list them.
    await session(busy.releaseId, {
      status: "running",
      creator: ownerId,
      share: "private",
    });
    await session(busy.releaseId, {
      status: "running",
      creator: ownerId,
      asking: true,
      share: "private",
    });
    // Neither waiting nor working.
    await session(busy.releaseId, { status: "idle", creator: ownerId });
    await session(busy.releaseId, { status: "queued", creator: ownerId });

    const counts = (page: Awaited<ReturnType<AgentService["listAgents"]>>) =>
      page.items.map((agent) => [
        agent.id,
        agent.summary?.needs_input_count,
        agent.summary?.running_count,
      ]);
    expect(
      counts(
        await agentsService.listAgents(owner, { ...PAGE, include: "summary" }),
      ),
    ).toEqual([
      [idle.agentId, 0, 0],
      [busy.agentId, 2, 3],
    ]);
    // One the cleanup of unused sessions hid is not counted until restored.
    await seedSessionCleanup(db, {
      sessionId: hidden,
      workspaceId,
      state: "deleted",
    });
    expect(
      counts(
        await agentsService.listAgents(owner, { ...PAGE, include: "summary" }),
      ),
    ).toEqual([
      [idle.agentId, 0, 0],
      [busy.agentId, 2, 2],
    ]);
    await clearSessionCleanup(db, hidden);

    // A member outside the agents lists neither; as one of its admins, the
    // agent and its card.
    expect(
      counts(
        await agentsService.listAgents(member, { ...PAGE, include: "summary" }),
      ),
    ).toEqual([]);
    await db
      .insert(agentAdmins)
      .values({ workspaceId, agentId: busy.agentId, userId: memberId });
    expect(
      counts(
        await agentsService.listAgents(member, { ...PAGE, include: "summary" }),
      ),
    ).toEqual([[busy.agentId, 1, 2]]);

    // What GET /v1/sessions?agent_id=&status= lists to each of them.
    const reader = createPostgresSessionReader(db);
    for (const [caller, viewer] of [
      [owner, { userId: ownerId, apiKeyId: null }],
      [member, { userId: memberId, apiKeyId: null }],
    ] as const) {
      const listed = async (status: "needs_input" | "running") =>
        (
          await reader.listSessions(
            workspaceId,
            { limit: 100, status, agent_id: busy.agentId },
            viewer,
          )
        ).items.length;
      const summary = (
        await createPostgresAgentStore(db).summaries(
          workspaceId,
          [busy.agentId],
          viewer,
        )
      ).get(busy.agentId);
      expect([summary?.needs_input_count, summary?.running_count]).toEqual([
        await listed("needs_input"),
        await listed("running"),
      ]);
      expect(caller.ownerId).toBe(workspaceId);
    }
    expect(
      (
        await createPostgresAgentStore(db).summaries(
          workspaceId,
          [busy.agentId],
          { userId: memberId, apiKeyId: null },
        )
      ).get(busy.agentId),
    ).toMatchObject({ needs_input_count: 1, running_count: 2 });

    // The same statements for one agent and for a page of many.
    const statements: string[] = [];
    const counting = drizzle(pool, {
      schema,
      logger: { logQuery: (query) => statements.push(query) },
    });
    const many = [busy.agentId, idle.agentId];
    for (let n = 0; n < 4; n += 1) many.push((await activeAgent()).agentId);
    const store = createPostgresAgentStore(counting);
    const viewer = { userId: ownerId, apiKeyId: null };
    await store.summaries(workspaceId, [busy.agentId], viewer);
    const one = statements.length;
    statements.length = 0;
    await store.summaries(workspaceId, many, viewer);
    expect(statements.length).toBe(one);
  });

  test("packages_enabled: a new agent starts off; a switch is the row's, one update_agent receipt names it, and no version is made", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await agentsService.createAgent(owner, {
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "패키지 쓰는 에이전트",
      managing_team_id: await liveTeam(workspaceId, owner),
      card: cardWith("v1"),
    });
    expect(created.agent.packages_enabled).toBe(false);
    const id = created.agent.id;

    const on = await agentsService.updateAgent(owner, id, {
      packages_enabled: true,
    });
    expect(on.agent.packages_enabled).toBe(true);
    expect(on.versions).toEqual(created.versions);
    const same = await agentsService.updateAgent(owner, id, {
      packages_enabled: true,
    });
    expect(same.agent.updated_at).toBe(on.agent.updated_at);
    const off = await agentsService.updateAgent(owner, id, {
      packages_enabled: false,
    });
    expect(off.agent.packages_enabled).toBe(false);
    const updates = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, workspaceId),
          eq(receipts.operation, "update_agent"),
        ),
      )
      .orderBy(receipts.createdAt);
    expect(updates.map((row) => row.result)).toEqual([
      { packages_enabled: true, packages_enabled_before: false },
      { packages_enabled: false, packages_enabled_before: true },
    ]);
  });

  test("security_level: a new agent is standard; a change is the row's, one update_agent receipt names it before and after, and the release stays", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = createAgentService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
      }),
      store: createPostgresAgentStore(db),
      catalog: CATALOG,
      credentials: createPostgresCredentialBindingStore(db),
      installedIsolation: () => ({ standard: true, highest: true }),
      runtimes: TEST_RUNTIMES,
    });
    const created = await newAgent(agentsService, owner);
    expect(created.agent.security_level).toBe("standard");
    const v1 = created.versions[0];
    if (!v1) throw new Error("no version 1");
    const { release } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
    );
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: release.id,
      expected_revision: -1,
    });
    const active = await agentsService.getAgent(owner, created.agent.id);
    const neighbour = await newAgent(agentsService, owner);
    const elsewhere = await workspace();
    const stranger = await newAgent(
      service(),
      await person(elsewhere, "admin"),
    );
    const levelsOf = async () =>
      (
        await db
          .select({ id: agents.id, level: agents.securityLevel })
          .from(agents)
          .where(
            sql`${agents.id} IN (${neighbour.agent.id}, ${stranger.agent.id})`,
          )
      ).map((row) => row.level);

    const raised = await agentsService.updateAgent(owner, created.agent.id, {
      security_level: "highest",
    });
    // Only this agent's row: the workspace's other agent and another
    // workspace's keep their own.
    expect(await levelsOf()).toEqual(["standard", "standard"]);
    expect(raised.agent).toMatchObject({
      security_level: "highest",
      active_release_id: active.agent.active_release_id,
      activation_revision: active.agent.activation_revision,
    });
    expect(raised.versions).toEqual(active.versions);
    const same = await agentsService.updateAgent(owner, created.agent.id, {
      security_level: "highest",
    });
    expect(same.agent.updated_at).toBe(raised.agent.updated_at);
    await agentsService.updateAgent(owner, created.agent.id, {
      security_level: "reduced",
    });
    expect(await levelsOf()).toEqual(["standard", "standard"]);
    const updates = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, workspaceId),
          eq(receipts.operation, "update_agent"),
        ),
      )
      .orderBy(receipts.createdAt);
    expect(updates.map((row) => row.result)).toEqual([
      { security_level: "highest", security_level_before: "standard" },
      { security_level: "reduced", security_level_before: "highest" },
    ]);
    expect(
      (
        await db
          .select({ id: agentReleases.id })
          .from(agentReleases)
          .where(eq(agentReleases.agentId, created.agent.id))
      ).map((row) => row.id),
    ).toEqual([release.id]);
  });

  test("security_level: a save queued behind one that lowers the agent is judged by the lowered row, so it does not raise it back to a level not prepared", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const created = await newAgent(service(), owner);
    await db
      .update(agents)
      .set({ securityLevel: "highest" })
      .where(eq(agents.id, created.agent.id));
    // highest has left the installation; the agent still has it, so sending
    // it again passes the check made before the lock.
    const late = createAgentService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
      }),
      store: createPostgresAgentStore(db),
      catalog: CATALOG,
      credentials: createPostgresCredentialBindingStore(db),
      installedIsolation: () => ({ standard: true, highest: false }),
      runtimes: TEST_RUNTIMES,
    });
    const other = await pool.connect();
    let saving: Promise<string> | undefined;
    try {
      await other.query("BEGIN");
      await other.query("SELECT 1 FROM agents WHERE id = $1 FOR UPDATE", [
        created.agent.id,
      ]);
      saving = late
        .updateAgent(owner, created.agent.id, { security_level: "highest" })
        .then(
          () => "saved",
          (error) =>
            error instanceof SessionServiceError
              ? String(
                  (error.details as { reason_code?: string } | undefined)
                    ?.reason_code,
                )
              : Promise.reject(error),
        );
      // Lower it only once the save waits on the lock: before, the save would
      // read reduced and be refused without the fix too. About 2 s, well
      // inside the test's 5 s, so a save that takes no lock fails here.
      for (let tries = 0; ; tries++) {
        const { rows } = await pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (rows[0].n > 0) break;
        if (tries > 40) throw new Error("the save never waited");
        await Bun.sleep(50);
      }
      await other.query(
        "UPDATE agents SET security_level = 'reduced' WHERE id = $1",
        [created.agent.id],
      );
      await other.query("COMMIT");
    } finally {
      other.release();
    }
    expect(await saving).toBe("isolation_level_unavailable");
    const [row] = await db
      .select({ level: agents.securityLevel })
      .from(agents)
      .where(eq(agents.id, created.agent.id));
    expect(row?.level).toBe("reduced");
  });

  test("security_level: the database refuses a level outside the three", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const created = await newAgent(service(), owner);
    expect(
      await refusal(
        db
          .update(agents)
          .set({ securityLevel: "maximum" })
          .where(eq(agents.id, created.agent.id)),
      ),
    ).toContain("agents_security_level_check");
  });

  test("packages_enabled: a running session of an agent deleted or paused with the switch on is off from its next request; an active one keeps it", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    async function switchedOnWithSession() {
      const created = await newAgent(agentsService, owner);
      const v1 = created.versions[0];
      if (!v1) throw new Error("no version 1");
      const { release } = await agentsService.createRelease(
        owner,
        created.agent.id,
        { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
      );
      await agentsService.activateAgent(owner, created.agent.id, {
        release_id: release.id,
        expected_revision: -1,
      });
      await agentsService.updateAgent(owner, created.agent.id, {
        packages_enabled: true,
      });
      const sessionId = randomUUID();
      await db.insert(sessions).values({
        id: sessionId,
        ownerId: workspaceId,
        workspaceId,
        repoUrl: "https://example.invalid/app.git",
        branch: "main",
        ...sessionPinColumns(),
        agentReleaseId: release.id,
        status: "running",
        createdByUserId: owner.actor?.userId ?? "",
      });
      expect((await sessionPackagesSwitch(db, sessionId)).enabled).toBe(true);
      return { agentId: created.agent.id, sessionId };
    }
    const kept = await switchedOnWithSession();
    const deleted = await switchedOnWithSession();
    const paused = await switchedOnWithSession();
    await agentsService.deleteAgent(owner, deleted.agentId);
    await db
      .update(agents)
      .set({ status: "paused" })
      .where(eq(agents.id, paused.agentId));

    expect({
      kept: await sessionPackagesSwitch(db, kept.sessionId),
      deleted: await sessionPackagesSwitch(db, deleted.sessionId),
      paused: await sessionPackagesSwitch(db, paused.sessionId),
    }).toEqual({
      kept: { enabled: true, agentId: kept.agentId, agentStatus: "active" },
      deleted: {
        enabled: false,
        agentId: deleted.agentId,
        agentStatus: "archived",
      },
      paused: {
        enabled: false,
        agentId: paused.agentId,
        agentStatus: "paused",
      },
    });
    // Nobody turned it off: the deleted agent's own switch still reads on.
    const [row] = await db
      .select({ enabled: agents.packagesEnabled, status: agents.status })
      .from(agents)
      .where(eq(agents.id, deleted.agentId));
    expect(row).toEqual({ enabled: true, status: "archived" });
  });

  test("a description is the row's: set, changed and cleared without a version, and a card without a role still summarises", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const operations = async () =>
      (
        await db
          .select({ operation: receipts.operation })
          .from(receipts)
          .where(eq(receipts.ownerId, workspaceId))
          .orderBy(receipts.createdAt)
      ).map((row) => row.operation);

    const created = await agentsService.createAgent(owner, {
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "재무 분석가",
      description: "분기 보고서를 읽는다",
      managing_team_id: await liveTeam(workspaceId, owner),
      card: cardWith("v1"),
    });
    expect(created.agent.description).toBe("분기 보고서를 읽는다");
    const id = created.agent.id;
    const before = await operations();

    const described = await agentsService.updateAgent(owner, id, {
      description: "이상치를 요약한다",
    });
    expect(described.agent.description).toBe("이상치를 요약한다");
    expect(described.versions).toEqual(created.versions);
    const same = await agentsService.updateAgent(owner, id, {
      description: "이상치를 요약한다",
    });
    expect(same.agent.updated_at).toBe(described.agent.updated_at);
    const cleared = await agentsService.updateAgent(owner, id, {
      description: null,
    });
    expect(cleared.agent.description).toBeNull();
    expect(cleared.versions).toEqual(created.versions);
    expect((await operations()).slice(before.length)).toEqual([
      "update_agent",
      "update_agent",
    ]);

    const {
      role: _role,
      instructions: _instructions,
      ...bare
    } = cardWith("v2");
    await db.insert(agentVersions).values({
      id: randomUUID(),
      agentId: id,
      versionNo: 2,
      card: bare,
      contentSha256: "2".repeat(64),
      createdBy: owner.actor?.userId ?? null,
    });
    const page = await agentsService.listAgents(owner, {
      ...PAGE,
      include: "summary",
    });
    const item = page.items.find((agent) => agent.id === id);
    expect(item?.description).toBeNull();
    expect(item?.summary?.version).toMatchObject({
      version_no: 2,
      role: null,
      instructions: null,
    });
    const detail = await agentsService.getAgent(owner, id);
    expect(detail.versions.at(-1)?.card.role).toBeUndefined();
  });

  test("an owner creates an agent, adds versions, releases and activates one", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();

    const created = await newAgent(agentsService, owner);
    expect(created.agent).toMatchObject({
      workspace_id: workspaceId,
      status: "active",
      active_release_id: null,
      activation_revision: -1,
      created_by: owner.actor?.userId,
    });
    expect(created.versions.map((version) => version.version_no)).toEqual([1]);
    const first = created.versions[0];
    if (!first) throw new Error("no version 1");

    const edited = await agentsService.updateAgent(owner, created.agent.id, {
      name: "재무 분석가 2",
      card: cardWith("v2"),
    });
    expect(edited.agent.name).toBe("재무 분석가 2");
    expect(edited.versions.map((version) => version.version_no)).toEqual([
      1, 2,
    ]);
    expect(edited.versions[0]).toEqual(first);
    const again = await agentsService.updateAgent(owner, created.agent.id, {
      card: cardWith("v2"),
    });
    expect(again.versions).toHaveLength(2);

    const second = edited.versions[1];
    if (!second) throw new Error("no version 2");
    const released = await agentsService.createRelease(
      owner,
      created.agent.id,
      {
        version_id: second.id,
        connection_id: TEST_CONNECTION_ID,
      },
    );
    expect(released.created).toBe(true);
    expect(released.release).toMatchObject({
      agent_id: created.agent.id,
      version_id: second.id,
      card_sha256: second.content_sha256,
      effective_tools: {
        tools: ["Read", "Grep", "Edit", "Bash", "Agent"],
        mcp: [],
      },
      created_by: owner.actor?.userId,
      approved_by: null,
      approved_at: null,
    });
    expect(JSON.stringify(released.release)).not.toContain(
      "catalog-provider-key",
    );
    const rereleased = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: second.id, connection_id: TEST_CONNECTION_ID },
    );
    expect(rereleased).toEqual({ release: released.release, created: false });

    const before = await agentsService.getAgent(owner, created.agent.id);
    expect(before.active_release).toBeNull();

    const activated = await agentsService.activateAgent(
      owner,
      created.agent.id,
      { release_id: released.release.id, expected_revision: -1 },
    );
    expect(activated).toMatchObject({
      active_release_id: released.release.id,
      previous_release_id: null,
      activation_revision: 0,
    });
    expect(activated.receipt_id).not.toBeNull();
    expect(
      await agentsService.activateAgent(owner, created.agent.id, {
        release_id: released.release.id,
        expected_revision: -1,
      }),
    ).toEqual({
      active_release_id: released.release.id,
      previous_release_id: null,
      activation_revision: 0,
      receipt_id: null,
    });

    const detail = await agentsService.getAgent(owner, created.agent.id);
    expect(detail.agent.active_release_id).toBe(released.release.id);
    expect(detail.active_release?.approved_by).toBe(owner.actor?.userId);
    expect(detail.releases).toHaveLength(1);
    const list = await agentsService.listAgents(owner, PAGE);
    expect(list.items.map((agent) => agent.id)).toEqual([created.agent.id]);
  });

  test("release creation and activation are separate audit rows with their own actors", async () => {
    const workspaceId = await workspace();
    const author = await person(workspaceId, "admin");
    const approver = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, author);
    const version = created.versions[0];
    if (!version) throw new Error("no version");
    const { release } = await agentsService.createRelease(
      author,
      created.agent.id,
      { version_id: version.id, connection_id: TEST_CONNECTION_ID },
    );

    let events = await db
      .select()
      .from(agentActivationEvents)
      .where(eq(agentActivationEvents.agentId, created.agent.id));
    expect(events.map((event) => event.kind)).toEqual(["release_created"]);
    const [stored] = await db
      .select()
      .from(agentReleases)
      .where(eq(agentReleases.id, release.id));
    expect(stored?.approvedBy).toBeNull();

    await agentsService.activateAgent(approver, created.agent.id, {
      release_id: release.id,
      expected_revision: -1,
    });
    events = await db
      .select()
      .from(agentActivationEvents)
      .where(eq(agentActivationEvents.agentId, created.agent.id))
      .orderBy(asc(agentActivationEvents.createdAt));
    expect(
      events.map((event) => ({
        kind: event.kind,
        actor: event.actorUserId,
        release: event.releaseId,
        revision: event.activationRevision,
      })),
    ).toEqual([
      {
        kind: "release_created",
        actor: author.actor?.userId as string,
        release: release.id,
        revision: null,
      },
      {
        kind: "activated",
        actor: approver.actor?.userId as string,
        release: release.id,
        revision: 0,
      },
    ]);
    const [approved] = await db
      .select()
      .from(agentReleases)
      .where(eq(agentReleases.id, release.id));
    expect(approved?.approvedBy).toBe(approver.actor?.userId as string);
    expect(approved?.createdBy).toBe(author.actor?.userId as string);

    for (const event of events) {
      const [receipt] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, event.receiptId));
      expect(receipt?.operation).toBe(
        event.kind === "activated" ? "activate_agent" : "create_agent_release",
      );
      expect(receipt?.actor).toEqual({
        principal: { kind: "user", id: event.actorUserId },
        actor_user_id: event.actorUserId,
        agent_id: null,
      });
      expect(receipt?.targetRef).toEqual({
        resource: { kind: "agent", id: created.agent.id },
        workspace_id: workspaceId,
      });
    }
  });

  test("a release is labelled by the Seoul second it was made, a tie numbered, and says when it went live and was replaced", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("l1"));
    const v1 = created.versions[0];
    if (!v1) throw new Error("no version");
    const v2 = (
      await agentsService.updateAgent(owner, created.agent.id, {
        card: cardWith("l2"),
      })
    ).versions[1];
    if (!v2) throw new Error("no version 2");
    const first = await agentsService.createRelease(owner, created.agent.id, {
      version_id: v1.id,
      connection_id: TEST_CONNECTION_ID,
    });
    expect(first.release.label).toMatch(
      /^\d{4}-\d{2}-\d{2}_\d{2}:\d{2}:\d{2}$/,
    );
    expect(first.release).toMatchObject({
      activated_at: null,
      deactivated_at: null,
    });
    const { release: second } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v2.id, connection_id: TEST_CONNECTION_ID },
    );

    // Live, then replaced, then live again: the last activation counts.
    for (const [release, expected] of [
      [first.release, -1],
      [second, 0],
      [first.release, 1],
    ] as const) {
      await agentsService.activateAgent(owner, created.agent.id, {
        release_id: release.id,
        expected_revision: expected,
      });
    }
    const events = await db
      .select({
        at: agentActivationEvents.createdAt,
        revision: agentActivationEvents.activationRevision,
      })
      .from(agentActivationEvents)
      .where(
        and(
          eq(agentActivationEvents.agentId, created.agent.id),
          eq(agentActivationEvents.kind, "activated"),
        ),
      )
      .orderBy(asc(agentActivationEvents.activationRevision));
    const at = events.map((event) => event.at.toISOString());
    expect(at).toHaveLength(3);

    // Rows copied in at fixed instants, two in the same Seoul second.
    const copyAt = async (createdAt: string) => {
      const id = `rel-${randomUUID()}`;
      await db.execute(sql`
        INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
          connection_id, spec_source, spec_source_digest, runtime_spec,
          spec_digest, runtime_config_snapshot, effective_tools, policy_pins,
          created_at)
        SELECT ${id}, agent_id, version_id, card_sha256,
          connection_id, spec_source, spec_source_digest, runtime_spec,
          spec_digest, runtime_config_snapshot, effective_tools, policy_pins,
          ${createdAt}::timestamptz
        FROM agent_releases WHERE id = ${second.id}`);
      return id;
    };
    const tieA = await copyAt("2026-10-30T05:30:28.900Z");
    const tieB = await copyAt("2026-10-30T05:30:28.100Z");
    const nextDay = await copyAt("2026-10-30T15:00:00.000Z");

    const detail = await agentsService.getAgent(owner, created.agent.id);
    const byId = new Map(
      detail.releases.map((release) => [release.id, release]),
    );
    expect(byId.get(tieB)?.label).toBe("2026-10-30_14:30:28");
    expect(byId.get(tieA)?.label).toBe("2026-10-30_14:30:28-2");
    expect(byId.get(nextDay)?.label).toBe("2026-10-31_00:00:00");
    expect(byId.get(first.release.id)).toMatchObject({
      label: first.release.label,
      activated_at: at[2],
      deactivated_at: null,
    });
    expect(byId.get(second.id)).toMatchObject({
      activated_at: at[1],
      deactivated_at: at[2],
    });
    expect(byId.get(tieA)).toMatchObject({
      activated_at: null,
      deactivated_at: null,
    });
    expect(detail.active_release).toEqual(byId.get(first.release.id) ?? null);
    // A re-release answers with the release as it reads now.
    const again = await agentsService.createRelease(owner, created.agent.id, {
      version_id: v1.id,
      connection_id: TEST_CONNECTION_ID,
    });
    const read = byId.get(first.release.id);
    if (!read) throw new Error("first release not read");
    expect(again).toEqual({ release: read, created: false });

    const summary = (
      await createPostgresAgentStore(db).summaries(
        workspaceId,
        [created.agent.id],
        { userId: owner.actor?.userId ?? "", apiKeyId: null },
      )
    ).get(created.agent.id);
    expect(summary?.release_label).toBe(first.release.label);
  });

  test("releases made at the same time answer with the distinct labels they keep", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("t0"));
    const versionIds: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const detail = await agentsService.updateAgent(owner, created.agent.id, {
        card: cardWith(`t${index + 1}`),
      });
      const version = detail.versions.at(-1);
      if (!version) throw new Error("no version");
      versionIds.push(version.id);
    }
    const made = await Promise.all(
      versionIds.map((versionId) =>
        agentsService.createRelease(owner, created.agent.id, {
          version_id: versionId,
          connection_id: TEST_CONNECTION_ID,
        }),
      ),
    );
    const detail = await agentsService.getAgent(owner, created.agent.id);
    const labels = new Map(
      detail.releases.map((release) => [release.id, release.label]),
    );
    for (const { release } of made) {
      expect(release.label).toBe(labels.get(release.id) ?? "");
    }
    expect(new Set(made.map(({ release }) => release.label)).size).toBe(6);
  });

  test("of ten concurrent activations one wins and nine see REVISION_CONFLICT", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("c0"));
    const releaseIds: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const detail = await agentsService.updateAgent(owner, created.agent.id, {
        card: cardWith(`c${index + 1}`),
      });
      const version = detail.versions.at(-1);
      if (!version) throw new Error("no version");
      const { release } = await agentsService.createRelease(
        owner,
        created.agent.id,
        { version_id: version.id, connection_id: TEST_CONNECTION_ID },
      );
      releaseIds.push(release.id);
    }
    expect(new Set(releaseIds).size).toBe(10);

    const outcomes = await Promise.all(
      releaseIds.map((releaseId) =>
        codeOf(
          agentsService.activateAgent(owner, created.agent.id, {
            release_id: releaseId,
            expected_revision: -1,
          }),
        ),
      ),
    );
    expect(outcomes.filter((outcome) => outcome === "ok")).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => outcome === "REVISION_CONFLICT"),
    ).toHaveLength(9);

    const [agent] = await db
      .select()
      .from(agents)
      .where(eq(agents.id, created.agent.id));
    expect(agent?.activationRevision).toBe(0);
    const winner = releaseIds[outcomes.indexOf("ok")];
    expect(agent?.activeReleaseId).toBe(winner as string);
    const activated = await db
      .select()
      .from(agentActivationEvents)
      .where(eq(agentActivationEvents.agentId, created.agent.id));
    expect(activated.filter((row) => row.kind === "activated")).toHaveLength(1);

    const next = releaseIds.find((id) => id !== winner) as string;
    expect(
      await agentsService.activateAgent(owner, created.agent.id, {
        release_id: next,
        expected_revision: 0,
      }),
    ).toMatchObject({
      active_release_id: next,
      previous_release_id: winner,
      activation_revision: 1,
    });
  });

  test("a release refuses to resolve once its connection or its model is gone", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const created = await newAgent(service(), owner);
    const version = created.versions[0];
    if (!version) throw new Error("no version");
    const { release } = await service().createRelease(owner, created.agent.id, {
      version_id: version.id,
      connection_id: TEST_CONNECTION_ID,
    });

    for (const catalog of [
      { ...CATALOG, connections: {} },
      testSessionCatalog({ models: ["claude-other"], repositories: {} }),
    ]) {
      const edited = service(catalog);
      expect(await codeOf(edited.resolveRelease(workspaceId, release.id))).toBe(
        "RELEASE_SPEC_UNAVAILABLE",
      );
      expect(
        await codeOf(
          edited.activateAgent(owner, created.agent.id, {
            release_id: release.id,
            expected_revision: -1,
          }),
        ),
      ).toBe("RELEASE_SPEC_UNAVAILABLE");
    }
    expect((await service().resolveRelease(workspaceId, release.id)).id).toBe(
      release.id,
    );
  });

  test("an agent id in upper case releases and activates the same release", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const created = await newAgent(service(), owner);
    const version = created.versions[0];
    if (!version) throw new Error("no version");
    const upper = created.agent.id.toUpperCase();
    const { release } = await service().createRelease(owner, upper, {
      version_id: version.id,
      connection_id: TEST_CONNECTION_ID,
    });
    const lower = await service().createRelease(owner, created.agent.id, {
      version_id: version.id,
      connection_id: TEST_CONNECTION_ID,
    });
    expect(lower).toEqual({ release, created: false });
    const activated = await service().activateAgent(owner, upper, {
      release_id: release.id,
      expected_revision: -1,
    });
    expect(activated.active_release_id).toBe(release.id);
  });

  test("a card asking for more than the runtime installs is released on the runtime's tools; an unknown connection is not", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const created = await newAgent(
      service(),
      owner,
      cardWith("wide", ["Read", "WebFetch"]),
    );
    const version = created.versions[0];
    if (!version) throw new Error("no version");
    const made = await service().createRelease(owner, created.agent.id, {
      version_id: version.id,
      connection_id: TEST_CONNECTION_ID,
    });
    expect(made.release.effective_tools.tools).not.toContain("WebFetch");
    expect(
      await codeOf(
        service().createRelease(owner, created.agent.id, {
          version_id: version.id,
          connection_id: "missing",
        }),
      ),
    ).toBe("UNSUPPORTED_CAPABILITY");
    expect(
      await codeOf(
        service().createRelease(owner, created.agent.id, {
          version_id: version.id,
          connection_id: "missing",
        }),
      ),
    ).toBe("UNSUPPORTED_CAPABILITY");
  });

  test("another agent's version or release is not found, and the database refuses the pairing too", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const a = await newAgent(agentsService, owner, cardWith("a"));
    const b = await newAgent(agentsService, owner, cardWith("b"));
    const versionOfB = b.versions[0];
    if (!versionOfB) throw new Error("no version");
    expect(
      await codeOf(
        agentsService.createRelease(owner, a.agent.id, {
          version_id: versionOfB.id,
          connection_id: TEST_CONNECTION_ID,
        }),
      ),
    ).toBe("NOT_FOUND");
    const { release: releaseOfB } = await agentsService.createRelease(
      owner,
      b.agent.id,
      { version_id: versionOfB.id, connection_id: TEST_CONNECTION_ID },
    );
    expect(
      await codeOf(
        agentsService.activateAgent(owner, a.agent.id, {
          release_id: releaseOfB.id,
          expected_revision: -1,
        }),
      ),
    ).toBe("NOT_FOUND");

    expect(
      await refusal(
        db
          .update(agents)
          .set({ activeReleaseId: releaseOfB.id, activationRevision: 0 })
          .where(eq(agents.id, a.agent.id)),
      ),
    ).toMatch(/agents_active_release_fk/);
    expect(
      await refusal(
        db.insert(agentReleases).values({
          id: `sha256:${"0".repeat(64)}`,
          agentId: a.agent.id,
          versionId: versionOfB.id,
          cardSha256: versionOfB.content_sha256,
          connectionId: TEST_CONNECTION_ID,
          ...releaseSpecColumns(),
          runtimeConfigSnapshot: {},
          effectiveTools: { tools: [], mcp: [] },
        }),
      ),
    ).toMatch(/agent_releases_version_fk/);

    const elsewhere = await person(await workspace(), "admin");
    expect(await codeOf(agentsService.getAgent(elsewhere, a.agent.id))).toBe(
      "NOT_FOUND",
    );
    expect((await agentsService.listAgents(elsewhere, PAGE)).items).toEqual([]);
  });

  test("versions and releases cannot be rewritten in place", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner);
    const version = created.versions[0];
    if (!version) throw new Error("no version");
    const { release } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: version.id, connection_id: TEST_CONNECTION_ID },
    );
    expect(
      await refusal(
        db
          .update(agentVersions)
          .set({ card: cardWith("rewritten") })
          .where(eq(agentVersions.id, version.id)),
      ),
    ).toMatch(/insert-only/);
    expect(
      await refusal(
        db
          .update(agentReleases)
          .set({ effectiveTools: { tools: ["Bash"], mcp: [] } })
          .where(eq(agentReleases.id, release.id)),
      ),
    ).toMatch(/insert-only/);
    expect(
      await refusal(
        db.delete(agentReleases).where(eq(agentReleases.id, release.id)),
      ),
    ).toMatch(/insert-only/);
  });

  test("a session keeps the release it was pinned to when the agent is activated anew", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("p1"));
    const v1 = created.versions[0];
    if (!v1) throw new Error("no version");
    const { release: r1 } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
    );
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: r1.id,
      expected_revision: -1,
    });
    // Pinning happens at session creation (94S-157); the row is what it pins.
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      ...sessionPinColumns(),
      agentReleaseId: r1.id,
    });
    expect(
      await refusal(
        db.insert(sessions).values({
          id: randomUUID(),
          ownerId: workspaceId,
          repoUrl: "https://example.invalid/app.git",
          branch: "main",
          ...sessionPinColumns(),
          agentReleaseId: "sha256:nowhere",
        }),
      ),
    ).toMatch(/sessions_agent_release_id_agent_releases_id_fk/);

    const v2 = (
      await agentsService.updateAgent(owner, created.agent.id, {
        card: cardWith("p2"),
      })
    ).versions[1];
    if (!v2) throw new Error("no version 2");
    const { release: r2 } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v2.id, connection_id: TEST_CONNECTION_ID },
    );
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: r2.id,
      expected_revision: 0,
    });
    const [session] = await db
      .select({ agentReleaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.agentReleaseId).toBe(r1.id);
  });

  test("a policy change is a new release; a pinned session keeps the policy it started with", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    // Only MCP entries still decide the release; built-in ones are not read.
    const withPolicy = (search: "ask" | "deny") =>
      agentCardRequestSchema.parse({
        ...cardWith("policy", ["Read", "Bash"]),
        capabilities: {
          tools: ["Read", "Bash"],
          mcp: null,
          forbidden: [],
          tool_policy: { per_tool: { mcp__docs__search: search } },
        },
      });
    const created = await newAgent(agentsService, owner, withPolicy("ask"));
    const v1 = created.versions[0];
    if (!v1) throw new Error("no version");
    const { release: r1 } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
    );
    expect(r1.policy_pins).toEqual({
      tools: {
        default: { builtin: "allow", mcp: "ask" },
        per_tool: {
          Read: "allow",
          Grep: "allow",
          Edit: "allow",
          Bash: "allow",
          Agent: "allow",
          mcp__docs__search: "ask",
        },
      },
    });
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: r1.id,
      expected_revision: -1,
    });
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      ...sessionPinColumns(),
      agentReleaseId: r1.id,
    });

    const updated = await agentsService.updateAgent(owner, created.agent.id, {
      card: withPolicy("deny"),
    });
    const v2 = updated.versions[1];
    if (!v2) throw new Error("a policy change did not make a version");
    const { release: r2 } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v2.id, connection_id: TEST_CONNECTION_ID },
    );
    expect(r2.id).not.toBe(r1.id);
    expect(r2.policy_pins.tools?.per_tool.mcp__docs__search).toBe("deny");
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: r2.id,
      expected_revision: 0,
    });

    const [session] = await db
      .select({ agentReleaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.agentReleaseId).toBe(r1.id);
    const pinned = await agentsService.resolveRelease(
      workspaceId,
      session?.agentReleaseId ?? "",
    );
    expect(pinned.policy_pins.tools?.per_tool.mcp__docs__search).toBe("ask");
  });

  test("a release stored before tool policies still reads, verifies and activates", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("legacy"));
    const v1 = created.versions[0];
    if (!v1) throw new Error("no version");
    const resolved = resolveReleaseContent(v1.card, TEST_RUN);
    if (!resolved.ok) throw new Error(resolved.error.message);
    // What 94S-154 wrote: the same content with the `{}` placeholder.
    const identity = {
      ...resolved.content,
      agent_id: created.agent.id,
      card_sha256: cardContentSha256(v1.card),
      repository_id: null,
      policy_pins: {},
    };
    const legacyId = deriveReleaseId(identity);
    await db.insert(agentReleases).values({
      id: legacyId,
      agentId: identity.agent_id,
      versionId: v1.id,
      cardSha256: identity.card_sha256,
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: identity.runtime_config_snapshot,
      effectiveTools: identity.effective_tools,
      policyPins: {},
      createdBy: owner.actor?.userId ?? null,
    });

    const detail = await agentsService.getAgent(owner, created.agent.id);
    expect(detail.releases.map((release) => release.policy_pins)).toEqual([{}]);
    expect(
      (await agentsService.resolveRelease(workspaceId, legacyId)).policy_pins,
    ).toEqual({});
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: legacyId,
      expected_revision: -1,
    });
    // Releasing the same version now pins a policy, so it is another release.
    const { release } = await agentsService.createRelease(
      owner,
      created.agent.id,
      { version_id: v1.id, connection_id: TEST_CONNECTION_ID },
    );
    expect(release.id).not.toBe(legacyId);
    expect(release.policy_pins.tools?.per_tool).toEqual({
      Read: "allow",
      Grep: "allow",
      Edit: "allow",
      Bash: "allow",
      Agent: "allow",
    });
  });

  test("a card stored with a tone reads without it and its release still verifies", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("v1"));
    // What a card written before 94S-761 holds, hashed tone included.
    const storedCard = { ...cardWith("with tone"), tone: "공손하게" };
    const storedSha = cardContentSha256(storedCard as AgentCard);
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId: created.agent.id,
      versionNo: 2,
      card: storedCard,
      contentSha256: storedSha,
      createdBy: owner.actor?.userId ?? null,
    });

    // And the release made from it then, stored as a row.
    const resolved = resolveReleaseContent(storedCard as AgentCard, TEST_RUN);
    if (!resolved.ok) throw new Error(resolved.error.message);
    const identity = {
      ...resolved.content,
      agent_id: created.agent.id,
      card_sha256: storedSha,
      repository_id: null,
    };
    const legacyId = deriveReleaseId(identity);
    await db.insert(agentReleases).values({
      id: legacyId,
      agentId: identity.agent_id,
      versionId,
      cardSha256: identity.card_sha256,
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: identity.runtime_config_snapshot,
      effectiveTools: identity.effective_tools,
      policyPins: identity.policy_pins,
      createdBy: owner.actor?.userId ?? null,
    });

    const detail = await agentsService.getAgent(owner, created.agent.id);
    const v2 = detail.versions.find((version) => version.id === versionId);
    expect(v2?.card).toEqual(cardWith("with tone"));
    expect(v2?.content_sha256).toBe(storedSha);
    expect(detail.releases.map((release) => release.id)).toEqual([legacyId]);
    expect((await agentsService.resolveRelease(workspaceId, legacyId)).id).toBe(
      legacyId,
    );
    // Releasing the version again derives the stored id from the stored hash.
    const again = await agentsService.createRelease(owner, created.agent.id, {
      version_id: versionId,
      connection_id: TEST_CONNECTION_ID,
    });
    expect(again).toMatchObject({ created: false, release: { id: legacyId } });
    await agentsService.activateAgent(owner, created.agent.id, {
      release_id: legacyId,
      expected_revision: -1,
    });
  });

  test("a card stored with the retired tool fields reads without them and its release still verifies", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const agentsService = service();
    const created = await newAgent(agentsService, owner, cardWith("v1"));
    const base = cardWith("with tools");
    const storedCard = {
      ...base,
      capabilities: {
        ...base.capabilities,
        tools: ["Read", "Grep"],
        forbidden: ["Bash", "mcp__docs__delete"],
        tool_policy: {
          default: { builtin: "ask", mcp: "ask" },
          per_tool: { Read: "allow" },
        },
      },
    };
    const storedSha = cardContentSha256(storedCard as unknown as AgentCard);
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId: created.agent.id,
      versionNo: 2,
      card: storedCard,
      contentSha256: storedSha,
      createdBy: owner.actor?.userId ?? null,
    });

    const resolved = resolveReleaseContent(
      storedCard as unknown as AgentCard,
      TEST_RUN,
    );
    if (!resolved.ok) throw new Error(resolved.error.message);
    const identity = {
      ...resolved.content,
      agent_id: created.agent.id,
      card_sha256: storedSha,
      repository_id: null,
    };
    const storedId = deriveReleaseId(identity);
    await db.insert(agentReleases).values({
      id: storedId,
      agentId: identity.agent_id,
      versionId,
      cardSha256: identity.card_sha256,
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: identity.runtime_config_snapshot,
      effectiveTools: identity.effective_tools,
      policyPins: identity.policy_pins,
      createdBy: owner.actor?.userId ?? null,
    });

    const detail = await agentsService.getAgent(owner, created.agent.id);
    const stored = detail.versions.find((version) => version.id === versionId);
    expect(stored?.card.capabilities).toEqual(base.capabilities);
    expect(stored?.content_sha256).toBe(storedSha);
    expect(detail.releases.map((release) => release.id)).toEqual([storedId]);
    await expect(agentsService.listAgents(owner, PAGE)).resolves.toBeDefined();
    const again = await agentsService.createRelease(owner, created.agent.id, {
      version_id: versionId,
      connection_id: TEST_CONNECTION_ID,
    });
    expect(again).toMatchObject({ created: false, release: { id: storedId } });
  });

  test("members and API keys cannot manage agents; a slug is taken once", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const member = await person(workspaceId, "member");
    const agentsService = service();
    const created = await newAgent(agentsService, owner);

    // To a member outside the agent it is not there, listed or read.
    expect(
      (await agentsService.listAgents(member, PAGE)).items.map((a) => a.id),
    ).toEqual([]);
    expect(await codeOf(agentsService.getAgent(member, created.agent.id))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(agentsService.listAgents(serviceKey(workspaceId), PAGE)),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        agentsService.getAgent(serviceKey(workspaceId), created.agent.id),
      ),
    ).toBe("FORBIDDEN");
    // Any member creates an agent (D3); no key does.
    expect(
      await codeOf(
        agentsService.createAgent(serviceKey(workspaceId), {
          slug: "by-someone-else",
          name: "x",
          managing_team_id: created.agent.managing_team_id ?? "",
          card: cardWith("x"),
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        agentsService.createAgent(owner, {
          slug: created.agent.slug,
          name: "duplicate",
          managing_team_id: created.agent.managing_team_id ?? "",
          card: cardWith("dup"),
        }),
      ),
    ).toBe("ALREADY_EXISTS");
  });

  test("an admin offboarded after the decision cannot write", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    // A second admin, so the workspace keeps a live one.
    await person(workspaceId, "admin");
    const store = createPostgresAgentStore(db);
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, owner.actor?.userId as string));
    expect(
      await store.create({
        principal: owner,
        workspaceId,
        slug: "late",
        name: "late",
        managingTeam: {
          id: await liveTeam(workspaceId, owner),
          managerRoles: ["admin", "admin"],
        },
        card: cardWith("late"),
        contentSha256: "a".repeat(64),
        createdBy: owner.actor?.userId as string,
      }),
    ).toEqual({ outcome: "actor_inactive" });
  });
});
