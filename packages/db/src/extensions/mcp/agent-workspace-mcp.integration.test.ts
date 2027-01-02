import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  sessionReach,
  startReach,
} from "../../access-control/agent-caller-limits.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import * as schema from "../../schema.ts";
import {
  agentMcpServerSettings,
  agentReleases,
  agents,
  agentVersions,
  memberships,
  receipts,
  sessions,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "../../testing/spec-pins.ts";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
} from "./agent-workspace-mcp.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const failure = error as {
      code?: string;
      details?: { reason_code?: string; field?: string } | null;
    };
    return `${failure.code}:${failure.details?.reason_code ?? ""}:${failure.details?.field ?? ""}`;
  }
  return "saved";
}

integration("agent workspace MCP servers on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_ws_mcp_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const service = () =>
    createAgentWorkspaceMcpService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
      }),
      store: createPostgresAgentWorkspaceMcpStore(db),
      // The agent's own connections are read in workspace-mcp-subject-writes.test.ts.
      connections: { list: async () => [] },
    });

  async function person(workspaceId: string, role: "owner" | "member") {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return userId;
  }

  const callerOf = (
    workspaceId: string,
    userId: string,
    role: "owner" | "member",
  ): Caller =>
    callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    );

  async function server(workspaceId: string, name: string, tools: string[]) {
    const id = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id,
      workspaceId,
      name,
      url: `https://${name}.example.com/mcp`,
      authKind: "bearer",
      toolDefault: "allow_all",
      tools: tools.map((tool) => ({ name: tool, description: null })),
    });
    return id;
  }

  async function setup() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const ownerId = await person(workspaceId, "owner");
    const memberId = await person(workspaceId, "member");
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "m",
        capabilities: { tools: null, mcp: null, forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
      policyPins: {},
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
    const tracker = await server(workspaceId, "tracker", ["search", "create"]);
    const wiki = await server(workspaceId, "wiki", ["read"]);
    await db.insert(workspaceMcpConnections).values({
      serverId: tracker,
      subject: "workspace",
      state: "active",
      connectedByUserId: ownerId,
      connectedAt: new Date(),
    });
    return {
      workspaceId,
      agentId,
      releaseId,
      ownerId,
      tracker,
      wiki,
      owner: callerOf(workspaceId, ownerId, "owner"),
      member: callerOf(workspaceId, memberId, "member"),
    };
  }

  const receiptsOf = (agentId: string) =>
    db
      .select()
      .from(receipts)
      .where(eq(receipts.operation, "set_agent_workspace_mcp"))
      .then((rows) =>
        rows.filter(
          (row) =>
            (row.result as { agent_id?: string } | null)?.agent_id === agentId,
        ),
      );

  const onOf = async (caller: Caller, agentId: string) =>
    (await service().list(caller, agentId)).items
      .filter((row) => row.on)
      .map((row) => row.server_id)
      .sort();

  test("the list shows every workspace server, its connection and who connected it", async () => {
    const { agentId, owner, ownerId, tracker, wiki } = await setup();
    const listed = await service().list(owner, agentId);
    expect(listed.items).toEqual([
      {
        server_id: tracker,
        name: "tracker",
        on: true,
        state: "active",
        connected_by: { user_id: ownerId, display_name: "owner" },
        tool_count: 2,
        tools: ["search", "create"].map((name) => ({
          name,
          description: null,
          read_only: false,
          permission: "allow",
          workspace_permission: "allow",
        })),
      },
      {
        server_id: wiki,
        name: "wiki",
        on: true,
        state: "none",
        connected_by: null,
        tool_count: 1,
        tools: [
          {
            name: "read",
            description: null,
            read_only: false,
            permission: "allow",
            workspace_permission: "allow",
            unavailable: true,
          },
        ],
      },
    ]);
  });

  test("every server is on until an owner turns it off; a change writes a receipt, the same set none", async () => {
    const { agentId, workspaceId, owner, ownerId, tracker, wiki } =
      await setup();
    expect(await onOf(owner, agentId)).toEqual([tracker, wiki].sort());
    const same = await service().put(owner, agentId, {
      server_ids: [wiki, tracker.toUpperCase()],
    });
    expect(same.receipt_id).toBeNull();
    expect(await receiptsOf(agentId)).toHaveLength(0);

    const narrowed = await service().put(owner, agentId, {
      remove_server_ids: [tracker],
    });
    expect(narrowed.receipt_id).not.toBeNull();
    expect(narrowed.servers.items.map((row) => [row.name, row.on])).toEqual([
      ["tracker", false],
      ["wiki", true],
    ]);
    expect(await onOf(owner, agentId)).toEqual([wiki]);
    const [receipt] = await receiptsOf(agentId);
    expect(receipt?.result).toEqual({
      agent_id: agentId,
      before: [
        { id: tracker, name: "tracker" },
        { id: wiki, name: "wiki" },
      ],
      after: [{ id: wiki, name: "wiki" }],
    });
    expect(receipt?.actor).toMatchObject({ actor_user_id: ownerId });
    const again = await service().put(owner, agentId, { server_ids: [wiki] });
    expect(again.receipt_id).toBeNull();
    expect(await receiptsOf(agentId)).toHaveLength(1);

    // A server added later is on here too; the one turned off stays off.
    const notes = await server(workspaceId, "notes", ["read"]);
    expect(await onOf(owner, agentId)).toEqual([notes, wiki].sort());

    await service().put(owner, agentId, { remove_server_ids: [notes, wiki] });
    expect(await onOf(owner, agentId)).toEqual([]);
    await service().put(owner, agentId, {
      add_server_ids: [tracker, wiki, notes],
    });
    expect(await onOf(owner, agentId)).toEqual([tracker, wiki, notes].sort());
  });

  test("a save leaves a server it does not name as it is", async () => {
    const { agentId, workspaceId, owner, tracker, wiki } = await setup();
    // The tab was opened with tracker and wiki; notes is added afterwards.
    const notes = await server(workspaceId, "notes", ["read"]);
    const saved = await service().put(owner, agentId, {
      remove_server_ids: [wiki],
    });
    expect(saved.servers.items.map((row) => [row.name, row.on])).toEqual([
      ["notes", true],
      ["tracker", true],
      ["wiki", false],
    ]);
    expect(await onOf(owner, agentId)).toEqual([notes, tracker].sort());
    const [receipt] = await receiptsOf(agentId);
    expect(receipt?.result).toEqual({
      agent_id: agentId,
      before: [
        { id: notes, name: "notes" },
        { id: tracker, name: "tracker" },
        { id: wiki, name: "wiki" },
      ],
      after: [
        { id: notes, name: "notes" },
        { id: tracker, name: "tracker" },
      ],
    });

    // The same save again changes nothing and writes no receipt.
    const again = await service().put(owner, agentId, {
      remove_server_ids: [wiki],
    });
    expect(again.receipt_id).toBeNull();
    expect(await receiptsOf(agentId)).toHaveLength(1);

    // A whole list of the servers its client read is the one saved already.
    const next = await service().put(owner, agentId, {
      server_ids: [tracker],
      seen_server_ids: [tracker, wiki],
    });
    expect(next.receipt_id).toBeNull();
    expect(await onOf(owner, agentId)).toEqual([notes, tracker].sort());
  });

  test("a whole list that is not the saved one is refused and changes nothing; each list names an id once", async () => {
    const { agentId, owner, tracker, wiki } = await setup();
    expect(
      await refusal(
        service().put(owner, agentId, {
          server_ids: [wiki],
          seen_server_ids: [tracker, wiki],
        }),
      ),
    ).toStartWith("REVISION_CONFLICT:list_changed");
    expect(
      await refusal(
        service().put(owner, agentId, {
          server_ids: [],
          seen_server_ids: [tracker, tracker.toUpperCase()],
        }),
      ),
    ).toBe("BAD_REQUEST:duplicate:seen_server_ids.1");
    expect(await onOf(owner, agentId)).toEqual([tracker, wiki].sort());
  });

  test("another workspace's server is unknown; a member cannot save", async () => {
    const { agentId, owner, member, tracker, wiki } = await setup();
    const other = await setup();
    expect(
      await refusal(
        service().put(owner, agentId, {
          add_server_ids: [tracker, other.tracker],
        }),
      ),
    ).toBe("BAD_REQUEST:server_unknown:add_server_ids.1");
    expect(
      await refusal(
        service().put(member, agentId, { remove_server_ids: [tracker] }),
      ),
    ).toStartWith("FORBIDDEN:");
    expect(await onOf(owner, agentId)).toEqual([tracker, wiki].sort());
    expect(await receiptsOf(agentId)).toHaveLength(0);
  });

  test("a server deleted from the workspace leaves the agent's set", async () => {
    const { agentId, owner, wiki } = await setup();
    await service().put(owner, agentId, { remove_server_ids: [wiki] });
    await db
      .delete(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, wiki));
    expect(
      (await service().list(owner, agentId)).items.map((row) => [
        row.name,
        row.on,
      ]),
    ).toEqual([["tracker", true]]);
  });

  type Setup = Awaited<ReturnType<typeof setup>>;
  const saves: [string, (at: Setup) => Promise<unknown>][] = [
    [
      "a save of which servers are on",
      (at) =>
        service().put(at.owner, at.agentId, { add_server_ids: [at.tracker] }),
    ],
    [
      "a save of its tools",
      (at) =>
        service().putTools(at.owner, at.agentId, at.tracker, {
          permissions: { search: "block" },
          expected_permissions: { search: "allow" },
        }),
    ],
    [
      "an earlier release's save of which servers are on",
      (at) =>
        db.transaction(async (tx) => {
          await tx
            .select({ id: agents.id })
            .from(agents)
            .where(eq(agents.id, at.agentId))
            .for("update");
          await tx.execute(
            sql`DELETE FROM agent_workspace_mcp_servers_off WHERE agent_id = ${at.agentId}::uuid`,
          );
        }),
    ],
  ];
  test.each(saves)(
    "[보안] a list stored while %s waits has its new tool blocked for an agent that may use a few, and neither stops the other",
    async (_what, save) => {
      const at = await setup();
      await db.insert(agentMcpServerSettings).values({
        agentId: at.agentId,
        workspaceId: at.workspaceId,
        serverId: at.tracker,
        state: "off",
        stateAt: new Date(),
        onlyTools: ["search", "create"],
      });
      const reader = await pool.connect();
      try {
        await reader.query("BEGIN");
        await reader.query(
          "SELECT 1 FROM workspace_mcp_servers WHERE id = $1 FOR UPDATE",
          [at.tracker],
        );
        const saved = save(at);
        const waiting = async () =>
          (
            await pool.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
            )
          ).rowCount;
        for (let i = 0; i < 100 && !(await waiting()); i++) {
          await Bun.sleep(20);
        }
        expect(await waiting()).toBeGreaterThan(0);
        await reader.query(
          "UPDATE workspace_mcp_servers SET tools = $2 WHERE id = $1",
          [
            at.tracker,
            JSON.stringify(
              ["search", "create", "later"].map((name) => ({
                name,
                description: null,
              })),
            ),
          ],
        );
        await reader.query("COMMIT");
        await saved;
      } finally {
        reader.release();
      }
      const { rows } = await pool.query(
        `SELECT m.blocked_tools, o.blocked FROM agent_mcp_server_settings AS m
         JOIN agent_workspace_mcp_server_tools AS o USING (agent_id, server_id)
         WHERE m.agent_id = $1 AND m.server_id = $2`,
        [at.agentId, at.tracker],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].blocked_tools).toContain("later");
      expect(rows[0].blocked).toEqual(rows[0].blocked_tools);
    },
  );

  test("a session start keeps the servers on with their tools, and its reach counts them", async () => {
    const { agentId, releaseId, workspaceId, owner, tracker, wiki } =
      await setup();
    await service().put(owner, agentId, { remove_server_ids: [tracker, wiki] });
    expect(
      await db.transaction((tx) => captureWorkspaceMcpStart(tx, releaseId)),
    ).toBeNull();
    // Off when the session starts, so out of its reach.
    const none = await db.transaction((tx) =>
      startReach(tx, {
        releaseId,
        workspaceMcpStart: null,
        githubPolicySource: "release",
        repositoryIds: [],
      }),
    );
    expect(none?.tools.filter((tool) => tool.startsWith("mcp__"))).toEqual([]);

    await service().put(owner, agentId, { add_server_ids: [wiki, tracker] });
    const start = await db.transaction((tx) =>
      captureWorkspaceMcpStart(tx, releaseId),
    );
    expect(start).toEqual({
      servers: [
        {
          id: tracker,
          name: "tracker",
          url: "https://tracker.example.com/mcp",
          tools: ["mcp__tracker__search", "mcp__tracker__create"],
        },
        // Not connected yet: the server and its tools still count.
        {
          id: wiki,
          name: "wiki",
          url: "https://wiki.example.com/mcp",
          tools: ["mcp__wiki__read"],
        },
      ],
    });

    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      ...sessionPinColumns(),
      agentReleaseId: releaseId,
      workspaceMcpStart: start,
    });
    const [row] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(row?.workspaceMcpStart).toEqual(start);

    // A server turned off after the start stays in the running session's
    // snapshot; the claim, not the reach, narrows it.
    await service().put(owner, agentId, { remove_server_ids: [tracker, wiki] });
    const reach = await db.transaction((tx) =>
      sessionReach(tx, {
        agentReleaseId: releaseId,
        repositoryId: null,
        attachedRepositoryIds: [],
        workspaceMcpStart: row?.workspaceMcpStart ?? null,
        githubPolicySource: "release",
        githubPolicyStart: null,
      }),
    );
    expect([...(reach?.tools ?? [])].sort()).toEqual([
      "mcp__tracker__create",
      "mcp__tracker__search",
      "mcp__wiki__read",
    ]);
  });
});
