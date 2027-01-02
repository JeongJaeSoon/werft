import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  effectiveGitHubPolicy,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type RuntimeConfig,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_WORKER_GONE_REASON,
  type WorkerCapabilities,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  egressClientAddressOf,
  guestUse,
  switchedOff,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentGitHubSettingsOf } from "../github/index.ts";
import { createPostgresGitHubMcpStore } from "../github/mcp-egress.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import * as schema from "../schema.ts";
import { toldPerson } from "../testing/asking-session.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  finalizeTurn,
  finishTurn,
  type TestWorker,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { allowGuests } from "../testing/linked-slack.ts";
import { idOf, person } from "../testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  releaseMoves,
  sendInput,
} from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { NEW_WORKER_LINE } from "./cut-off-input.ts";
import { markCutTurnRetrySince } from "./cut-turn-retry-since.ts";
import { START_FRESH_REASON } from "./status-sets.ts";

/**
 * A session takes again, at each turn boundary, what a session started then
 * would take of its agent's workspace MCP servers, GitHub settings and caller
 * limits: a right given since reaches the session's next turn and never the
 * turn its worker is running, and a right taken away is refused at once, as
 * before, and leaves the lists at the next turn.
 */

const DRAINING = { input: null, draining: true };
const CARRIES: WorkerCapabilities = { workspace_mcp: true };
const CHANNEL = "C0LIMITED";
const WIKI_TOOLS = ["mcp__wiki__read", "mcp__wiki__search"];

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL],
      repositories: {},
      settings_generation: Number.MAX_SAFE_INTEGER,
    }),
  );
});

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

/**
 * A workspace owner's session of an agent of the workspace, with no
 * repository: caller limits and workspace servers are a workspace's.
 */
async function sessionOfWorkspace(
  options: {
    before?: (agent: {
      workspaceId: string;
      agentId: string;
    }) => Promise<unknown>;
    github?: true;
  } = {},
) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { agentId } = await releaseAgent(db, releaseId);
  // Without its usage row an agent reads as having no caller limits.
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId })
    .onConflictDoNothing();
  await options.before?.({ workspaceId, agentId });
  const by = await person(db, workspaceId, "owner");
  const sessionId = await queuedSession(db, {
    principal: by,
    agentReleaseId: releaseId,
    repository: "none",
    ...(options.github
      ? {
          githubPolicySource: "agent" as const,
          captureGitHubPolicyStart: true as const,
        }
      : {}),
  });
  const send = (message: string, as: Caller = by) =>
    sendInput(db, as, sessionId, message);
  return { workspaceId, agentId, releaseId, sessionId, send, by };
}

type Scene = Awaited<ReturnType<typeof sessionOfWorkspace>>;

/** A server registered on the workspace now, on for every agent of it. */
async function register(
  agent: { workspaceId: string },
  name = "wiki",
): Promise<string> {
  const id = randomUUID();
  await db.insert(schema.workspaceMcpServers).values({
    id,
    workspaceId: agent.workspaceId,
    name,
    url: `https://${name}.example.invalid/mcp`,
    authKind: "none",
    toolDefault: "allow_all",
    tools: [
      { name: "read", description: null },
      { name: "search", description: null },
    ],
  });
  await db.insert(schema.workspaceMcpConnections).values({
    serverId: id,
    subject: "workspace",
    state: "active",
    connectedAt: new Date(),
  });
  return id;
}

/** A caller limit rule of the agent, as an owner's save writes it. */
async function limit(
  agent: { workspaceId: string; agentId: string },
  rule: Partial<typeof schema.agentCallerLimits.$inferInsert>,
): Promise<string> {
  const id = randomUUID();
  await db.insert(schema.agentCallerLimits).values({
    id,
    agentId: agent.agentId,
    workspaceId: agent.workspaceId,
    targetKind: "workspace",
    ...rule,
  });
  return id;
}

/** The turn of `sequence` came from the Slack channel a limit names. */
async function fromChannel(sessionId: string, sequence: number) {
  await db
    .update(schema.turns)
    .set({ callerChannel: CHANNEL })
    .where(
      and(
        eq(schema.turns.sessionId, sessionId),
        eq(schema.turns.sequence, sequence),
      ),
    );
}

const claim = (sessionId: string) =>
  claimLaunch(db, gateway, sessionId, CARRIES);
const poll = (worker: TestWorker) =>
  gateway.nextInput(worker.principal, worker.scope);
const finish = (worker: TestWorker, turnId: string) =>
  finishTurn(gateway, worker, turnId);

/** What the session holds of its start, and what it could not take. */
async function held(sessionId: string) {
  const [row] = await db
    .select({
      workspaceMcp: schema.sessions.workspaceMcpStart,
      github: schema.sessions.githubPolicyStart,
      callerLimit: schema.sessions.callerLimit,
      callerLimitDigest: schema.sessions.callerLimitDigest,
      unapplied: schema.sessions.releaseUnappliedId,
      reason: schema.sessions.releaseUnappliedReason,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

/** The names of the workspace servers the session's start holds. */
const serversHeld = async (sessionId: string) =>
  (
    ((await held(sessionId)).workspaceMcp as {
      servers: { name: string }[];
    } | null) ?? { servers: [] }
  ).servers.map(({ name }) => name);

/** The stream's record of each move, with the attempt it sent away. */
const moves = async (sessionId: string) =>
  (await releaseMoves(db, sessionId)).map(
    ({ payload: { from, to }, attemptId }) => ({ from, to, attemptId }),
  );

/** What the egress answers the attempt for a call to the server, as it stands. */
const egressOf = (scene: Scene, attemptId: string, server = "wiki") =>
  createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId: scene.sessionId,
    attemptId,
    server,
  });

const serverNames = (config: RuntimeConfig) =>
  (config.mcp_servers ?? []).map(({ name }) => name);

describe("a workspace server turned on while the session's worker runs a turn", () => {
  test("is no server of that turn; the worker's next poll takes it into the session's start and sends the worker away, and the next claim runs the waiting turn with it", async () => {
    const scene = await sessionOfWorkspace();
    const first = await claim(scene.sessionId);
    const turn = await poll(first.worker);
    await register(scene);

    // The running turn reaches no server it did not start with.
    expect(await egressOf(scene, first.claimed.attempt_id)).toBeNull();
    expect((await held(scene.sessionId)).workspaceMcp).toBeNull();
    await finish(first.worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
    expect(await moves(scene.sessionId)).toEqual([
      {
        from: scene.releaseId,
        to: scene.releaseId,
        attemptId: first.claimed.attempt_id,
      },
    ]);

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(scene.sessionId);
    expect(serverNames(second.claimed.runtime_config)).toEqual(["wiki"]);
    expect(second.claimed.runtime_config.tools).toEqual(
      expect.arrayContaining(WIKI_TOOLS),
    );
    expect((await poll(second.worker)).input?.message).toBe(
      `${NEW_WORKER_LINE}\n\nsecond input`,
    );
    expect((await egressOf(scene, second.claimed.attempt_id))?.available).toBe(
      true,
    );
    // The first turn's checkpoint was made with no server: its config is
    // offered as it ran.
    const ran = first.claimed.runtime_config;
    expect(second.claimed.restore_runtime_configs).toContainEqual({
      ...ran,
      provider: {
        ...ran.provider,
        auth: second.claimed.runtime_config.provider.auth,
      },
    });
  });

  test("is no server of the turn a worker holds when it asks again, the turn handed again", async () => {
    const scene = await sessionOfWorkspace();
    const { worker } = await claim(scene.sessionId);
    const turn = await poll(worker);
    await register(scene);

    expect((await poll(worker)).input?.turn_id).toBe(turn.input?.turn_id);
    expect((await held(scene.sessionId)).workspaceMcp).toBeNull();
    expect(await moves(scene.sessionId)).toEqual([]);
  });
});

describe("a workspace server turned off for the agent while the session's worker runs a turn", () => {
  test("is refused to that turn at its next call, and leaves the session's start and its next claim at the next turn", async () => {
    let serverId = "";
    const scene = await sessionOfWorkspace({
      before: async (agent) => {
        serverId = await register(agent);
      },
    });
    const first = await claim(scene.sessionId);
    expect(serverNames(first.claimed.runtime_config)).toEqual(["wiki"]);
    const turn = await poll(first.worker);
    await db.insert(schema.agentMcpServerSettings).values({
      agentId: scene.agentId,
      workspaceId: scene.workspaceId,
      serverId,
      state: "off",
      stateAt: new Date(),
    });

    expect((await egressOf(scene, first.claimed.attempt_id))?.available).toBe(
      false,
    );
    await finish(first.worker, turn.input?.turn_id ?? "");
    await scene.send("second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect((await held(scene.sessionId)).workspaceMcp).toBeNull();

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(scene.sessionId);
    expect(second.claimed.runtime_config.mcp_servers).toBeUndefined();
    expect(await egressOf(scene, second.claimed.attempt_id)).toBeNull();
  });
});

describe("a workspace server only the agent's own account is connected to", () => {
  /** A session of the team's, its starter inside the agent. */
  async function ownAccountScene() {
    let serverId = "";
    const scene = await sessionOfWorkspace({
      before: async (agent) => {
        serverId = await register(agent);
        await db
          .update(schema.workspaceMcpServers)
          .set({ toolDefault: "read_only" })
          .where(eq(schema.workspaceMcpServers.id, serverId));
        await db
          .update(schema.workspaceMcpConnections)
          .set({
            subject: `agent:${agent.agentId}`,
            authKind: "bearer",
            toolList: {
              tools: [
                { name: "merge", description: null, readOnly: true },
                { name: "drop", description: null, readOnly: false },
              ],
              skipped: 0,
              unlistable: null,
              incomplete: null,
              generation: 0,
              readAt: new Date().toISOString(),
            },
          })
          .where(eq(schema.workspaceMcpConnections.serverId, serverId));
      },
    });
    await joinFixtureTeam(db, scene.workspaceId, idOf(scene.by));
    const disconnect = () =>
      db
        .update(schema.workspaceMcpConnections)
        .set({ state: "none" })
        .where(eq(schema.workspaceMcpConnections.serverId, serverId));
    return { ...scene, disconnect };
  }

  test("comes with that account's tools from the session's first claim on, which the session's record does not name a change", async () => {
    const scene = await ownAccountScene();
    const { worker, claimed } = await claim(scene.sessionId);
    expect(serverNames(claimed.runtime_config)).toEqual(["wiki"]);
    expect(claimed.runtime_config.tools).toContain("mcp__wiki__merge");
    expect(claimed.runtime_config.tools).not.toContain("mcp__wiki__drop");
    expect(claimed.runtime_config.tools).not.toContain("mcp__wiki__read");
    expect((await poll(worker)).input).toBeDefined();
    expect(await moves(scene.sessionId)).toEqual([]);
  });

  test("a preview is given them at its first claim, and keeps them", async () => {
    const scene = await ownAccountScene();
    await db
      .update(schema.sessions)
      .set({ preview: true })
      .where(eq(schema.sessions.id, scene.sessionId));
    const { worker, claimed } = await claim(scene.sessionId);
    expect(claimed.runtime_config.tools).toContain("mcp__wiki__merge");
    const turn = await poll(worker);
    await scene.disconnect();
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");
    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
  });

  test("disconnected while a turn runs, is refused to it at its next call and leaves the lists at the next turn, recorded as a change of tools", async () => {
    const scene = await ownAccountScene();
    const first = await claim(scene.sessionId);
    const turn = await poll(first.worker);
    const connection = async () =>
      (await egressOf(scene, first.claimed.attempt_id))?.agentConnection;
    expect(await connection()).toMatchObject({ tools: ["mcp__wiki__merge"] });
    await scene.disconnect();

    expect(await connection()).toBeNull();
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
    await finish(first.worker, turn.input?.turn_id ?? "");
    await scene.send("second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await serversHeld(scene.sessionId)).toEqual([]);
    expect(
      (await releaseMoves(db, scene.sessionId)).map(({ payload }) => payload),
    ).toMatchObject([{ only: "mcp" }]);

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(scene.sessionId);
    expect(second.claimed.runtime_config.mcp_servers).toBeUndefined();
  });

  describe("in a session that may not use it", () => {
    const TOLD: WorkerCapabilities = {
      ...CARRIES,
      workspace_mcp_agent_account_off: true,
    };

    async function offScene() {
      const scene = await ownAccountScene();
      const starter = await person(db, scene.workspaceId, "member");
      const outsider = idOf(starter);
      const startedBy = (
        set: Pick<
          Partial<typeof schema.sessions.$inferInsert>,
          "createdByUserId" | "createdByApiKeyId"
        >,
      ) =>
        db
          .update(schema.sessions)
          .set(set)
          .where(eq(schema.sessions.id, scene.sessionId));
      const claimed = async () => {
        const taken = await claimLaunch(db, gateway, scene.sessionId, TOLD);
        return { ...taken, config: taken.claimed.runtime_config };
      };
      /** What each turn says was refused, by the turn's number. */
      const said = async () => {
        const [session] = await db.select().from(schema.sessions);
        const reader = createPostgresSessionReader(db);
        const told: Record<number, unknown> = {};
        for (const { sequence } of await db.select().from(schema.turns)) {
          const read = await reader.getTurn(
            session?.ownerId ?? "",
            scene.sessionId,
            String(sequence),
          );
          expect(read?.own_accounts_unused).toBeUndefined();
          if (read?.mcp_refusals) told[sequence] = read.mcp_refusals;
        }
        return told;
      };
      return { ...scene, starter, outsider, startedBy, claimed, said };
    }

    const NOT_HERE = "say only that it cannot be used in this session";

    test("the agent is told at every turn, and each person who asks once, that a new session would", async () => {
      const scene = await offScene();
      await scene.startedBy({ createdByUserId: scene.outsider });
      const { worker, config } = await scene.claimed();
      expect(config.mcp_servers).toBeUndefined();
      expect(config).not.toHaveProperty("workspace_mcp_agent_account_off");
      const LINE = [{ server: "wiki", reason: "new_session" }];
      const one = await poll(worker);
      // Who started it reads the answer, and is not inside.
      expect(one.input?.message).toContain(NOT_HERE);
      expect(one.input?.message).not.toContain("wiki");
      expect(await scene.said()).toEqual({ 1: LINE });
      await finish(worker, one.input?.turn_id ?? "");

      await scene.send("second input");
      const two = await poll(worker);
      expect(two.input?.message).toContain(NOT_HERE);
      expect(await scene.said()).toEqual({ 1: LINE });
      await finish(worker, two.input?.turn_id ?? "");

      const other = await person(db, scene.workspaceId, "owner");
      await joinFixtureTeam(db, scene.workspaceId, idOf(other));
      await scene.send("third input", other);
      const three = await poll(worker);
      expect(await scene.said()).toEqual({ 1: LINE, 3: LINE });
      await finish(worker, three.input?.turn_id ?? "");

      // The same worker goes on, whoever asks next.
      await scene.send("fourth input", scene.starter);
      const four = await poll(worker);
      expect(four.input?.message).toBe("fourth input");
      expect(await scene.said()).toEqual({ 1: LINE, 3: LINE });
    });

    /** The scene started with a key `maker` made, which asks for each turn. */
    async function startedWithKeyOf(
      scene: Awaited<ReturnType<typeof offScene>>,
      maker: string,
    ) {
      const id = randomUUID();
      await db.insert(schema.apiKeys).values({
        id,
        keyHash: Buffer.from(id),
        ownerId: scene.workspaceId,
        kind: "personal",
        workspaceId: scene.workspaceId,
        createdByUserId: maker,
        scopes: ["sessions:write"],
      });
      await scene.startedBy({ createdByUserId: null, createdByApiKeyId: id });
      const byKey = () =>
        db
          .update(schema.turns)
          .set({ requesterKind: "api_key", requesterId: id })
          .where(eq(schema.turns.status, "queued"));
      await byKey();
      return byKey;
    }

    test.each(["guest", "external"] as const)(
      "[보안] a turn asked for with a key of a person who is %s says that it needs a connection, and of no server which",
      async (kind) => {
        const scene = await offScene();
        guestUse.open = true;
        await allowGuests(db, scene.workspaceId, true);
        const installationId = randomUUID();
        await db.insert(schema.slackInstallations).values({
          id: installationId,
          workspaceId: scene.workspaceId,
          appId: "A0KEYS",
          teamId: "T0ASKING",
          botUserId: "U0BOT",
          status: "verified",
          verifiedAt: new Date(),
        });
        const maker = await toldPerson(
          db,
          {
            workspaceId: scene.workspaceId,
            releaseId: scene.releaseId,
            installationId,
          },
          kind,
          "member",
        );
        await db
          .delete(schema.memberTeamMembers)
          .where(eq(schema.memberTeamMembers.userId, idOf(maker)));
        await startedWithKeyOf(scene, idOf(maker));
        const { worker, config } = await scene.claimed();
        expect(config.mcp_servers).toBeUndefined();
        const { input } = await poll(worker);
        expect(input?.message).toContain("manage");
        expect(input?.message).not.toContain("wiki");
        expect(await scene.said()).toEqual({
          1: [{ server: "", reason: "new_key" }],
        });
      },
    );

    test("every turn a key asks for says that another key would, and its maker inside again has the tools back", async () => {
      const scene = await offScene();
      const byKey = await startedWithKeyOf(scene, scene.outsider);
      const { worker } = await scene.claimed();
      const LINE = [{ server: "wiki", reason: "new_key" }];
      const one = await poll(worker);
      expect(one.input?.message).toMatch(/called: wiki\..*make a new key/);
      await finish(worker, one.input?.turn_id ?? "");
      await scene.send("second input");
      await byKey();
      const two = await poll(worker);
      expect(await scene.said()).toEqual({ 1: LINE, 2: LINE });

      await joinFixtureTeam(db, scene.workspaceId, scene.outsider);
      await finish(worker, two.input?.turn_id ?? "");
      await scene.send("third input");
      await byKey();
      expect(await poll(worker)).toMatchObject(DRAINING);
      await confirmExecutionGone(db, worker.executionId);
      const again = await scene.claimed();
      expect(again.config.tools).toContain("mcp__wiki__merge");
      expect((await poll(again.worker)).input?.message).not.toContain("wiki");
      expect(await scene.said()).toEqual({ 1: LINE, 2: LINE });
    });

    test("someone outside the agent, who could start none that uses it, is told nothing", async () => {
      const scene = await offScene();
      await scene.startedBy({ createdByUserId: scene.outsider });
      await db
        .update(schema.turns)
        .set({ requesterKind: "user", requesterId: scene.outsider });
      const { worker, config } = await scene.claimed();
      expect(config.mcp_servers).toBeUndefined();
      expect((await poll(worker)).input?.message).not.toContain(
        "cannot be used",
      );
      expect(await scene.said()).toEqual({});
    });
  });
});

describe("a workspace server only the person's own account was connected to, which is to be signed in to again", () => {
  const TOLD: WorkerCapabilities = {
    ...CARRIES,
    egress_start_bind: true,
    workspace_mcp_sign_in_again: true,
  };

  /** A session its starter alone sees, of two servers with one signed out. */
  async function signedOutScene(state: "active" | "needs_reauth") {
    let serverId = "";
    const scene = await sessionOfWorkspace({
      before: async (agent) => {
        serverId = await register(agent);
        // One nobody ever connected.
        const other = await register(agent, "unconnected");
        await db
          .delete(schema.workspaceMcpConnections)
          .where(eq(schema.workspaceMcpConnections.serverId, other));
      },
    });
    const set = (
      values: Partial<typeof schema.workspaceMcpConnections.$inferInsert>,
    ) =>
      db
        .update(schema.workspaceMcpConnections)
        .set(values)
        .where(eq(schema.workspaceMcpConnections.serverId, serverId));
    const signOut = () =>
      set({ state: "needs_reauth", reauthReason: "expired" });
    const signIn = (generation: number) =>
      set({
        state: "active",
        reauthReason: null,
        generation,
        toolList: {
          tools: [{ name: "mine", description: null, readOnly: false }],
          skipped: 0,
          unlistable: null,
          incomplete: null,
          generation,
          readAt: new Date().toISOString(),
        },
      });
    await set({ subject: `user:${idOf(scene.by)}`, authKind: "bearer" });
    await signIn(1);
    if (state === "needs_reauth") await signOut();
    const [session] = await db
      .select({ ownerId: schema.sessions.ownerId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, scene.sessionId));
    const ownerId = session?.ownerId ?? "";
    await db
      .insert(schema.sessionShares)
      .values({
        sessionId: scene.sessionId,
        ownerId,
        workspaceId: scene.workspaceId,
        scope: "private",
      })
      .onConflictDoUpdate({
        target: schema.sessionShares.sessionId,
        set: { scope: "private" },
      });
    // Each of its turns is asked for in the console.
    const send = async (message?: string) => {
      if (message !== undefined) await scene.send(message);
      await db
        .update(schema.turns)
        .set({
          requesterAuth: {
            method: "web_session",
            web_session_id: randomUUID(),
          },
        })
        .where(eq(schema.turns.status, "queued"));
    };
    await send();
    /** What each turn says of it, by the turn's number. */
    const said = async () => {
      const reader = createPostgresSessionReader(db);
      const rows = await db
        .select({ sequence: schema.turns.sequence })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, scene.sessionId));
      const turns: Record<number, unknown> = {};
      for (const { sequence } of rows) {
        const read = await reader.getTurn(
          ownerId,
          scene.sessionId,
          String(sequence),
        );
        if (read?.own_accounts_unused) {
          turns[sequence] = read.own_accounts_unused;
        }
      }
      return turns;
    };
    const claimed = async () => {
      const taken = await claimLaunch(db, gateway, scene.sessionId, TOLD);
      return { ...taken, config: taken.claimed.runtime_config };
    };
    return { ...scene, send, signIn, signOut, said, claimed };
  }
  const LINE = [{ server: "wiki", reason: "sign_in_again", used: "none" }];

  test("is said on the first turn that starts so and no later one, with the agent told at every start, until they sign in: then its tools are back the next turn", async () => {
    const scene = await signedOutScene("needs_reauth");
    const first = await scene.claimed();
    expect(first.config.mcp_servers).toBeUndefined();
    expect(first.config.workspace_mcp_sign_in_again).toEqual(["wiki"]);
    const one = await poll(first.worker);
    expect(await scene.said()).toEqual({ 1: LINE });
    await finish(first.worker, one.input?.turn_id ?? "");

    // The same worker goes on, and so does another one.
    await scene.send("second input");
    const two = await poll(first.worker);
    expect(two.input?.message).toBe("second input");
    await finish(first.worker, two.input?.turn_id ?? "");
    await scene.send("third input");
    await confirmExecutionGone(db, first.worker.executionId);
    const second = await scene.claimed();
    expect(second.config.workspace_mcp_sign_in_again).toEqual(["wiki"]);
    const three = await poll(second.worker);
    expect(await scene.said()).toEqual({ 1: LINE });

    await scene.signIn(2);
    await finish(second.worker, three.input?.turn_id ?? "");
    await scene.send("fourth input");
    expect(await poll(second.worker)).toMatchObject(DRAINING);
    await confirmExecutionGone(db, second.worker.executionId);
    const third = await scene.claimed();
    expect(third.config.tools).toContain("mcp__wiki__mine");
    expect(third.config.workspace_mcp_sign_in_again).toBeUndefined();
    const four = await poll(third.worker);
    // Signed out anew, it is news again.
    await scene.signOut();
    await finish(third.worker, four.input?.turn_id ?? "");
    await scene.send("fifth input");
    expect(await poll(third.worker)).toMatchObject(DRAINING);
    expect(await scene.said()).toEqual({ 1: LINE, 5: LINE });
  });

  test("is said on the run again of a turn its worker was lost under, once", async () => {
    await markCutTurnRetrySince(db);
    const scene = await signedOutScene("needs_reauth");
    const first = await scene.claimed();
    const [credential] = await db
      .select({ tokenHash: schema.workerCredentials.tokenHash })
      .from(schema.workerCredentials)
      .where(eq(schema.workerCredentials.purpose, "egress_report"));
    const client = egressClientAddressOf("10.0.3.2");
    if (!credential || client === null) throw new Error("nothing to bind");
    await createPostgresEgressForwardBinding(db).start({
      tokenHash: credential.tokenHash,
      client,
    });
    await poll(first.worker);
    expect(await scene.said()).toEqual({ 1: LINE });

    // The console session it was asked in is a fixture's: none to stand on
    // while it is judged whether the turn runs again.
    const [asked] = await db.select().from(schema.turns);
    const requesterAuth = asked?.requesterAuth ?? null;
    await db.update(schema.turns).set({ requesterAuth: null });
    await confirmExecutionGone(db, first.worker.executionId);
    await db.update(schema.turns).set({ requesterAuth });
    await db.update(schema.sessions).set({ restoreRetryAt: null });
    const second = await scene.claimed();
    const again = await poll(second.worker);
    expect(again.input?.turn_id).toBe("2");
    expect(await scene.said()).toEqual({ 2: LINE });

    await finishTurn(gateway, second.worker, "2", false);
    await scene.send("third input");
    const third = await poll(second.worker);
    expect(third.input?.message).toBe("third input");
    expect(await scene.said()).toEqual({ 2: LINE });
  });

  describe("of a turn that ended with a notice alone, not run again,", () => {
    /** Its first turn cut off with the line kept, and no turn after it. */
    async function endedWithNotice() {
      const scene = await signedOutScene("needs_reauth");
      const first = await scene.claimed();
      await poll(first.worker);
      expect(await scene.said()).toEqual({ 1: LINE });
      await confirmExecutionGone(db, first.worker.executionId);
      await db.update(schema.sessions).set({ restoreRetryAt: null });
      expect(
        await db
          .select({
            status: schema.turns.status,
            reason: schema.turns.terminalReason,
          })
          .from(schema.turns),
      ).toEqual([{ status: "failed", reason: TURN_WORKER_GONE_REASON }]);
      const next = async () => {
        const { worker } = await scene.claimed();
        expect((await poll(worker)).input?.turn_id).toBe("2");
        return worker;
      };
      return { ...scene, next };
    }

    test("is said on the turn that continues it, once", async () => {
      const scene = await endedWithNotice();
      const { outcome } = await createPostgresSessionUnitOfWork(
        db,
      ).appendInputAtomic({
        principal: scene.by,
        sessionId: scene.sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: "continue:1",
        message: "",
        continueTurn: 1,
        limits: { storageLimitBytes: 1e15 },
      });
      expect(outcome).toBe("accepted");
      await scene.send();
      const worker = await scene.next();
      expect(await scene.said()).toEqual({ 2: LINE });

      await finishTurn(gateway, worker, "2", false);
      await scene.send("third input");
      expect((await poll(worker)).input?.message).toBe("third input");
      expect(await scene.said()).toEqual({ 2: LINE });
    });

    test.each([TURN_WORKER_GONE_REASON, TURN_STORAGE_UNAVAILABLE_REASON])(
      "is said on the turn of the next message instead (%s)",
      async (terminalReason) => {
        const scene = await endedWithNotice();
        await db.update(schema.turns).set({ terminalReason });
        await scene.send("second input");
        await scene.next();
        expect(await scene.said()).toEqual({ 2: LINE });
      },
    );

    test("is said on the turn of the message that starts it over in a new context", async () => {
      const scene = await signedOutScene("needs_reauth");
      const first = await scene.claimed();
      await poll(first.worker);
      expect(await scene.said()).toEqual({ 1: LINE });
      await finalizeTurn(gateway, first.worker, "1", null, "outcome_unknown");
      await confirmExecutionGone(db, first.worker.executionId);
      const { actor } = scene.by;
      if (!actor) throw new Error("no actor");
      const webSessionId = webSessionIdSchema.parse(randomUUID());
      await sendInput(
        db,
        { ...scene.by, actor: { ...actor, webSessionId } },
        scene.sessionId,
        "second input",
      );
      expect(
        await db
          .select({ reason: schema.turns.terminalReason })
          .from(schema.turns)
          .where(eq(schema.turns.sequence, 1)),
      ).toEqual([{ reason: START_FRESH_REASON }]);
      const { worker } = await scene.claimed();
      expect((await poll(worker)).input?.turn_id).toBe("2");
      expect(await scene.said()).toEqual({ 2: LINE });
    });

    test("is said on neither once they signed in again", async () => {
      const scene = await endedWithNotice();
      await scene.signIn(2);
      await scene.send("second input");
      await scene.next();
      expect(await scene.said()).toEqual({});
    });
  });

  test("is said to nobody while the account works, nor once others may read the session", async () => {
    const scene = await signedOutScene("active");
    const first = await scene.claimed();
    expect(first.config.tools).toContain("mcp__wiki__mine");
    expect(first.config.workspace_mcp_sign_in_again).toBeUndefined();
    const one = await poll(first.worker);
    expect(await scene.said()).toEqual({});

    await scene.signOut();
    await finish(first.worker, one.input?.turn_id ?? "");
    await scene.send("second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await scene.said()).toEqual({ 2: LINE });
    await db
      .update(schema.sessionShares)
      .set({ scope: "workspace" })
      .where(eq(schema.sessionShares.sessionId, scene.sessionId));
    expect(await scene.said()).toEqual({});
    await confirmExecutionGone(db, first.worker.executionId);
    const second = await scene.claimed();
    expect(second.config.workspace_mcp_sign_in_again).toBeUndefined();
  });

  test("a disconnected one is named to nobody, and the agent is no longer told of it", async () => {
    const scene = await signedOutScene("needs_reauth");
    const first = await scene.claimed();
    const one = await poll(first.worker);
    await db.delete(schema.workspaceMcpConnections);
    await finish(first.worker, one.input?.turn_id ?? "");
    await scene.send("second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    await confirmExecutionGone(db, first.worker.executionId);
    const second = await scene.claimed();
    expect(second.config.workspace_mcp_sign_in_again).toBeUndefined();
    expect(await scene.said()).toEqual({ 1: LINE });
  });
});

describe("the GitHub settings an agent session started with, widened while its worker runs a turn", () => {
  const settings = (agent: { workspaceId: string; agentId: string }) =>
    db.insert(schema.agentGitHubSettings).values({
      agentId: agent.agentId,
      workspaceId: agent.workspaceId,
      repositories: ["repo-a"],
      features: GITHUB_FEATURES_NONE,
      actionsAllow: [],
    });

  /** The repositories the session's GitHub calls are judged against now. */
  async function reaches(scene: Scene): Promise<string[] | null> {
    const policy = effectiveGitHubPolicy({
      source: "agent",
      releasePin: null,
      agentRow: await agentGitHubSettingsOf(db, scene.agentId),
      start: (await held(scene.sessionId)).github,
      attachedRepositoryIds: null,
    });
    return policy.settings === null || policy.settings === "invalid"
      ? null
      : policy.settings.repositories;
  }

  const save = (scene: Scene, repositories: string[], revision: number) =>
    db
      .update(schema.agentGitHubSettings)
      .set({ repositories, revision })
      .where(eq(schema.agentGitHubSettings.agentId, scene.agentId));

  test("judges that turn's calls by the settings it started with; the next turn's by the settings as saved", async () => {
    const scene = await sessionOfWorkspace({ before: settings, github: true });
    const first = await claim(scene.sessionId);
    const turn = await poll(first.worker);
    await save(scene, ["repo-a", "repo-b"], 2);

    expect(await reaches(scene)).toEqual(["repo-a"]);
    await finish(first.worker, turn.input?.turn_id ?? "");
    await scene.send("second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await reaches(scene)).toEqual(["repo-a", "repo-b"]);
    expect((await held(scene.sessionId)).github).toMatchObject({
      revision: 2,
      settings: { repositories: ["repo-a", "repo-b"] },
    });
  });

  test.each([
    ["merge", "merge_pull_request"],
    ["actions", "dispatch_workflow"],
    ["review", "submit_review"],
  ] as const)(
    "%s turned off holds from the next call and turned on from the next message, in the same session; the workspace's from the next call either way",
    async (feature, name) => {
      const scene = await sessionOfWorkspace({
        before: settings,
        github: true,
      });
      const turn = async (attemptOf: Awaited<ReturnType<typeof claim>>) => ({
        attemptId: attemptOf.claimed.attempt_id,
        turnId: (await poll(attemptOf.worker)).input?.turn_id ?? "",
      });
      const agent = (on: boolean, revision: number) =>
        db
          .update(schema.agentGitHubSettings)
          .set({
            features: { ...GITHUB_FEATURES_NONE, [feature]: on },
            revision,
          })
          .where(eq(schema.agentGitHubSettings.agentId, scene.agentId));
      const workspace = (on: boolean) => {
        const ceiling = { ...GITHUB_CEILING_NONE, [feature]: on };
        return db
          .insert(schema.githubWorkspaceSettings)
          .values({ workspaceId: scene.workspaceId, ceiling })
          .onConflictDoUpdate({
            target: schema.githubWorkspaceSettings.workspaceId,
            set: { ceiling },
          });
      };
      const isOff = async (attemptId: string) =>
        (await switchedOff(
          createPostgresGitHubMcpStore(db),
          {
            sessionId: scene.sessionId,
            attemptId,
            tool: `mcp__github__${name}`,
          },
          null,
        )) !== null;

      await workspace(true);
      const first = await claim(scene.sessionId);
      const running = await turn(first);
      expect(await isOff(running.attemptId)).toBe(true);
      await agent(true, 2);
      expect(await isOff(running.attemptId)).toBe(true);

      await finish(first.worker, running.turnId);
      await scene.send("once more");
      expect(await poll(first.worker)).toMatchObject(DRAINING);
      await confirmExecutionGone(db, first.worker.executionId);
      const second = await claim(scene.sessionId);
      const { attemptId } = await turn(second);
      expect(second.claimed.session_id).toBe(first.claimed.session_id);
      expect(await isOff(attemptId)).toBe(false);

      await workspace(false);
      expect(await isOff(attemptId)).toBe(true);
      await workspace(true);
      expect(await isOff(attemptId)).toBe(false);
      await agent(false, 3);
      expect(await isOff(attemptId)).toBe(true);
    },
  );

  test("moves nothing when the settings were saved again as they were: the worker takes the next turn", async () => {
    const scene = await sessionOfWorkspace({ before: settings, github: true });
    const { worker } = await claim(scene.sessionId);
    const turn = await poll(worker);
    await save(scene, ["repo-a"], 2);
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect((await held(scene.sessionId)).github).toMatchObject({
      revision: 1,
    });
    expect(await moves(scene.sessionId)).toEqual([]);
  });
});

describe("the caller limit a session started under", () => {
  test("lifted in its denied tools alone, with the servers as they were, is taken again at the next turn", async () => {
    let rule = "";
    const scene = await sessionOfWorkspace({
      before: async (agent) => {
        await register(agent);
        rule = await limit(agent, {
          toolsDeny: ["mcp__other__read", "mcp__other__write"],
        });
      },
    });
    const started = await held(scene.sessionId);
    expect(started).toMatchObject({
      callerLimit: { tools_deny: ["mcp__other__read", "mcp__other__write"] },
    });
    expect(started.callerLimitDigest).not.toBeNull();
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
    const { worker } = await claim(scene.sessionId);
    const turn = await poll(worker);
    await db
      .update(schema.agentCallerLimits)
      .set({ toolsDeny: ["mcp__other__write"] })
      .where(eq(schema.agentCallerLimits.id, rule));
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect(await poll(worker)).toMatchObject(DRAINING);
    const taken = await held(scene.sessionId);
    expect(taken).toMatchObject({
      callerLimit: { tools_deny: ["mcp__other__write"] },
      unapplied: null,
      reason: null,
    });
    expect(taken.callerLimitDigest).not.toBeNull();
    expect(taken.callerLimitDigest).not.toBe(started.callerLimitDigest);
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
  });

  test("of the person who started it, which would refuse what the session would take now, keeps what it holds and tells why", async () => {
    // A limit on the channel the session was started from: its later turns,
    // sent from elsewhere, meet no limit.
    const scene = await sessionOfWorkspace({
      before: (agent) =>
        limit(agent, {
          targetKind: "channel",
          channelId: CHANNEL,
          toolsDeny: ["mcp__wiki__read"],
        }),
    });
    await fromChannel(scene.sessionId, 1);
    const { worker } = await claim(scene.sessionId);
    // The claim took the starter's limit of that channel, which the create
    // here did not see.
    expect((await held(scene.sessionId)).callerLimit).toMatchObject({
      tools_deny: ["mcp__wiki__read"],
    });
    const pinned = await moves(scene.sessionId);
    const turn = await poll(worker);
    await register(scene);
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await held(scene.sessionId)).toMatchObject({
      workspaceMcp: null,
      unapplied: scene.releaseId,
      reason: "caller_limited",
    });
    expect(await moves(scene.sessionId)).toEqual(pinned);
  });
});

describe("a turn in line from where a caller limit keeps a tool of a server the session would take now", () => {
  test("holds the session to what it holds until no such turn waits, then the server is taken", async () => {
    const scene = await sessionOfWorkspace({
      before: (agent) =>
        limit(agent, {
          targetKind: "channel",
          channelId: CHANNEL,
          toolsDeny: ["mcp__wiki__read"],
        }),
    });
    const { worker } = await claim(scene.sessionId);
    const first = await poll(worker);
    await finish(worker, first.input?.turn_id ?? "");
    await register(scene);
    await scene.send("from the limited channel");
    await fromChannel(scene.sessionId, 2);

    const limited = await poll(worker);
    expect(limited.input?.message).toBe("from the limited channel");
    expect(await held(scene.sessionId)).toMatchObject({
      workspaceMcp: null,
      unapplied: scene.releaseId,
      reason: "caller_limited",
    });

    await finish(worker, limited.input?.turn_id ?? "");
    await scene.send("from anyone");
    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await held(scene.sessionId)).toMatchObject({
      unapplied: null,
      reason: null,
    });
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
  });
});

describe("a turn boundary that leaves the starts as they are", () => {
  test("a preview session keeps the servers it was started with", async () => {
    const scene = await sessionOfWorkspace();
    await db
      .update(schema.sessions)
      .set({ preview: true })
      .where(eq(schema.sessions.id, scene.sessionId));
    const { worker } = await claim(scene.sessionId);
    const turn = await poll(worker);
    await register(scene);
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect((await held(scene.sessionId)).workspaceMcp).toBeNull();
  });
});
