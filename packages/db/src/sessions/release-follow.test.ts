import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_FEATURES_NONE,
  type PlatformPrompt,
  type RuntimeConfig,
  type SpecSource,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import {
  type Caller,
  LEGACY_CONFIG_TOKEN,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import { fixtureTeam, joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  makeFixtureRelease,
  releaseSpecColumns,
  TEST_MODEL,
  TEST_RUNTIME_VERSION,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

/**
 * A session runs its agent's settings as they are when each turn starts: the
 * turn a worker holds ends on the release it claimed, and the next one is
 * pinned to the agent's active release, at the worker's next poll or at the
 * claim that binds a new one. A release the session cannot run leaves it on
 * the one it holds, its thread told once for that release.
 */

const OWNER = testCaller(randomUUID());
const LIMITS = { storageLimitBytes: 1e15 };
const OPUS = "claude-opus-5";
const HAIKU = "claude-haiku-5";
// Past any generation the database holds: only a host that has read the
// settings gives a session up.
const READ = { settings_generation: Number.MAX_SAFE_INTEGER };

const catalogOf = (models: string[]) =>
  testSessionCatalog({
    models,
    repositories: {
      "sample-app": {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
    ...READ,
  });

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
/** Every model of these tests is on the connection's list. */
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, catalogOf([TEST_MODEL, OPUS, HAIKU]));
});

afterEach(async () => {
  await client.close();
});

async function queuedSession(
  agentReleaseId: string,
  model = TEST_MODEL,
): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId,
    model,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

async function send(sessionId: string, message: string): Promise<void> {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message,
    limits: LIMITS,
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
}

/**
 * Another release of the agent `earlier` belongs to, made active: what an
 * admin's save does. `columns` replace what the spec gives the row.
 */
async function activated(
  earlier: string,
  spec: Partial<SpecSource>,
  columns: Partial<typeof schema.agentReleases.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .select()
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, earlier));
  if (!row) throw new Error("release vanished");
  const id = `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`;
  await db.insert(schema.agentReleases).values({
    ...row,
    id,
    ...releaseSpecColumns(spec),
    ...columns,
  });
  await activate(id);
  return id;
}

/** Makes a release its agent's active one, as a revert does an earlier one. */
async function activate(releaseId: string): Promise<void> {
  const [row] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (!row) throw new Error("release vanished");
  await db
    .update(schema.agents)
    .set({ activeReleaseId: releaseId })
    .where(eq(schema.agents.id, row.agentId));
}

async function claim(
  sessionId: string,
  through = gateway,
  capabilities?: WorkerCapabilities,
) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await through.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
      ...(capabilities === undefined ? {} : { capabilities }),
    },
  );
  return { claimed, worker: workerOf(claimed, launch.executionId) };
}

const poll = (worker: TestWorker, through = gateway) =>
  through.nextInput(worker.principal, worker.scope);

const checkpointOf = (sessionId: string, revision: number) => ({
  revision,
  manifest_ref: `manifests/${sessionId}/${revision}`,
  manifest_sha256: createHash("sha256")
    .update(`${sessionId}:${revision}`)
    .digest("hex"),
});

/** The worker ends the turn it holds, each with the session's next checkpoint. */
async function finish(worker: TestWorker, turnId: string, checkpointed = true) {
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: checkpointed
      ? checkpointOf(worker.scope.session_id, Number(turnId) - 1)
      : null,
  });
}

/** The worker takes the turn first in line and ends it. */
async function runTurn(worker: TestWorker, checkpointed = true) {
  const held = await poll(worker);
  const turnId = held.input?.turn_id;
  if (turnId === undefined) throw new Error("no turn handed over");
  await finish(worker, turnId, checkpointed);
  return turnId;
}

/** What the session is pinned to, and what it could not be pinned to. */
async function pinned(sessionId: string) {
  const [row] = await db
    .select({
      release: schema.sessions.agentReleaseId,
      model: schema.sessions.model,
      unapplied: schema.sessions.releaseUnappliedId,
      reason: schema.sessions.releaseUnappliedReason,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

/** Each turn's status and the release of the attempt that ran it. */
async function turnsOf(sessionId: string) {
  return db
    .select({
      status: schema.turns.status,
      release: schema.attempts.agentReleaseId,
    })
    .from(schema.turns)
    .leftJoin(schema.attempts, eq(schema.attempts.id, schema.turns.attemptId))
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(asc(schema.turns.sequence));
}

/** The stream's record of each pin move, oldest first. */
async function moves(sessionId: string) {
  return (
    await db
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(eq(schema.events.sessionId, sessionId))
      .orderBy(asc(schema.events.id))
  )
    .map((event) => event.payload as Record<string, unknown>)
    .filter((payload) => payload.subtype === "agent_release_changed")
    .map(({ from, to }) => ({ from, to }));
}

/** The models each pin move records, oldest first; `{}` when it names none. */
async function movedModels(sessionId: string) {
  return (
    await db
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(eq(schema.events.sessionId, sessionId))
      .orderBy(asc(schema.events.id))
  )
    .map((event) => event.payload as Record<string, unknown>)
    .filter((payload) => payload.subtype === "agent_release_changed")
    .map(({ from_model, to_model }) =>
      from_model === undefined && to_model === undefined
        ? {}
        : { from_model, to_model },
    );
}

/** The dedupe key of every notice in the session's thread, oldest first. */
async function told(sessionId: string) {
  return (
    await db
      .select({ dedupeKey: schema.slackOutbox.dedupeKey })
      .from(schema.slackOutbox)
      .where(eq(schema.slackOutbox.sessionId, sessionId))
      .orderBy(asc(schema.slackOutbox.createdAt))
  ).map((row) => row.dedupeKey);
}

const DRAINING = { input: null, draining: true };

describe("a session whose agent's settings changed while its worker ran a turn", () => {
  test("ends that turn on the release it claimed; the worker's next poll pins the session to the active release and sends the worker away, and the next claim runs the waiting turn on it", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    const held = await poll(first.worker);
    const relB = await activated(relA, { model: OPUS });
    // Mid-turn the pin stays: the turn ends as it began.
    expect(await pinned(sessionId)).toMatchObject({ release: relA });
    await finish(first.worker, held.input?.turn_id ?? "");
    await send(sessionId, "second input");

    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await pinned(sessionId)).toEqual({
      release: relB,
      model: "claude-opus-5",
      unapplied: null,
      reason: null,
    });
    expect(await moves(sessionId)).toEqual([{ from: relA, to: relB }]);
    expect(await movedModels(sessionId)).toEqual([
      { from_model: "claude-sonnet-5", to_model: "claude-opus-5" },
    ]);

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.model).toBe("claude-opus-5");
    expect((await poll(second.worker)).input?.message).toBe("second input");
    // Each attempt keeps the release it claimed on.
    expect(await turnsOf(sessionId)).toEqual([
      { status: "completed", release: relA },
      { status: "running", release: relB },
    ]);
    // Pinned once: the claim found nothing left to follow.
    expect(await moves(sessionId)).toEqual([{ from: relA, to: relB }]);
  });

  test("records no models on a move to a release of the same model", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    const relB = await activated(relA, {});
    await send(sessionId, "second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);

    expect(await moves(sessionId)).toEqual([{ from: relA, to: relB }]);
    expect(await movedModels(sessionId)).toEqual([{}]);
  });

  test("hands the worker the turn it already holds again, and leaves the pin as it is", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    const held = await poll(worker);
    await activated(relA, { model: OPUS });

    expect((await poll(worker)).input?.turn_id).toBe(held.input?.turn_id);
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      model: "claude-sonnet-5",
    });
  });

  test("hands a worker that was sent away no turn at a later poll either: it claimed on another release than the session now names", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    await activated(relA, { model: OPUS });
    await send(sessionId, "second input");
    expect(await poll(worker)).toMatchObject(DRAINING);

    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await turnsOf(sessionId)).toEqual([
      { status: "completed", release: relA },
      { status: "queued", release: null },
    ]);
  });

  test("still commits the checkpoint of the turn that ended, reports usage and is granted its provider token after the pin moved; the next claim restores that checkpoint under the config it was made with", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    const turnId = await runTurn(first.worker, false);
    await activated(relA, { model: OPUS });
    await send(sessionId, "second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);

    // The capture a worker takes before it goes, onto the turn that ended.
    expect(
      await gateway.commitCheckpoint(first.worker.principal, {
        ...first.worker.scope,
        turn_id: turnId,
        checkpoint: checkpointOf(sessionId, 0),
      }),
    ).toEqual({ turn_id: turnId, checkpoint_revision: 0 });
    const reported = await gateway.recordProviderUsage({
      exchangeId: randomUUID(),
      sessionId,
      attemptId: first.claimed.attempt_id,
      usage: {
        model: TEST_MODEL,
        inputTokens: 1_000,
        outputTokens: 100,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 0,
        speed: "standard",
        inferenceGeo: "global",
        webSearchRequests: 0,
        webFetchRequests: 0,
        codeExecutionRequests: 0,
        estimated: false,
      },
    });
    expect(reported.costUsd).toBeGreaterThan(0);
    const { auth } = first.claimed.runtime_config.provider;
    if (auth.kind !== "egress_token") throw new Error("no egress token");
    expect(
      (
        await gateway.authorizeEgress({
          token: auth.token,
          purpose: "provider",
        })
      ).attempt_id,
    ).toBe(first.claimed.attempt_id);

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.model).toBe("claude-opus-5");
    expect(second.claimed.restore).toMatchObject({ revision: 0 });
    expect(second.claimed.restore_runtime_configs?.[0]?.model).toBe(
      "claude-sonnet-5",
    );
  });
});

describe("a session with no worker when its agent's settings changed", () => {
  test("is pinned to the active release by the claim that binds its next worker, which takes the waiting turn at once", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "second input");

    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.model).toBe("claude-opus-5");
    expect((await poll(second.worker)).input?.message).toBe("second input");
    expect(await turnsOf(sessionId)).toEqual([
      { status: "completed", release: relA },
      { status: "running", release: relB },
    ]);
  });

  test("runs again on the active release when the model of the release it held left the connection's list: the claim is not refused", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const relB = await activated(relA, { model: OPUS });
    const withoutHeldModel = testWorkerGateway(db, catalogOf([OPUS]));

    const { claimed } = await claim(sessionId, withoutHeldModel);
    expect(claimed.session_id).toBe(sessionId);
    expect(claimed.runtime_config.model).toBe("claude-opus-5");
    expect(await pinned(sessionId)).toMatchObject({ release: relB });
  });

  test("stopped because its model left the list, runs from the message that waited on the model its agent was saved with, once one more message is sent", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const withoutHeldModel = testWorkerGateway(db, catalogOf([OPUS]));
    const refused = await launchSession(db, { sessionId });
    await expect(
      withoutHeldModel.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: refused.executionId,
          execution_generation: refused.generation,
          credential: { kind: "launch_nonce", nonce: refused.nonce },
        },
      ),
    ).rejects.toMatchObject({ code: "CATALOG_MISMATCH" });
    await confirmExecutionGone(db, refused.executionId);

    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "second input");
    const { claimed, worker } = await claim(sessionId, withoutHeldModel);
    expect(claimed.runtime_config.model).toBe("claude-opus-5");
    expect((await poll(worker, withoutHeldModel)).input?.message).toBe(
      "first input",
    );
    expect(await pinned(sessionId)).toMatchObject({ release: relB });
  });

  test("goes back to an earlier release made active again, keeping first the config it ran until then", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "second input");
    const second = await claim(sessionId);
    await runTurn(second.worker);
    await confirmExecutionGone(db, second.worker.executionId);

    await activate(relA);
    await send(sessionId, "third input");
    const third = await claim(sessionId);
    expect(third.claimed.runtime_config.model).toBe("claude-sonnet-5");
    expect(await moves(sessionId)).toEqual([
      { from: relA, to: relB },
      { from: relB, to: relA },
    ]);
    const [kept] = await db
      .select({ legacy: schema.sessions.legacyRuntimeConfigs })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    expect(
      (kept?.legacy as RuntimeConfig[]).map((config) => config.model),
    ).toEqual(["claude-opus-5", "claude-sonnet-5"]);
  });
});

describe("the config a session ran, kept when its pin moves", () => {
  const PROMPT: PlatformPrompt = {
    prompt_revision: 6,
    agent_identity: { name: "fixture agent", description: null },
    origin_surface: "console",
    language: "en",
    repository: null,
  };
  /** A limit pinned at the session's start that takes Bash from its tools. */
  const WITHOUT_BASH = {
    v: 1,
    tools_deny: ["Bash"],
    repositories: null,
    mcp_servers: null,
    credentials_deny: [],
    revision: 1,
  };

  /**
   * The config the first claim handed its worker, and the claim after the
   * pin moved, which offers the configs kept.
   */
  async function movedAfterOneTurn(repository: boolean) {
    const relA = await makeFixtureRelease(db, {
      spec: { project_settings: { claude_md: true } },
    });
    const sessionId = await queuedSession(relA);
    await db
      .update(schema.sessions)
      .set({
        platformPrompt: PROMPT,
        callerLimit: WITHOUT_BASH,
        ...(repository
          ? {}
          : {
              repositoryMode: "none" as const,
              repositoryId: null,
              repoUrl: null,
              branch: null,
            }),
      })
      .where(eq(schema.sessions.id, sessionId));
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    await activated(relA, { model: OPUS });
    await send(sessionId, "second input");
    const second = await claim(sessionId);
    const ran = first.claimed.runtime_config;
    return {
      ran,
      // The config kept, under the token of the claim that offers it.
      offered: second.claimed.restore_runtime_configs ?? [],
      asServedNow: {
        ...ran,
        provider: {
          ...ran.provider,
          auth: second.claimed.runtime_config.provider.auth,
        },
      },
    };
  }

  test("is the very config its claim built, with the tools its caller limit left, its platform prompt and its repository's project settings", async () => {
    const { ran, offered, asServedNow } = await movedAfterOneTurn(true);
    expect(ran.tools).toEqual(["Read", "Edit"]);
    expect(ran.platform_prompt).toEqual(PROMPT);
    expect(ran.project_settings).toEqual({ claude_md: true });
    expect(offered).toContainEqual(asServedNow);
  });

  test("is the very config its claim built for a session with no repository: no project settings in either", async () => {
    const { ran, offered, asServedNow } = await movedAfterOneTurn(false);
    expect(ran.tools).toEqual(["Read", "Edit"]);
    expect(ran.project_settings).toBeUndefined();
    expect(offered).toContainEqual(asServedNow);
  });
});

/**
 * An MCP server's binding names the release, and its tools are what that
 * release leaves, so a checkpoint made on one release restores only under a
 * config that names the servers as that release gave them.
 */
describe("the MCP servers a session ran with, kept with its config when its pin moves", () => {
  const WIKI_TOOLS = ["mcp__wiki__read", "mcp__wiki__search"];
  const CARRIES: WorkerCapabilities = { workspace_mcp: true };

  /** Every token of a config under one value: only the claims' tokens differ. */
  const tokenless = (config: RuntimeConfig): RuntimeConfig => ({
    ...config,
    provider: {
      ...config.provider,
      auth: { kind: "egress_token", token: "any" },
    },
    ...(config.mcp_servers === undefined
      ? {}
      : {
          mcp_servers: config.mcp_servers.map((server) => ({
            ...server,
            access: { kind: "egress_token" as const, token: "any" },
          })),
        }),
  });

  const tokensOf = (config: RuntimeConfig): string[] => [
    ...(config.provider.auth.kind === "egress_token"
      ? [config.provider.auth.token]
      : []),
    ...(config.mcp_servers ?? []).map((server) => server.access.token),
  ];

  type ReleaseColumns = Partial<typeof schema.agentReleases.$inferInsert>;

  /**
   * A session that ran one turn on a release and left a checkpoint, with
   * another release made active and an input waiting: the next claim pins it
   * there. `held` and `next` are what each release's row holds apart.
   */
  async function ranOneTurn(
    servers: { wiki?: true; github?: true },
    next: ReleaseColumns,
    carries: WorkerCapabilities,
    held: ReleaseColumns,
  ) {
    // A session of a workspace: its servers are read for that workspace.
    const workspaceId = randomUUID();
    const made = await makeFixtureRelease(db, { workspaceId });
    // A release's row is never rewritten: another one holds what differs.
    const relA =
      Object.keys(held).length === 0 ? made : await activated(made, {}, held);
    const by = await person(db, workspaceId, "admin");
    // A server of the workspace, which every session of its agents takes at
    // its start, and again at each turn boundary.
    if (servers.wiki) {
      await db.insert(schema.workspaceMcpServers).values({
        id: randomUUID(),
        workspaceId,
        name: "wiki",
        url: "https://wiki.example.invalid/mcp",
        authKind: "none",
        toolDefault: "allow_all",
        tools: [
          { name: "read", description: null },
          { name: "search", description: null },
        ],
      });
    }
    const uow = createPostgresSessionUnitOfWork(db);
    const accepted = await uow.acceptInputAtomic({
      limits: LIMITS,
      principal: by,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      agentReleaseId: relA,
      model: TEST_MODEL,
      repository: "none",
      message: "first input",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const sessionId = accepted.response.session_id;
    // The agent's own GitHub settings: the built-in server with its fixed
    // tools, whatever the release pins.
    if (servers.github) {
      await db
        .update(schema.sessions)
        .set({ githubPolicySource: "agent" })
        .where(eq(schema.sessions.id, sessionId));
    }
    const first = await claim(sessionId, gateway, carries);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    await activated(relA, { model: OPUS }, next);
    const appended = await uow.appendInputAtomic({
      principal: by,
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "second input",
      limits: LIMITS,
    });
    if (appended.outcome !== "accepted") throw new Error(appended.outcome);
    return { sessionId, first };
  }

  /** The first claim of `ranOneTurn` and the one after the pin moved. */
  async function movedAfterOneTurn(
    servers: { wiki?: true; github?: true },
    next: ReleaseColumns = {},
    announced: WorkerCapabilities = {},
    held: ReleaseColumns = {},
  ) {
    const carries = { ...CARRIES, ...announced };
    const { sessionId, first } = await ranOneTurn(servers, next, carries, held);
    const second = await claim(sessionId, gateway, carries);
    const [row] = await db
      .select({ legacy: schema.sessions.legacyRuntimeConfigs })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    return {
      ran: first.claimed.runtime_config,
      now: second.claimed.runtime_config,
      restore: second.claimed.restore,
      offered: second.claimed.restore_runtime_configs ?? [],
      stored: row?.legacy as RuntimeConfig[],
    };
  }

  const bindingsOf = (config: RuntimeConfig) =>
    (config.mcp_servers ?? []).map(({ name, binding }) => ({ name, binding }));

  /**
   * The configs offered on the model the earlier release ran, tokens apart:
   * the one kept, once, with no server or tool of the claim that offers it.
   */
  const earlierOf = (offered: RuntimeConfig[], ran: RuntimeConfig) =>
    offered.filter((config) => config.model === ran.model).map(tokenless);

  test("a workspace server: the claim after a release that changed the model only still offers the config the first claim ran, with that release's binding", async () => {
    const { ran, now, restore, offered } = await movedAfterOneTurn({
      wiki: true,
    });
    expect(ran.tools).toEqual(["Read", "Edit", "Bash", ...WIKI_TOOLS]);
    expect(bindingsOf(ran).map(({ name }) => name)).toEqual(["wiki"]);
    // The same server and tools on the release it runs now, under another
    // binding: no config built from this claim's servers matches the first.
    expect(now.tools).toEqual(ran.tools);
    expect(bindingsOf(now)[0]?.binding).not.toBe(bindingsOf(ran)[0]?.binding);
    expect(restore).toMatchObject({ revision: 0 });
    expect(earlierOf(offered, ran)).toEqual([tokenless(ran)]);
  });

  test("a workspace server: a later release that denies one of its tools still offers the first claim's config, with both tools", async () => {
    const { ran, now, offered } = await movedAfterOneTurn(
      { wiki: true },
      { runtimeConfigSnapshot: { mcp_deny: ["mcp__wiki__read"] } },
    );
    expect(now.tools).toEqual(["Read", "Edit", "Bash", "mcp__wiki__search"]);
    expect(ran.tools).toEqual(["Read", "Edit", "Bash", ...WIKI_TOOLS]);
    expect(earlierOf(offered, ran)).toEqual([tokenless(ran)]);
  });

  test("the built-in github server: the claim after the pin moved still offers the first claim's config, with the earlier release's binding", async () => {
    const { ran, now, offered } = await movedAfterOneTurn({ github: true });
    expect(bindingsOf(ran).map(({ name }) => name)).toEqual(["github"]);
    expect(now.tools).toEqual(ran.tools);
    expect(bindingsOf(now)[0]?.binding).not.toBe(bindingsOf(ran)[0]?.binding);
    expect(earlierOf(offered, ran)).toEqual([tokenless(ran)]);
  });

  test("both: the config kept names the workspace server and github in the claim's order", async () => {
    const { ran, offered } = await movedAfterOneTurn({
      wiki: true,
      github: true,
    });
    expect(bindingsOf(ran).map(({ name }) => name)).toEqual(["wiki", "github"]);
    expect(earlierOf(offered, ran)).toEqual([tokenless(ran)]);
  });

  test("the row holds no token of any claim, only the stand-in; the claim that offers the config puts its own in", async () => {
    const { ran, now, offered, stored } = await movedAfterOneTurn({
      wiki: true,
      github: true,
    });
    expect(stored.flatMap(bindingsOf)).toEqual(bindingsOf(ran));
    expect(stored.flatMap(tokensOf)).toEqual(
      stored.flatMap(tokensOf).map(() => LEGACY_CONFIG_TOKEN),
    );
    expect(stored.flatMap(tokensOf).length).toBe(3);
    const kept = JSON.stringify(stored);
    for (const issued of [...tokensOf(ran), ...tokensOf(now)]) {
      expect(kept).not.toContain(issued);
    }
    expect(new Set(offered.flatMap(tokensOf))).toEqual(new Set(tokensOf(now)));
  });

  test("the marks a claim sets for a worker that announced platform_tool_trust are not kept: the config offered is the first claim's without them", async () => {
    const { ran, offered, stored } = await movedAfterOneTurn(
      { github: true },
      {},
      { platform_tool_trust: true },
    );
    const [marked] = ran.mcp_servers ?? [];
    expect(marked?.platform).toBe(true);
    expect(marked?.trusted?.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).not.toContain("trusted");
    const { platform: _platform, trusted: _trusted, ...plain } = marked ?? {};
    expect(earlierOf(offered, ran)).toEqual([
      tokenless({ ...ran, mcp_servers: [plain] } as RuntimeConfig),
    ]);
  });

  /** A release that leaves the workspace server no tool: it is not claimed. */
  const WIKI_DENIED = { runtimeConfigSnapshot: { mcp_deny: WIKI_TOOLS } };

  test("no server on the earlier release: the claim on a release that brings the workspace server and github still offers the first claim's config, with none", async () => {
    const { ran, now, offered } = await movedAfterOneTurn(
      { wiki: true },
      {
        runtimeConfigSnapshot: {},
        policyPins: {
          github: {
            repositories: ["sample-app"],
            features: GITHUB_FEATURES_NONE,
            actions_allow: [],
          },
        },
      },
      {},
      WIKI_DENIED,
    );
    expect(ran.mcp_servers).toBeUndefined();
    expect(ran.tools).toEqual(["Read", "Edit", "Bash"]);
    expect(bindingsOf(now).map(({ name }) => name)).toEqual(["wiki", "github"]);
    // The first claim's config, under the token of the claim that offers it.
    expect(offered).toContainEqual({
      ...ran,
      provider: { ...ran.provider, auth: now.provider.auth },
    });
  });

  test("a config kept with a workspace server, on a release that leaves the session none: a worker that did not announce workspace_mcp is told to wait, and one that did is offered that config", async () => {
    const { sessionId, first } = await ranOneTurn(
      { wiki: true },
      WIKI_DENIED,
      CARRIES,
      {},
    );
    const launch = await launchSession(db, { sessionId });
    // One launch, as a worker of each kind would claim it.
    const ask = (capabilities: WorkerCapabilities) =>
      gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce: launch.nonce },
          capabilities,
        },
      );
    const refused = await ask({}).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect((refused as Error).message).toContain("workspace MCP servers");
    const claimed = await ask(CARRIES);
    // Nothing the session holds now needs the announcement: the config kept does.
    expect(claimed.runtime_config.mcp_servers).toBeUndefined();
    const ran = first.claimed.runtime_config;
    expect(bindingsOf(ran).map(({ name }) => name)).toEqual(["wiki"]);
    expect(earlierOf(claimed.restore_runtime_configs ?? [], ran)).toEqual([
      tokenless(ran),
    ]);
  });
});

describe("the model a session runs on the release it is pinned to", () => {
  test("is the new release's when the session ran its release's own model", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    await activated(relA, { model: HAIKU });
    const { claimed } = await claim(sessionId);
    expect(claimed.runtime_config.model).toBe("claude-haiku-5");
  });

  test("stays the one its requester chose while the new release's connection offers it", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA, OPUS);
    const relB = await activated(relA, { model: HAIKU });
    const { claimed } = await claim(sessionId);
    expect(claimed.runtime_config.model).toBe("claude-opus-5");
    expect(await pinned(sessionId)).toMatchObject({
      release: relB,
      model: "claude-opus-5",
    });
  });

  test("is the new release's when the connection no longer offers the one its requester chose", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA, OPUS);
    await activated(relA, { model: HAIKU });
    const { claimed } = await claim(
      sessionId,
      testWorkerGateway(db, catalogOf([TEST_MODEL, HAIKU])),
    );
    expect(claimed.runtime_config.model).toBe("claude-haiku-5");
  });
});

describe("a turn boundary that leaves the pin as it is", () => {
  test("a preview session keeps the release it was started to try", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    await send(sessionId, "second input");
    // Marked on the row: only an agent's admin starts or writes to one.
    await db
      .update(schema.sessions)
      .set({ preview: true })
      .where(eq(schema.sessions.id, sessionId));
    await activated(relA, { model: OPUS });

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      model: "claude-sonnet-5",
    });
  });

  test("a turn that carries on a parked one runs the release the parked turn began on, and the turn after it the active one", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "the answer carried on");
    // The queued turn carries on the one before it, as an answer to a parked
    // request leaves it.
    const rows = await db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId))
      .orderBy(asc(schema.turns.sequence));
    await db.insert(schema.turnContinuations).values({
      turnId: rows[1]?.id ?? 0,
      parkedTurnId: rows[0]?.id ?? 0,
    });

    const carried = await poll(worker);
    expect(carried.input?.message).toBe("the answer carried on");
    expect(await pinned(sessionId)).toMatchObject({ release: relA });

    await finish(worker, carried.input?.turn_id ?? "");
    await send(sessionId, "third input");
    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await pinned(sessionId)).toMatchObject({ release: relB });
  });

  test("a turn that carries on a parked one keeps the release the parked turn began on with another input in line behind it", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "the answer carried on");
    await send(sessionId, "an input behind it");
    const rows = await db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId))
      .orderBy(asc(schema.turns.sequence));
    await db.insert(schema.turnContinuations).values({
      turnId: rows[1]?.id ?? 0,
      parkedTurnId: rows[0]?.id ?? 0,
    });

    // The turn first in line decides, not the one that joined last.
    const carried = await poll(worker);
    expect(carried.input?.message).toBe("the answer carried on");
    expect(await pinned(sessionId)).toMatchObject({ release: relA });
    expect(await turnsOf(sessionId)).toEqual([
      { status: "completed", release: relA },
      { status: "running", release: relA },
      { status: "queued", release: null },
    ]);

    await finish(worker, carried.input?.turn_id ?? "");
    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await pinned(sessionId)).toMatchObject({ release: relB });
  });
});

describe("a session that cannot run its agent's active release", () => {
  /** A session with a thread, one turn run by `worker`, a second waiting. */
  async function heldBack(spec: Partial<SpecSource>) {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const thread = await fixtureSessionThread(db, sessionId);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    const relB = await activated(relA, spec);
    await send(sessionId, "second input");
    const key = (release: string) =>
      `release-unapplied:${thread.workspaceId}:${sessionId}:${release}:${thread.linkId}`;
    return { relA, relB, sessionId, worker, key };
  }
  /** The model the active release names is on no list this gateway holds. */
  const UNLISTED = "claude-unlisted-5";

  test("carries on with the release it holds on the worker it has, and its thread is told once however many turns meet that release", async () => {
    const { relA, relB, sessionId, worker, key } = await heldBack({
      model: UNLISTED,
    });

    // The waiting turn goes to the same worker: nothing is launched again.
    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await pinned(sessionId)).toEqual({
      release: relA,
      model: "claude-sonnet-5",
      unapplied: relB,
      reason: "model_removed",
    });
    expect(await told(sessionId)).toEqual([key(relB)]);

    await finish(worker, "2");
    await send(sessionId, "third input");
    expect((await poll(worker)).input?.message).toBe("third input");
    expect(await turnsOf(sessionId)).toEqual([
      { status: "completed", release: relA },
      { status: "completed", release: relA },
      { status: "running", release: relA },
    ]);
    expect(await told(sessionId)).toEqual([key(relB)]);
    expect(await moves(sessionId)).toEqual([]);
    const launches = await db
      .select({ id: schema.workerLaunches.executionId })
      .from(schema.workerLaunches)
      .where(eq(schema.workerLaunches.sessionId, sessionId));
    expect(launches).toHaveLength(1);
  });

  test("is not told again when the reason it cannot run that release becomes another", async () => {
    const { relB, sessionId, worker, key } = await heldBack({
      model: UNLISTED,
    });
    expect((await poll(worker)).input?.message).toBe("second input");
    await finish(worker, "2");
    await send(sessionId, "third input");
    // A host whose catalog lost the connection altogether.
    const withoutConnection = testWorkerGateway(db, {
      ...catalogOf([TEST_MODEL]),
      connections: {},
    } as SessionCatalog);

    expect((await poll(worker, withoutConnection)).input?.message).toBe(
      "third input",
    );
    expect(await pinned(sessionId)).toMatchObject({
      unapplied: relB,
      reason: "model_removed",
    });
    expect(await told(sessionId)).toEqual([key(relB)]);
  });

  test("is told once more when another release is made active and it cannot run that one either", async () => {
    const { relA, relB, sessionId, worker, key } = await heldBack({
      model: UNLISTED,
    });
    expect((await poll(worker)).input?.message).toBe("second input");
    await finish(worker, "2");
    const relC = await activated(relA, {
      connection: {
        id: "connection-gone",
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        billing: "per_token",
      },
    });
    await send(sessionId, "third input");

    expect((await poll(worker)).input?.message).toBe("third input");
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      unapplied: relC,
      reason: "connection_missing",
    });
    expect(await told(sessionId)).toEqual([key(relB), key(relC)]);
  });

  test("is pinned to that release at the first turn after what held it back is put right, with nothing left of the hold and no further notice", async () => {
    const { relB, sessionId, worker, key } = await heldBack({
      model: UNLISTED,
    });
    expect((await poll(worker)).input?.message).toBe("second input");
    await finish(worker, "2");
    await send(sessionId, "third input");
    // An admin lists the model again.
    const listed = testWorkerGateway(
      db,
      catalogOf([TEST_MODEL, OPUS, HAIKU, UNLISTED]),
    );

    expect(await poll(worker, listed)).toMatchObject(DRAINING);
    expect(await pinned(sessionId)).toEqual({
      release: relB,
      model: "claude-unlisted-5",
      unapplied: null,
      reason: null,
    });
    expect(await told(sessionId)).toEqual([key(relB)]);
  });

  test("reads the reason on its agent while that release is the active one, and none once the release it holds is active again", async () => {
    const { relA, sessionId, worker } = await heldBack({ model: UNLISTED });
    expect((await poll(worker)).input?.message).toBe("second input");
    const read = async () =>
      (
        await createPostgresSessionReader(db).getSession(
          OWNER.ownerId,
          sessionId,
        )
      )?.agent;

    expect(await read()).toMatchObject({
      release_is_active: false,
      release_unapplied_reason: "model_removed",
    });
    await activate(relA);
    expect(await read()).toMatchObject({
      release_is_active: true,
      release_unapplied_reason: null,
    });
  });

  test.each([
    [
      "connection_missing",
      {
        connection: {
          id: "connection-gone",
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          billing: "per_token",
        },
      },
    ],
    ["model_removed", { model: UNLISTED }],
    [
      "runtime_unshipped",
      { runtime: { kind: "claude_agent_sdk", version: "9.9.9" } },
    ],
  ] as const)("keeps its release for %s", async (reason, spec) => {
    const { relA, relB, sessionId, worker } = await heldBack(spec);
    const shipped = testWorkerGateway(db, {
      ...catalogOf([TEST_MODEL, OPUS]),
      runtime_versions: {
        accepted: [
          {
            kind: "claude_agent_sdk",
            version: TEST_RUNTIME_VERSION,
            engine: "claude",
          },
        ],
      },
    });
    expect((await poll(worker, shipped)).input?.message).toBe("second input");
    expect(await pinned(sessionId)).toEqual({
      release: relA,
      model: "claude-sonnet-5",
      unapplied: relB,
      reason,
    });
  });

  test("keeps its release when the active one's spec does not verify", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    const relB = await activated(
      relA,
      { model: OPUS },
      { specDigest: `sha256:${"0".repeat(64)}` },
    );
    await send(sessionId, "second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      unapplied: relB,
      reason: "spec_unverified",
    });
  });

  test("keeps its release when the active one runs another engine than wrote its transcript", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    // No connection of this build runs a second engine, so the session is
    // given one as a build with two would leave it.
    await db
      .update(schema.sessions)
      .set({
        runtimeSpec: sql`jsonb_set(${schema.sessions.runtimeSpec}, '{runtime,kind}', '"another_engine"')`,
      })
      .where(eq(schema.sessions.id, sessionId));
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      unapplied: relB,
      reason: "engine_changed",
    });
  });

  test("keeps its release when the active one's card names a credential not bound to the agent", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    const [held] = await db
      .select()
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, relA));
    if (!held) throw new Error("release vanished");
    const versionId = randomUUID();
    await db.insert(schema.agentVersions).values({
      id: versionId,
      agentId: held.agentId,
      versionNo: 2,
      card: {
        model: OPUS,
        capabilities: { credential_refs: ["DEPLOY_TOKEN"] },
        language: "follow-user",
        rules: [],
      },
      contentSha256: "1".repeat(64),
    });
    const relB = await activated(relA, { model: OPUS }, { versionId });
    await send(sessionId, "second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      unapplied: relB,
      reason: "credential_unbound",
    });
  });

  test("is held back by the claim that binds a new worker too, which then runs the release it holds", async () => {
    const relA = await makeFixtureRelease(db);
    const sessionId = await queuedSession(relA);
    const relB = await activated(relA, { model: UNLISTED });

    const { claimed, worker } = await claim(sessionId);
    expect(claimed.runtime_config.model).toBe("claude-sonnet-5");
    expect(await pinned(sessionId)).toMatchObject({
      release: relA,
      unapplied: relB,
      reason: "model_removed",
    });
    expect((await poll(worker)).input?.message).toBe("first input");
  });

  const CHANNEL = "C0LIMITED";

  /**
   * A workspace admin's session of the workspace's agent (caller limits are a
   * workspace's), on a release with no Bash, its first turn run by `worker`.
   */
  async function sessionWithoutBash() {
    const workspaceId = randomUUID();
    const relA = await makeFixtureRelease(db, {
      workspaceId,
      spec: { tools: ["Read", "Edit"] },
    });
    const by = await person(db, workspaceId, "admin");
    const uow = createPostgresSessionUnitOfWork(db);
    const accepted = await uow.acceptInputAtomic({
      limits: LIMITS,
      principal: by,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      agentReleaseId: relA,
      model: TEST_MODEL,
      repository: "none",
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
    const thread = await fixtureSessionThread(db, sessionId);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, relA));
    const agentId = release?.agentId ?? "";
    await db
      .insert(schema.agentUsage)
      .values({ agentId, workspaceId })
      .onConflictDoNothing();
    const withBash = ["Read", "Edit", "Bash"];
    return {
      sessionId,
      relA,
      worker,
      send,
      /** A caller limit that denies Bash, set after the session started. */
      denyBash: (
        target:
          | { targetKind: "channel"; channelId: string }
          | { targetKind: "team"; teamId: string },
      ) =>
        db.insert(schema.agentCallerLimits).values({
          agentId,
          workspaceId,
          toolsDeny: ["Bash"],
          ...target,
        }),
      /** Puts the session's requester on a team, and gives the team. */
      requesterTeam: async () => {
        await joinFixtureTeam(db, workspaceId, by.actor?.userId ?? "");
        return fixtureTeam(db, workspaceId);
      },
      /** Another member, on the fixture team a caller limit can name. */
      teamMember: async () => {
        const other = await person(db, workspaceId, "admin");
        await joinFixtureTeam(db, workspaceId, other.actor?.userId ?? "");
        return { other, teamId: await fixtureTeam(db, workspaceId) };
      },
      /** An input let in from the limited channel: the release it met has no Bash. */
      sendFromLimited: async (message: string, sequence: number) => {
        await send(message);
        await db
          .update(schema.turns)
          .set({ callerChannel: CHANNEL })
          .where(
            sql`${schema.turns.sessionId} = ${sessionId} and ${schema.turns.sequence} = ${sequence}`,
          );
      },
      /** The agent saved with Bash added: the release made active. */
      activateWithBash: () =>
        activated(
          relA,
          { tools: withBash },
          { effectiveTools: { tools: withBash, mcp: [] } },
        ),
      key: (release: string) =>
        `release-unapplied:${thread.workspaceId}:${sessionId}:${release}:${thread.linkId}`,
    };
  }

  test("keeps its release while a turn in line came from where a caller limit denies a tool the active release adds, is told once, and is pinned once no such turn waits", async () => {
    const scene = await sessionWithoutBash();
    const { sessionId, relA, worker, send, sendFromLimited, key } = scene;
    await scene.denyBash({ targetKind: "channel", channelId: CHANNEL });
    const relB = await scene.activateWithBash();
    await send("from anyone");
    await sendFromLimited("from the limited channel", 3);

    // The limited turn is second in line: any turn waiting holds the pin.
    expect((await poll(worker)).input?.message).toBe("from anyone");
    expect(await pinned(sessionId)).toEqual({
      release: relA,
      model: "claude-sonnet-5",
      unapplied: relB,
      reason: "caller_limited",
    });
    expect(await told(sessionId)).toEqual([key(relB)]);

    await finish(worker, "2");
    const limited = await poll(worker);
    expect(limited.input?.message).toBe("from the limited channel");
    await finish(worker, "3");
    await sendFromLimited("from the limited channel again", 4);
    expect((await poll(worker)).input?.message).toBe(
      "from the limited channel again",
    );
    // Run on the release they were let in for, none refused, told no more.
    expect(await turnsOf(sessionId)).toEqual([
      { status: "completed", release: relA },
      { status: "completed", release: relA },
      { status: "completed", release: relA },
      { status: "running", release: relA },
    ]);
    expect(await told(sessionId)).toHaveLength(1);

    await finish(worker, "4");
    await send("from anyone, later");
    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await pinned(sessionId)).toEqual({
      release: relB,
      model: "claude-sonnet-5",
      unapplied: null,
      reason: null,
    });
    expect(await told(sessionId)).toHaveLength(1);
  });

  test("keeps its release while a turn in line was sent by a member of a team a caller limit denies a tool the active release adds, and is told once", async () => {
    const scene = await sessionWithoutBash();
    const { sessionId, relA, worker, key } = scene;
    // The limit reaches the person who sent the turn, whichever channel they
    // wrote from: it names a team they are on.
    await scene.denyBash({
      targetKind: "team",
      teamId: await scene.requesterTeam(),
    });
    const relB = await scene.activateWithBash();
    await scene.send("from the limited person");

    expect((await poll(worker)).input?.message).toBe("from the limited person");
    expect(await pinned(sessionId)).toEqual({
      release: relA,
      model: "claude-sonnet-5",
      unapplied: relB,
      reason: "caller_limited",
    });
    expect(await told(sessionId)).toEqual([key(relB)]);
  });

  test("keeps its release while the turn first in line is the limited one, with a turn no limit reaches behind it", async () => {
    const scene = await sessionWithoutBash();
    const { sessionId, relA, worker, key } = scene;
    await scene.denyBash({ targetKind: "channel", channelId: CHANNEL });
    const relB = await scene.activateWithBash();
    await scene.sendFromLimited("from the limited channel", 2);
    await scene.send("from anyone, behind it");

    // Every turn in line is judged, not only the one that joined last.
    expect((await poll(worker)).input?.message).toBe(
      "from the limited channel",
    );
    expect(await pinned(sessionId)).toEqual({
      release: relA,
      model: "claude-sonnet-5",
      unapplied: relB,
      reason: "caller_limited",
    });
    expect(await told(sessionId)).toEqual([key(relB)]);
  });

  // Each turn is judged by the person who sent it: a limit on a team reaches
  // one sender of the line, not the first or the last one's turns for all.
  test.each([
    {
      order: "an unlimited sender first, the limited one behind",
      limitedFirst: false,
    },
    {
      order: "the limited sender first, an unlimited one behind",
      limitedFirst: true,
    },
  ])(
    "keeps its release while two senders have turns in line, $order",
    async ({ limitedFirst }) => {
      const scene = await sessionWithoutBash();
      const { sessionId, relA, worker, send, key } = scene;
      const { other, teamId } = await scene.teamMember();
      await scene.denyBash({ targetKind: "team", teamId });
      const relB = await scene.activateWithBash();
      if (limitedFirst) {
        await send("from the limited sender", other);
        await send("from the unlimited sender");
      } else {
        await send("from the unlimited sender");
        await send("from the limited sender", other);
      }

      expect((await poll(worker)).input?.message).toBe(
        limitedFirst ? "from the limited sender" : "from the unlimited sender",
      );
      expect(await pinned(sessionId)).toEqual({
        release: relA,
        model: "claude-sonnet-5",
        unapplied: relB,
        reason: "caller_limited",
      });
      expect(await told(sessionId)).toEqual([key(relB)]);
    },
  );
});
