import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  LEGACY_WORKER_MCP_SERVERS,
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
} from "@werft-ai/contracts";
import {
  type EgressIssue,
  hashWorkerToken,
  type SessionWorkspaceMcp,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresSessionPlaceChannels,
  createPostgresSessionToolsStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentMcpServerSettings,
  agentReleases,
  agentVersions,
  conversations,
  receipts,
  sessions,
  turns,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { launchSession } from "../testing/launches.ts";
import { routineInput } from "../testing/routines.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testClaimCatalog,
} from "../testing/spec-pins.ts";
import { lastWorkspaceMcpCalls } from "./recent-mcp-calls.ts";
import { sessionWorkspaceMcpOf } from "./workspace-mcp-egress.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const LIMITS = { storageLimitBytes: 1e15 };

integration("workspace MCP servers in the claim and the egress", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "ws_mcp_egress_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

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

  /**
   * An agent with `tracker` (connected, generation 2) and `wiki` (never
   * connected) and a session it started with both on, unless `on` is false.
   * `more` servers `more0`, `more1`, … (never connected) are on as well.
   * `blocked` names, by server, the tools the agent blocks there.
   */
  async function setup(
    options: {
      blocked?: Record<string, string[]>;
      on?: boolean;
      more?: number;
    } = {},
  ) {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const adminId = randomUUID();
    await db.insert(users).values({
      id: adminId,
      email: `${adminId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "admin",
    });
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
        capabilities: { tools: null, mcp: [], forbidden: [] },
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
      policyPins: {
        tools: { default: { builtin: "allow", mcp: "ask" }, per_tool: {} },
      },
    });
    const tracker = await server(workspaceId, "tracker", ["search", "create"]);
    const wiki = await server(workspaceId, "wiki", ["read"]);
    await db.insert(workspaceMcpConnections).values({
      serverId: tracker,
      subject: "workspace",
      state: "active",
      generation: 2,
      connectedByUserId: adminId,
      connectedAt: new Date(),
    });
    const ids: Record<string, string> = { tracker, wiki };
    for (let i = 0; i < (options.more ?? 0); i++) {
      ids[`more${i}`] = await server(workspaceId, `more${i}`, ["read"]);
    }
    for (const [name, blockedTools] of Object.entries(options.blocked ?? {})) {
      await db.insert(agentMcpServerSettings).values({
        agentId,
        workspaceId,
        serverId: ids[name] as string,
        blockedTools,
      });
    }
    if (options.on === false) {
      await db.insert(agentMcpServerSettings).values(
        [tracker, wiki].map((serverId) => ({
          agentId,
          workspaceId,
          serverId,
          state: "off" as const,
          stateAt: new Date(),
        })),
      );
    }
    const accepted = await createPostgresSessionUnitOfWork(
      db,
    ).acceptInputAtomic({
      principal: { ownerId: workspaceId },
      idempotencyKey: randomUUID(),
      payloadHash: "h",
      model: TEST_MODEL,
      repository: "none",
      agentReleaseId: releaseId,
      message: "go",
      limits: LIMITS,
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    // A principal without an actor leaves the session's workspace unset; a
    // console or key caller sets it.
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, accepted.response.session_id));
    return {
      workspaceId,
      agentId,
      releaseId,
      tracker,
      wiki,
      sessionId: accepted.response.session_id,
    };
  }

  type Launch = Awaited<ReturnType<typeof launchSession>>;
  // A given launch is a worker retrying the claim it already made.
  async function claim(
    sessionId: string,
    options: {
      again?: Launch;
      workspaceMcp?: boolean;
      workspaceMcpWide?: boolean;
      // As the gateway's bindingsOf does for names that collide.
      collide?: boolean;
    } = {},
  ) {
    const launch = options.again ?? (await launchSession(db, { sessionId }));
    const attemptId = `att_${randomUUID()}`;
    const asked: Parameters<EgressIssue["bindingsOf"]>[0][] = [];
    const result = await createPostgresWorkerUnitOfWork(db).claimAtomic({
      ...(options.workspaceMcp === false
        ? {}
        : { workspaceMcp: true as const }),
      ...(options.workspaceMcpWide === true
        ? { workspaceMcpWide: true as const }
        : {}),
      settingsGeneration: Number.MAX_SAFE_INTEGER,
      unsettledRepositoryIds: new Set(),
      unsettledConnectionIds: new Set(),
      runnable: testClaimCatalog(),
      budget: { costUsd: 1_000, tokens: null },
      nonceHash: hashWorkerToken(launch.nonce),
      executionId: launch.executionId,
      executionGeneration: launch.generation,
      attemptId,
      credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
      credentialTtlMs: 60_000,
      egress: {
        providerHash: hashWorkerToken(`wep-${randomUUID()}`),
        repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
        objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
        bindingsOf: (input) => {
          asked.push(input);
          if (options.collide) throw new Error("names collide");
          return {
            provider: "provider",
            repository: "repository",
            object_store: "sessions/s/",
          };
        },
      },
      leaseTtlMs: 60_000,
      now: new Date(),
    });
    return { result, asked, launch, attemptId };
  }

  const entry = (
    releaseId: string,
    serverId: string,
    name: string,
    tools: string[],
  ): SessionWorkspaceMcp => ({
    releaseId,
    serverId,
    name,
    url: `https://${name}.example.com/mcp`,
    tools,
  });

  describe("the claim", () => {
    test("a worker without workspace_mcp is refused before anything is bound; one with it gets the snapshot's servers", async () => {
      const { sessionId, releaseId, tracker, wiki } = await setup();
      // The launch itself writes the session row; the claim must not.
      const launch = await launchSession(db, { sessionId });
      const before = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const old = await claim(sessionId, {
        again: launch,
        workspaceMcp: false,
      });
      expect(old.result.outcome).toBe("workspace_mcp_unsupported");
      expect(old.asked).toEqual([]);
      const after = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(after).toEqual(before);
      expect(after[0]?.podId).toBeNull();

      // The same launch, now by a worker that carries them.
      const claimed = await claim(sessionId, { again: old.launch });
      expect(claimed.result.outcome).toBe("claimed");
      const expected = [
        entry(releaseId, tracker, "tracker", [
          "mcp__tracker__create",
          "mcp__tracker__search",
        ]),
        entry(releaseId, wiki, "wiki", ["mcp__wiki__read"]),
      ];
      if (claimed.result.outcome === "claimed") {
        expect(claimed.result.binding.workspaceMcp).toEqual(expected);
      }
      expect(claimed.asked[0]?.workspaceMcp).toEqual(expected);
    }, 60_000);

    test("a retry by a worker without it is refused the same way, before anything rotates", async () => {
      const { sessionId } = await setup();
      const first = await claim(sessionId);
      expect(first.result.outcome).toBe("claimed");
      const rowOf = async () =>
        (await db.select().from(sessions).where(eq(sessions.id, sessionId)))[0];
      const before = await rowOf();
      const old = await claim(sessionId, {
        again: first.launch,
        workspaceMcp: false,
      });
      expect(old.result.outcome).toBe("workspace_mcp_unsupported");
      expect(old.asked).toEqual([]);
      expect(await rowOf()).toEqual(before);
      const replayed = await claim(sessionId, { again: first.launch });
      expect(replayed.result.outcome).toBe("replayed");
    }, 60_000);

    test("a refusal thrown while binding the claim rolls the whole claim back", async () => {
      const { sessionId } = await setup();
      const rowOf = async () =>
        (await db.select().from(sessions).where(eq(sessions.id, sessionId)))[0];
      const launch = await launchSession(db, { sessionId });
      const before = await rowOf();
      const collided = claim(sessionId, { again: launch, collide: true });
      await expect(collided).rejects.toThrow("names collide");
      expect(await rowOf()).toEqual(before);
      // Nothing was spent: the same launch claims once the names are apart.
      expect((await claim(sessionId, { again: launch })).result.outcome).toBe(
        "claimed",
      );
    }, 60_000);

    describe("more servers than an older worker's claim takes", () => {
      const rowOf = async (sessionId: string) =>
        (await db.select().from(sessions).where(eq(sessions.id, sessionId)))[0];

      test("a session started with more is read whole and waits for a worker that announced workspace_mcp_wide", async () => {
        const over = LEGACY_WORKER_MCP_SERVERS + 1;
        const { sessionId } = await setup({ more: over - 2 });
        const start = (await rowOf(sessionId))?.workspaceMcpStart as {
          servers: unknown[];
        };
        expect(start.servers).toHaveLength(over);
        const launch = await launchSession(db, { sessionId });
        const before = await rowOf(sessionId);
        const old = await claim(sessionId, { again: launch });
        expect(old.result.outcome).toBe("workspace_mcp_wide_unsupported");
        expect(old.asked).toEqual([]);
        expect(await rowOf(sessionId)).toEqual(before);

        const wide = await claim(sessionId, {
          again: launch,
          workspaceMcpWide: true,
        });
        expect(wide.result.outcome).toBe("claimed");
        if (wide.result.outcome === "claimed") {
          expect(wide.result.binding.workspaceMcp).toHaveLength(over);
        }
        expect(wide.asked[0]?.workspaceMcp).toHaveLength(over);
        // The egress reads the same snapshot: its connected server is there.
        expect(
          (
            await createPostgresWorkspaceMcpEgressStore(db).sessionState({
              sessionId,
              attemptId: "att_x",
              server: "tracker",
            })
          )?.available,
        ).toBe(true);
      }, 60_000);

      test("a retry by an older worker is refused the same way, before anything rotates", async () => {
        const { sessionId } = await setup({
          more: LEGACY_WORKER_MCP_SERVERS - 1,
        });
        const first = await claim(sessionId, { workspaceMcpWide: true });
        expect(first.result.outcome).toBe("claimed");
        const before = await rowOf(sessionId);
        const old = await claim(sessionId, { again: first.launch });
        expect(old.result.outcome).toBe("workspace_mcp_wide_unsupported");
        expect(old.asked).toEqual([]);
        expect(await rowOf(sessionId)).toEqual(before);
        const replayed = await claim(sessionId, {
          again: first.launch,
          workspaceMcpWide: true,
        });
        expect(replayed.result.outcome).toBe("replayed");
      }, 60_000);

      test("the count is what the claim holds: a server the agent blocks every tool of leaves it to either worker", async () => {
        const { sessionId } = await setup({
          more: LEGACY_WORKER_MCP_SERVERS - 1,
          blocked: { more0: ["read"] },
        });
        const claimed = await claim(sessionId);
        expect(claimed.result.outcome).toBe("claimed");
        if (claimed.result.outcome === "claimed") {
          expect(claimed.result.binding.workspaceMcp).toHaveLength(
            LEGACY_WORKER_MCP_SERVERS,
          );
        }
      }, 60_000);

      test("a session with as many as an older worker takes is claimed by either worker", async () => {
        for (const workspaceMcpWide of [false, true]) {
          const { sessionId } = await setup({
            more: LEGACY_WORKER_MCP_SERVERS - 2,
          });
          const claimed = await claim(sessionId, { workspaceMcpWide });
          expect(claimed.result.outcome).toBe("claimed");
          if (claimed.result.outcome === "claimed") {
            expect(claimed.result.binding.workspaceMcp).toHaveLength(
              LEGACY_WORKER_MCP_SERVERS,
            );
          }
        }
      }, 60_000);
    });

    test("a session with none on is claimed by either worker as before", async () => {
      const { sessionId } = await setup({ on: false });
      const claimed = await claim(sessionId, { workspaceMcp: false });
      expect(claimed.result.outcome).toBe("claimed");
      if (claimed.result.outcome === "claimed") {
        expect(claimed.result.binding.workspaceMcp ?? []).toEqual([]);
      }
    }, 60_000);

    test("what the agent blocks narrows a server's tools, and one with every tool blocked is left out", async () => {
      const { sessionId, releaseId, tracker } = await setup({
        blocked: { tracker: ["create"], wiki: ["read"] },
      });
      const claimed = await claim(sessionId);
      expect(claimed.result.outcome).toBe("claimed");
      if (claimed.result.outcome === "claimed") {
        expect(claimed.result.binding.workspaceMcp).toEqual([
          entry(releaseId, tracker, "tracker", ["mcp__tracker__search"]),
        ]);
      }
    }, 60_000);

    test("a server deleted or moved after the start is claimed as it started, so a checkpoint still matches", async () => {
      const { sessionId, releaseId, tracker, wiki } = await setup();
      const first = await claim(sessionId);
      expect(first.result.outcome).toBe("claimed");
      await db
        .delete(workspaceMcpServers)
        .where(eq(workspaceMcpServers.id, wiki));
      await db
        .update(workspaceMcpServers)
        .set({ url: "https://tracker-moved.example.com/mcp" })
        .where(eq(workspaceMcpServers.id, tracker));
      const expected = [
        entry(releaseId, tracker, "tracker", [
          "mcp__tracker__create",
          "mcp__tracker__search",
        ]),
        entry(releaseId, wiki, "wiki", ["mcp__wiki__read"]),
      ];
      const [session] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(await sessionWorkspaceMcpOf(db, session as never)).toEqual(
        expected,
      );
      if (first.result.outcome === "claimed") {
        expect(first.result.binding.workspaceMcp).toEqual(expected);
      }
      // Each one's egress refuses it.
      const store = createPostgresWorkspaceMcpEgressStore(db);
      for (const server of ["tracker", "wiki"]) {
        expect(
          (await store.sessionState({ sessionId, attemptId: "att_x", server }))
            ?.available,
        ).toBe(false);
      }
    }, 60_000);

    test("a snapshot from before URLs were kept takes the row's, and leaves out a server deleted since", async () => {
      const { sessionId, releaseId, tracker, wiki } = await setup();
      const [session] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const start = session?.workspaceMcpStart as {
        servers: Array<{ url?: string }>;
      };
      const unkept = {
        servers: start.servers.map(({ url: _url, ...server }) => server),
      };
      await db
        .update(sessions)
        .set({ workspaceMcpStart: unkept })
        .where(eq(sessions.id, sessionId));
      await db
        .delete(workspaceMcpServers)
        .where(eq(workspaceMcpServers.id, wiki));
      expect(
        await sessionWorkspaceMcpOf(db, {
          agentReleaseId: releaseId,
          workspaceId: session?.workspaceId ?? null,
          workspaceMcpStart: unkept,
        }),
      ).toEqual([
        entry(releaseId, tracker, "tracker", [
          "mcp__tracker__create",
          "mcp__tracker__search",
        ]),
      ]);
      // The row's URL is the one checked.
      expect(
        (
          await createPostgresWorkspaceMcpEgressStore(db).sessionState({
            sessionId,
            attemptId: "att_x",
            server: "tracker",
          })
        )?.available,
      ).toBe(true);
    }, 60_000);
  });

  describe("the egress store", () => {
    const store = () => createPostgresWorkspaceMcpEgressStore(db);
    const stateOf = (sessionId: string, server: string) =>
      store().sessionState({ sessionId, attemptId: "att_x", server });

    test("a server the session started with is read as it is now", async () => {
      const { sessionId, workspaceId, agentId, releaseId, tracker, wiki } =
        await setup();
      expect(await stateOf(sessionId, "tracker")).toMatchObject({
        ownerId: workspaceId,
        workspaceId,
        agentId,
        releaseId,
        serverId: tracker,
        available: true,
        url: "https://tracker.example.com/mcp",
        // A row from before says no network.
        network: null,
        connection: { state: "active", generation: 2 },
        // Sorted, as the claim's are.
        tools: ["mcp__tracker__create", "mcp__tracker__search"],
      });
      expect(await stateOf(sessionId, "wiki")).toMatchObject({
        serverId: wiki,
        available: true,
        connection: { state: "none", generation: 0 },
      });
      // Not in the snapshot: left to the other decisions.
      expect(await stateOf(sessionId, "github")).toBeNull();
      expect(await stateOf(randomUUID(), "tracker")).toBeNull();
      await db
        .update(workspaceMcpServers)
        .set({ network: "private" })
        .where(eq(workspaceMcpServers.id, tracker));
      expect((await stateOf(sessionId, "tracker"))?.network).toBe("private");
    });

    test("a server turned off, a reauth, a narrowed tool list and a delete each show at once", async () => {
      const { sessionId, workspaceId, agentId, tracker } = await setup();
      await db
        .update(workspaceMcpServers)
        .set({ tools: [{ name: "search", description: null }] })
        .where(eq(workspaceMcpServers.id, tracker));
      expect((await stateOf(sessionId, "tracker"))?.tools).toEqual([
        "mcp__tracker__search",
      ]);
      // A tool the server adds later is not the session's.
      await db
        .update(workspaceMcpServers)
        .set({
          tools: [
            { name: "search", description: null },
            { name: "create", description: null },
            { name: "drop", description: null },
          ],
        })
        .where(eq(workspaceMcpServers.id, tracker));
      expect((await stateOf(sessionId, "tracker"))?.tools).toEqual([
        "mcp__tracker__create",
        "mcp__tracker__search",
      ]);

      await db
        .update(workspaceMcpConnections)
        .set({ state: "needs_reauth", reauthReason: "invalid_grant" })
        .where(eq(workspaceMcpConnections.serverId, tracker));
      expect((await stateOf(sessionId, "tracker"))?.connection).toEqual({
        state: "needs_reauth",
        generation: 2,
      });

      await db.insert(agentMcpServerSettings).values({
        agentId,
        workspaceId,
        serverId: tracker,
        state: "off",
        stateAt: new Date(),
      });
      expect((await stateOf(sessionId, "tracker"))?.available).toBe(false);

      await db
        .delete(workspaceMcpServers)
        .where(eq(workspaceMcpServers.id, tracker));
      expect(await stateOf(sessionId, "tracker")).toMatchObject({
        available: false,
        url: null,
        connection: null,
      });
    });

    test("a server renamed since the start is not the one the session named", async () => {
      const { sessionId, tracker } = await setup();
      await db
        .update(workspaceMcpServers)
        .set({ name: "tracker2" })
        .where(eq(workspaceMcpServers.id, tracker));
      expect((await stateOf(sessionId, "tracker"))?.available).toBe(false);
      expect(await stateOf(sessionId, "tracker2")).toBeNull();
    });

    test("a server moved to another URL since the start is not the one the session named", async () => {
      const { sessionId, tracker } = await setup();
      await db
        .update(workspaceMcpServers)
        .set({ url: "https://tracker-moved.example.com/mcp" })
        .where(eq(workspaceMcpServers.id, tracker));
      expect((await stateOf(sessionId, "tracker"))?.available).toBe(false);
    });

    test("a tool the agent blocks is taken out", async () => {
      const { sessionId } = await setup({ blocked: { tracker: ["create"] } });
      expect((await stateOf(sessionId, "tracker"))?.tools).toEqual([
        "mcp__tracker__search",
      ]);
    });

    test("a refusal is written once as a call_mcp receipt", async () => {
      const { sessionId, workspaceId, agentId, releaseId, tracker } =
        await setup();
      const record = {
        id: randomUUID(),
        ownerId: workspaceId,
        sessionId,
        turnId: null,
        status: "failed" as const,
        code: "CREDENTIAL_UNBOUND" as const,
        message: "The workspace MCP server needs to be connected again",
        actor: null,
        result: {
          attempt_id: "att_x",
          agent_id: agentId,
          release_id: releaseId,
          server_id: "tracker",
          workspace_server_id: tracker,
          connection_generation: 2,
          reason: "oauth_needs_reauth" as const,
        },
      };
      await store().recordRefusal(record);
      await store().recordRefusal(record);
      const rows = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, record.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        operation: "call_mcp",
        status: "failed",
        result: record.result,
        error: { code: "CREDENTIAL_UNBOUND" },
      });
    });

    test("a server's own 401 or 403 is one failed call_mcp receipt, outside the turn's cap and the calls that order servers", async () => {
      const { sessionId, workspaceId, agentId, releaseId, tracker } =
        await setup();
      const attemptId = randomUUID();
      const serverRefusal = (status: 401 | 403) => ({
        id: randomUUID(),
        ownerId: workspaceId,
        sessionId,
        turnId: "1",
        status: "failed" as const,
        code: "CREDENTIAL_UNBOUND" as const,
        message: "The MCP server did not accept the credential sent for it",
        actor: null,
        result: {
          attempt_id: attemptId,
          agent_id: agentId,
          release_id: releaseId,
          server_id: "tracker",
          workspace_server_id: tracker,
          connection_generation: 2,
          method: "tools/call",
          tool: "create",
          upstream_status: status,
          reason:
            status === 401
              ? ("mcp_server_unauthorized" as const)
              : ("mcp_server_forbidden" as const),
        },
      });
      const refused = [serverRefusal(401), serverRefusal(403)];
      for (const record of [...refused, ...refused]) {
        await store().recordRefusal(record);
      }
      const rows = await db
        .select()
        .from(receipts)
        .where(
          inArray(
            receipts.id,
            refused.map((record) => record.id),
          ),
        );
      // jsonb keeps its keys in its own order, so the rows are put in order by
      // the status they name, not by their text.
      const statusOf = (entry: { result: unknown }) =>
        (entry.result as { upstream_status: number }).upstream_status;
      const byStatus = (a: { result: unknown }, b: { result: unknown }) =>
        statusOf(a) - statusOf(b);
      expect(
        rows
          .map((row) => ({
            operation: row.operation,
            status: row.status,
            error: row.error,
            result: row.result,
          }))
          .sort(byStatus),
      ).toEqual(
        refused
          .map((record) => ({
            operation: "call_mcp",
            status: "failed" as const,
            error: { code: "CREDENTIAL_UNBOUND", message: record.message },
            // With no account named, all there is to tell is that it failed.
            result: {
              ...record.result,
              told: { server: "tracker", reason: "unavailable" },
            },
          }))
          .sort(byStatus),
      );
      // A cap of one in the same turn: the server's refusals take none of it.
      const own = {
        id: randomUUID(),
        ownerId: workspaceId,
        sessionId,
        turnId: "1",
        status: "failed" as const,
        code: "FORBIDDEN" as const,
        actor: null,
        message: "The workspace does not allow this MCP tool",
        result: {
          attempt_id: attemptId,
          agent_id: agentId,
          release_id: releaseId,
          server_id: "tracker",
          reason: "tool_not_allowed" as const,
          tool: "delete",
        },
      };
      const cap = {
        limit: 1,
        summary: {
          ...own,
          id: randomUUID(),
          message: "More MCP refusals in this turn",
          result: { ...own.result, reason: "more_refusals" as const },
        },
      };
      expect(await store().recordRefusal(own, cap)).toBe(own.id);
      // Not a call the agent made of the server.
      expect(
        await lastWorkspaceMcpCalls(db, {
          workspaceId,
          agentId,
          serverIds: [tracker],
        }),
      ).toEqual(new Map());
    });

    test("past the turn's cap, each new refusal is named by one summary receipt; one written before keeps its own", async () => {
      const { sessionId, workspaceId, agentId, releaseId } = await setup();
      const base = {
        ownerId: workspaceId,
        sessionId,
        turnId: "1",
        status: "failed" as const,
        code: "FORBIDDEN" as const,
        actor: null,
      };
      const named = (attempt: string) => ({
        attempt_id: attempt,
        agent_id: agentId,
        release_id: releaseId,
        server_id: "tracker",
      });
      const refusal = (attempt: string, tool: string) => ({
        ...base,
        id: randomUUID(),
        message: "The workspace does not allow this MCP tool",
        result: {
          ...named(attempt),
          reason: "tool_not_allowed" as const,
          tool,
        },
      });
      const capOf = (attempt: string, turnId = "1") => ({
        limit: 50,
        summary: {
          ...base,
          turnId,
          id: randomUUID(),
          message: "More MCP refusals in this turn",
          result: { ...named(attempt), reason: "more_refusals" as const },
        },
      });
      const cap = capOf("att_cap");
      const refusals = Array.from({ length: 52 }, (_, i) =>
        refusal("att_cap", `nope_${i}`),
      );
      const names: unknown[] = [];
      for (const record of refusals) {
        names.push(await store().recordRefusal(record, cap));
      }
      expect(names.slice(0, 50)).toEqual(
        refusals.slice(0, 50).map((record) => record.id),
      );
      expect(names.slice(50)).toEqual([cap.summary.id, cap.summary.id]);
      // A refusal asked again keeps the receipt it has.
      const again = refusals[3];
      if (again === undefined) throw new Error("no fourth refusal");
      expect(await store().recordRefusal(again, cap)).toBe(again.id);
      const rows = await db
        .select()
        .from(receipts)
        .where(
          inArray(receipts.id, [
            ...refusals.map((record) => record.id),
            cap.summary.id,
          ]),
        );
      expect(rows).toHaveLength(51);
      expect(rows.find((row) => row.id === cap.summary.id)).toMatchObject({
        operation: "call_mcp",
        status: "failed",
        result: cap.summary.result,
        error: { code: "FORBIDDEN" },
      });
      // Another turn of the attempt starts with none.
      const next = { ...refusal("att_cap", "nope_0"), turnId: "2" };
      expect(await store().recordRefusal(next, capOf("att_cap", "2"))).toBe(
        next.id,
      );

      // Refusals racing at the cap: exactly the cap get their own receipt.
      const racing = capOf("att_race");
      for (let i = 0; i < 45; i++) {
        await store().recordRefusal(refusal("att_race", `a_${i}`), racing);
      }
      const burst = Array.from({ length: 10 }, (_, i) =>
        refusal("att_race", `b_${i}`),
      );
      const raced = await Promise.all(
        burst.map((record) => store().recordRefusal(record, racing)),
      );
      expect(raced.filter((id) => id === racing.summary.id)).toHaveLength(5);
    });

    test("a call is written as an accepted call_mcp receipt only while its connection is at the generation named", async () => {
      const { sessionId, workspaceId, agentId, releaseId, tracker } =
        await setup();
      const { attemptId } = await claim(sessionId);
      const record = (generation: number) => ({
        id: randomUUID(),
        ownerId: workspaceId,
        sessionId,
        turnId: null,
        actor: null,
        result: {
          attempt_id: attemptId,
          agent_id: agentId,
          release_id: releaseId,
          server_id: "tracker",
          workspace_server_id: tracker,
          connection_generation: generation,
          connection_owner: "workspace" as const,
          connection_auth_kind: "bearer" as const,
          tool: "search",
          place: ["web"],
        },
      });
      const sent = record(2);
      expect(await store().recordCall(sent)).toBe("recorded");
      const [row] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, sent.id));
      expect(row).toMatchObject({
        operation: "call_mcp",
        status: "accepted",
        result: sent.result,
        error: null,
      });

      // Reconnected: generation 3 now; a call read under 2 names nothing.
      await db
        .update(workspaceMcpConnections)
        .set({ generation: 3 })
        .where(eq(workspaceMcpConnections.serverId, tracker));
      const stale = record(2);
      expect(await store().recordCall(stale)).toBe("reconnected");
      expect(
        await db.select().from(receipts).where(eq(receipts.id, stale.id)),
      ).toEqual([]);
      // Disconnected at the same generation: not active, nothing written.
      await db
        .update(workspaceMcpConnections)
        .set({ state: "none" })
        .where(eq(workspaceMcpConnections.serverId, tracker));
      expect(await store().recordCall(record(3))).toBe("reconnected");
    });

    test("a call of an attempt fenced out since it was judged writes nothing, whatever its connection", async () => {
      const { sessionId, workspaceId, agentId, releaseId, tracker } =
        await setup();
      const { attemptId } = await claim(sessionId);
      // What every fence does to the session: a new epoch.
      await db
        .update(sessions)
        .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
        .where(eq(sessions.id, sessionId));
      const sent = {
        id: randomUUID(),
        ownerId: workspaceId,
        sessionId,
        turnId: null,
        actor: null,
        result: {
          attempt_id: attemptId,
          agent_id: agentId,
          release_id: releaseId,
          server_id: "tracker",
          workspace_server_id: tracker,
          connection_generation: 2,
          connection_owner: "workspace" as const,
          connection_auth_kind: "bearer" as const,
          tool: "search",
          place: ["web"],
        },
      };
      expect(await store().recordCall(sent)).toBe("fenced");
      expect(
        await db.select().from(receipts).where(eq(receipts.id, sent.id)),
      ).toEqual([]);
    });

    describe("where the session's answers land, and who asked for the running turn", () => {
      async function slackOf(workspaceId: string, agentId: string) {
        const installationId = randomUUID();
        await pool.query(
          "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, 'T1')",
          [installationId, workspaceId, `A${installationId.slice(0, 8)}`],
        );
        const binding = async (
          kind: "public_channel" | "private_channel" | "dm",
          channel: string | null,
          sharing: { shared: boolean; at: Date | null },
        ) => {
          const id = randomUUID();
          await pool.query(
            `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
             external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status,
             external_shared, external_shared_at)
           VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', '{}', 'full', 'ready', $7, $8)`,
            [
              id,
              workspaceId,
              agentId,
              installationId,
              channel,
              kind,
              sharing.shared,
              sharing.at,
            ],
          );
          return id;
        };
        let thread = 0;
        const link = async (
          sessionId: string,
          releaseId: string,
          bindingId: string,
          channel: string,
          revoked = false,
        ) => {
          thread += 1;
          const ts = `${1000 + thread}.000100`;
          // A session has one open link at a time; the earlier ones closed
          // still count where its answers went.
          await pool.query(
            "UPDATE session_links SET closed_at = now(), closed_reason = 'completed' WHERE session_id = $1 AND closed_at IS NULL",
            [sessionId],
          );
          await pool.query(
            `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id,
             surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id,
             release_id, revoked_at)
           VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11)`,
            [
              randomUUID(),
              workspaceId,
              sessionId,
              installationId,
              bindingId,
              `${channel}:${ts}`,
              channel,
              ts,
              agentId,
              releaseId,
              revoked ? new Date() : null,
            ],
          );
        };
        return { installationId, binding, link };
      }
      const told = { shared: false, at: new Date() };
      const placeOf = (of: { sessionId: string }) =>
        createPostgresSessionToolsStore(db).placeOf(of);

      test("a routine's turn in a person's thread is recorded as the routine's installation, naming its run", async () => {
        const { sessionId, workspaceId, agentId, releaseId, tracker } =
          await setup();
        const slack = await slackOf(workspaceId, agentId);
        await slack.link(
          sessionId,
          releaseId,
          await slack.binding("public_channel", "C1", told),
          "C1",
        );
        const starter = randomUUID();
        await db.insert(users).values({
          id: starter,
          email: `${starter}@example.invalid`,
          displayName: "starter",
        });
        await db
          .update(sessions)
          .set({ createdByUserId: starter })
          .where(eq(sessions.id, sessionId));
        const routines = createPostgresRoutineStore(db);
        const routine = await routines.create(
          routineInput({
            workspaceId,
            agentId,
            installationId: slack.installationId,
            sessionId,
          }),
        );
        const ran = await routines.claim(
          () => ({
            start: Date.now(),
            skipped: null,
            nextRunAt: Date.now() + 86_400_000,
          }),
          { routineId: routine.id },
        );
        if (ran?.run == null) throw new Error("no run");
        await routines.attachRunSession(ran.run.id, {
          sessionId,
          sessionTokensAtStart: 0,
          turnSequence: 1,
          noticeTs: null,
        });
        const { attemptId } = await claim(sessionId);
        await db
          .update(turns)
          .set({
            status: "running",
            attemptId,
            startedAt: new Date(),
            requesterKind: "routine",
            requesterId: routine.id,
          })
          .where(eq(turns.sessionId, sessionId));
        const read = await store().sessionState({
          sessionId,
          attemptId,
          server: "tracker",
        });
        if (read === null) throw new Error("no state");
        const id = randomUUID();
        expect(
          await store().recordCall({
            id,
            ownerId: workspaceId,
            sessionId,
            turnId: read.turnId,
            actor: read.actor,
            result: {
              attempt_id: attemptId,
              agent_id: agentId,
              release_id: releaseId,
              server_id: "tracker",
              workspace_server_id: tracker,
              connection_generation: 2,
              connection_owner: "workspace",
              connection_auth_kind: "bearer",
              tool: "search",
              place: read.answersIn,
              ...read.routine,
            },
          }),
        ).toBe("recorded");
        const [row] = await db
          .select()
          .from(receipts)
          .where(eq(receipts.id, id));
        expect(row).toMatchObject({
          actor: {
            principal: { kind: "installation", id: slack.installationId },
            actor_user_id: null,
            agent_id: agentId,
          },
          result: { routine_id: routine.id, routine_run_id: ran.run.id },
        });
      }, 60_000);

      test("a web or API session may use connected tools; a linked thread takes its channel's last word from Slack", async () => {
        const { sessionId, workspaceId, agentId, releaseId } = await setup();
        expect(await placeOf({ sessionId })).toBe("open");
        const slack = await slackOf(workspaceId, agentId);
        const internal = await slack.binding("public_channel", "C1", told);
        await slack.link(sessionId, releaseId, internal, "C1");
        expect(await placeOf({ sessionId })).toBe("open");
        // A DM is internal though Slack is never asked of it.
        const dm = await slack.binding("dm", null, { shared: false, at: null });
        await slack.link(sessionId, releaseId, dm, "D1");
        expect(await placeOf({ sessionId })).toBe("open");
        // A channel never told is unconfirmed; one shared outward wins.
        const untold = await slack.binding("private_channel", "G1", {
          shared: false,
          at: null,
        });
        await slack.link(sessionId, releaseId, untold, "G1");
        expect(await placeOf({ sessionId })).toBe("unconfirmed");
        const shared = await slack.binding("public_channel", "C2", {
          shared: true,
          at: new Date(),
        });
        await slack.link(sessionId, releaseId, shared, "C2");
        expect(await placeOf({ sessionId })).toBe("workspace_off");
      });

      test("a detached thread's channel still counts, and a shared channel told unshared later is internal again", async () => {
        const { sessionId, workspaceId, agentId, releaseId } = await setup();
        const slack = await slackOf(workspaceId, agentId);
        const shared = await slack.binding("public_channel", "C3", {
          shared: true,
          at: new Date(),
        });
        await slack.link(sessionId, releaseId, shared, "C3", true);
        expect(await placeOf({ sessionId })).toBe("workspace_off");
        await pool.query(
          "UPDATE surface_bindings SET external_shared = false, external_shared_at = now() WHERE id = $1",
          [shared],
        );
        expect(await placeOf({ sessionId })).toBe("open");
      });

      test("a channel told not shared is asked again: shared since with no event, or Slack not answering, it is no longer internal", async () => {
        const { sessionId, workspaceId, agentId, releaseId } = await setup();
        const slack = await slackOf(workspaceId, agentId);
        const bindings = createPostgresSurfaceBindingStore(db);
        const at = (secondsAgo: number) =>
          new Date(Date.now() - secondsAgo * 1000);
        const channel = await slack.binding("public_channel", "C5", {
          shared: false,
          at: at(60),
        });
        await slack.link(sessionId, releaseId, channel, "C5");
        expect(await placeOf({ sessionId })).toBe("open");
        // An ask Slack did not answer: what was told before it is not known now.
        await bindings.unconfirmExternalShared(agentId, "C5", at(50));
        expect(await placeOf({ sessionId })).toBe("unconfirmed");
        expect(
          await bindings.recordExternalShared(agentId, "C5", false, at(40)),
        ).toBe("internal");
        expect(await placeOf({ sessionId })).toBe("open");
        // An answer newer than the ask that failed stays.
        await bindings.unconfirmExternalShared(agentId, "C5", at(45));
        expect(await placeOf({ sessionId })).toBe("open");
        // The next input's ask finds it shared, no channel_shared having come.
        expect(
          await bindings.recordExternalShared(agentId, "C5", true, at(30)),
        ).toBe("external");
        expect(await placeOf({ sessionId })).toBe("workspace_off");
        // A failed ask never undoes a share.
        await bindings.unconfirmExternalShared(agentId, "C5", at(0));
        expect(await placeOf({ sessionId })).toBe("workspace_off");
      });

      test("a channel told not shared longer ago than that word holds is stale until asked again; a share stays a share; the channels to ask are the session's own", async () => {
        const { sessionId, workspaceId, agentId, releaseId } = await setup();
        const slack = await slackOf(workspaceId, agentId);
        const bindings = createPostgresSurfaceBindingStore(db);
        const old = new Date(
          Date.now() - SLACK_CHANNEL_INTERNAL_FRESH_MS - 60_000,
        );
        const channel = await slack.binding("public_channel", "C6", {
          shared: false,
          at: old,
        });
        await slack.link(sessionId, releaseId, channel, "C6");
        expect(await placeOf({ sessionId })).toBe("stale");
        expect(
          (await createPostgresSessionPlaceChannels(db)({ sessionId })).map(
            (row) => [row.workspaceId, row.agentId, row.channelId],
          ),
        ).toEqual([[workspaceId, agentId, "C6"]]);
        // Asked again on a turn: still not shared.
        expect(
          await bindings.recordExternalShared(agentId, "C6", false, new Date()),
        ).toBe("internal");
        expect(await placeOf({ sessionId })).toBe("open");
        // A share told long ago is still a share.
        const other = await setup();
        const otherSlack = await slackOf(other.workspaceId, other.agentId);
        const shared = await otherSlack.binding("public_channel", "C7", {
          shared: true,
          at: old,
        });
        await otherSlack.link(other.sessionId, other.releaseId, shared, "C7");
        expect(await placeOf({ sessionId: other.sessionId })).toBe(
          "workspace_off",
        );
      });

      test("a parent conversation's channel counts through the agent's binding of it, and is unconfirmed without one", async () => {
        const { sessionId, workspaceId, agentId } = await setup();
        const slack = await slackOf(workspaceId, agentId);
        await pool.query(
          "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, 'T1', 'C9')",
          [randomUUID(), workspaceId],
        );
        const conversationId = randomUUID();
        await db.insert(conversations).values({
          id: conversationId,
          workspaceId,
          agentId,
          kind: "channel",
          teamId: "T1",
          channelId: "C9",
        });
        await db
          .update(sessions)
          .set({ parentConversationId: conversationId })
          .where(eq(sessions.id, sessionId));
        expect(await placeOf({ sessionId })).toBe("unconfirmed");
        // A session about to be made under it asks about the same channel.
        const unmade = () =>
          createPostgresSessionPlaceChannels(db)({
            agentId,
            parentConversationId: conversationId,
          }).then((rows) => rows.map((row) => row.channelId));
        expect(await unmade()).toEqual([]);
        await slack.binding("public_channel", "C9", {
          shared: true,
          at: new Date(),
        });
        expect(await placeOf({ sessionId })).toBe("workspace_off");
        expect(await unmade()).toEqual(["C9"]);
      });

      test("the running turn's Slack requester is read as the turn kept it", async () => {
        const { sessionId } = await setup();
        const running = (auth: unknown) =>
          db
            .update(turns)
            .set({
              status: "running",
              attemptId: "att_x",
              startedAt: new Date(),
              requesterAuth: auth,
            })
            .where(eq(turns.sessionId, sessionId));
        const kindOf = async () =>
          (await stateOf(sessionId, "tracker"))?.requesterSlackKind;
        // Between turns there is no requester.
        expect(await kindOf()).toBeNull();
        const slackLink = {
          method: "slack_link",
          installation_id: randomUUID(),
          linked_account_id: randomUUID(),
          linked_account_revision: 1,
        };
        await running({ ...slackLink, slack_user_kind: "guest" });
        expect(await kindOf()).toBe("guest");
        await running({ ...slackLink, slack_user_kind: "member" });
        expect(await kindOf()).toBe("member");
        // A turn from before the kind was kept.
        await running(slackLink);
        expect(await kindOf()).toBe("unknown");
        // A push decision answers for the turn it follows.
        await running({
          method: "push_decision",
          push_request_id: randomUUID(),
          decision: "approve",
          root: {
            requester_kind: "user",
            requester_id: randomUUID(),
            requester_auth: { ...slackLink, slack_user_kind: "guest" },
            via: [],
          },
        });
        expect(await kindOf()).toBe("guest");
        // One that names no turn to follow, or a turn that kept no
        // requester, is not known to be anyone's: refused, not allowed.
        const push = {
          method: "push_decision",
          push_request_id: randomUUID(),
          decision: "approve",
        };
        await running(push);
        expect(await kindOf()).toBe("unknown");
        await running({
          ...push,
          root: {
            requester_kind: null,
            requester_id: null,
            requester_auth: null,
            via: [],
          },
        });
        expect(await kindOf()).toBe("unknown");
        // A console login is no Slack person.
        await running({ method: "web_session", web_session_id: randomUUID() });
        expect(await kindOf()).toBeNull();
      });
    });
  });
});
