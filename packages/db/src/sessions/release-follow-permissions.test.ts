import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  effectiveGitHubPolicy,
  GITHUB_FEATURES_NONE,
  type RuntimeConfig,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentGitHubSettingsOf } from "../github/index.ts";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

/**
 * A session takes again, at each turn boundary, what a session started then
 * would take of its agent's workspace MCP servers, GitHub settings and caller
 * limits: a right given since reaches the session's next turn and never the
 * turn its worker is running, and a right taken away is refused at once, as
 * before, and leaves the lists at the next turn.
 */

const LIMITS = { storageLimitBytes: 1e15 };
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
  await client.close();
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * A workspace admin's session of an agent of the workspace, with no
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
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  const agentId = release?.agentId ?? "";
  // Without its usage row an agent reads as having no caller limits.
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId })
    .onConflictDoNothing();
  await options.before?.({ workspaceId, agentId });
  const by = await person(db, workspaceId, "admin");
  const uow = createPostgresSessionUnitOfWork(db);
  const accepted = await uow.acceptInputAtomic({
    limits: LIMITS,
    principal: by,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: releaseId,
    model: TEST_MODEL,
    repository: "none",
    ...(options.github
      ? {
          githubPolicySource: "agent" as const,
          captureGitHubPolicyStart: true as const,
        }
      : {}),
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  const send = async (message: string, as: Caller = by) => {
    const appended = await uow.appendInputAtomic({
      principal: as,
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message,
      limits: LIMITS,
    });
    if (appended.outcome !== "accepted") throw new Error(appended.outcome);
  };
  return { workspaceId, agentId, releaseId, sessionId, send };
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
  return id;
}

/** A caller limit rule of the agent, as an admin's save writes it. */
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

async function claim(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
      capabilities: CARRIES,
    },
  );
  return { claimed, worker: workerOf(claimed, launch.executionId) };
}

const poll = (worker: TestWorker) =>
  gateway.nextInput(worker.principal, worker.scope);

/** The worker ends the turn it holds, with a checkpoint. */
async function finish(worker: TestWorker, turnId: string) {
  const revision = Number(turnId) - 1;
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision,
      manifest_ref: `manifests/${worker.scope.session_id}/${revision}`,
      manifest_sha256: sha256(`${worker.scope.session_id}:${revision}`),
    },
  });
}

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
async function moves(sessionId: string) {
  return (
    await db
      .select({
        payload: schema.events.payload,
        attemptId: schema.events.attemptId,
      })
      .from(schema.events)
      .where(eq(schema.events.sessionId, sessionId))
      .orderBy(asc(schema.events.id))
  )
    .filter(
      ({ payload }) =>
        (payload as Record<string, unknown>).subtype ===
        "agent_release_changed",
    )
    .map(({ payload, attemptId }) => {
      const { from, to } = payload as Record<string, unknown>;
      return { from, to, attemptId };
    });
}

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
    expect((await poll(second.worker)).input?.message).toBe("second input");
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
    await db.insert(schema.agentWorkspaceMcpServersOff).values({
      agentId: scene.agentId,
      workspaceId: scene.workspaceId,
      serverId,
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

describe("the GitHub settings an agent session started with, widened while its worker runs a turn", () => {
  const settings = (agent: { workspaceId: string; agentId: string }) =>
    db.insert(schema.agentGitHubSettings).values({
      agentId: agent.agentId,
      workspaceId: agent.workspaceId,
      repositories: ["repo-a"],
      pushApproval: false,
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
  test("lifted, is taken again at the next turn with the servers it had kept out", async () => {
    let rule = "";
    const scene = await sessionOfWorkspace({
      before: async (agent) => {
        await register(agent);
        rule = await limit(agent, { mcpServers: [] });
      },
    });
    expect(await held(scene.sessionId)).toMatchObject({
      workspaceMcp: null,
      callerLimit: { mcp_servers: [] },
    });
    const { worker } = await claim(scene.sessionId);
    const turn = await poll(worker);
    await db
      .delete(schema.agentCallerLimits)
      .where(eq(schema.agentCallerLimits.id, rule));
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await held(scene.sessionId)).toMatchObject({
      callerLimit: null,
      callerLimitDigest: null,
    });
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
  });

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

  test("naming the servers its starter may reach, keeps a server registered since out of the next turn, and nothing moves", async () => {
    const scene = await sessionOfWorkspace({
      before: async (agent) => {
        await register(agent);
        await limit(agent, { mcpServers: ["wiki"] });
      },
    });
    const { worker } = await claim(scene.sessionId);
    const turn = await poll(worker);
    await register(scene, "tracker");
    await finish(worker, turn.input?.turn_id ?? "");
    await scene.send("second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await serversHeld(scene.sessionId)).toEqual(["wiki"]);
    expect(await held(scene.sessionId)).toMatchObject({
      unapplied: null,
      reason: null,
    });
    expect(await moves(scene.sessionId)).toEqual([]);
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

describe("a turn in line from where a caller limit keeps a server the session would take now", () => {
  test("holds the session to what it holds until no such turn waits, then the server is taken", async () => {
    const scene = await sessionOfWorkspace({
      before: (agent) =>
        limit(agent, {
          targetKind: "channel",
          channelId: CHANNEL,
          mcpServers: [],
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
