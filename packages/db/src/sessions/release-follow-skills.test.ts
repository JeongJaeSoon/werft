import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { RuntimeConfig, SessionExtension } from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  makeFixtureRelease,
  releaseSpecColumns,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

/**
 * A session runs the skills its agent gives it as they are when each turn
 * starts, as it runs the agent's active release: a skill turned on, off or
 * to another version reaches the session at its next turn, and the turn a
 * worker holds ends with the skills it claimed.
 */

const OWNER = testCaller(randomUUID());
const LIMITS = { storageLimitBytes: 1e15 };
const OPUS = "claude-opus-5";
const READ = { settings_generation: Number.MAX_SAFE_INTEGER };
const DRAINING = { input: null, draining: true };
// How this host's runtimes take a skill. The skills here carry none for the
// model to call, so no tool is asked for.
const SKILL_CALLING = () => ({ tool: null, names: "skill_only" as const });

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL, OPUS],
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
      ...READ,
    }),
    { skillCalling: SKILL_CALLING },
  );
});

afterEach(async () => {
  await client.close();
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The agent a release belongs to, its workspace, and an admin of it. */
async function agentOf(releaseId: string) {
  const [row] = await db
    .select({
      agentId: schema.agents.id,
      workspaceId: schema.agents.workspaceId,
    })
    .from(schema.agentReleases)
    .innerJoin(
      schema.agents,
      eq(schema.agents.id, schema.agentReleases.agentId),
    )
    .where(eq(schema.agentReleases.id, releaseId));
  if (!row) throw new Error("release vanished");
  const admin = idOf(await person(db, row.workspaceId, "admin"));
  return { ...row, admin };
}

type Agent = Awaited<ReturnType<typeof agentOf>>;

/** An approved version of the skill `name`, its current one unless told. */
async function version(
  agent: Agent,
  name: string,
  current = true,
): Promise<SessionExtension> {
  const id = randomUUID();
  const digest = sha256(randomUUID());
  const earlier = await db
    .select({ id: schema.extensionBundles.id })
    .from(schema.extensionBundles)
    .where(
      and(
        eq(schema.extensionBundles.workspaceId, agent.workspaceId),
        eq(schema.extensionBundles.name, name),
      ),
    );
  if (current) {
    await db
      .update(schema.extensionBundles)
      .set({ current: false })
      .where(
        and(
          eq(schema.extensionBundles.workspaceId, agent.workspaceId),
          eq(schema.extensionBundles.name, name),
        ),
      );
  }
  await db.insert(schema.extensionBundles).values({
    id,
    workspaceId: agent.workspaceId,
    name,
    digest,
    label: name,
    source: "upload",
    sizeBytes: 10,
    manifest: { slug: name, skills: [] },
    review: "approved",
    registeredBy: agent.admin,
    reviewedBy: agent.admin,
    reviewedAt: new Date(),
    version: earlier.length + 1,
    current,
  });
  return { bundle_id: id, name, digest, scope: "agent" };
}

/** Turns the skill on for the agent, following its current version. */
async function turnOn(agent: Agent, name: string): Promise<void> {
  await db.insert(schema.extensionAttachments).values({
    id: randomUUID(),
    workspaceId: agent.workspaceId,
    scope: "agent",
    agentId: agent.agentId,
    bundleId: null,
    follows: true,
    name,
    mode: "required",
    createdBy: agent.admin,
  });
}

async function turnOff(agent: Agent, name: string): Promise<void> {
  await db
    .delete(schema.extensionAttachments)
    .where(
      and(
        eq(schema.extensionAttachments.agentId, agent.agentId),
        eq(schema.extensionAttachments.name, name),
      ),
    );
}

async function queuedSession(
  agentReleaseId: string,
  extensions: SessionExtension[] = [],
): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId,
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    extensions,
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

async function claim(sessionId: string, through = gateway) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await through.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  return { claimed, worker: workerOf(claimed, launch.executionId) };
}

const poll = (worker: TestWorker, through = gateway) =>
  through.nextInput(worker.principal, worker.scope);

/** The worker takes the turn first in line and ends it, with a checkpoint. */
async function runTurn(worker: TestWorker, through = gateway) {
  const held = await poll(worker, through);
  const turnId = held.input?.turn_id;
  if (turnId === undefined) throw new Error("no turn handed over");
  const revision = Number(turnId) - 1;
  await through.finalize(worker.principal, {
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

/** What the session holds of its agent's settings, and what it could not. */
async function held(sessionId: string) {
  const [row] = await db
    .select({
      release: schema.sessions.agentReleaseId,
      model: schema.sessions.model,
      extensions: schema.sessions.extensions,
      unapplied: schema.sessions.releaseUnappliedId,
      reason: schema.sessions.releaseUnappliedReason,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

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

/** Each attempt of the session, oldest first. */
async function attemptsOf(sessionId: string) {
  return db
    .select({ id: schema.attempts.id })
    .from(schema.attempts)
    .where(eq(schema.attempts.sessionId, sessionId))
    .orderBy(asc(schema.attempts.startedAt));
}

/** A skill as a claim's config names it. */
const claimed = ({ name, digest, scope }: SessionExtension) => ({
  name,
  digest,
  scope,
});

describe("a session whose agent's skills changed while its worker ran a turn", () => {
  test("ends that turn with the skills it claimed; the worker's next poll pins the session to the agent's skills and sends the worker away, and the next claim runs the waiting turn with them", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    const turn = await poll(first.worker);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    // Mid-turn the session keeps what it holds.
    expect((await held(sessionId)).extensions).toEqual([]);
    await gateway.finalize(first.worker.principal, {
      ...first.worker.scope,
      turn_id: turn.input?.turn_id ?? "",
      finalize_key: `${first.worker.scope.attempt_id}:1`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `manifests/${sessionId}/0`,
        manifest_sha256: sha256(`${sessionId}:0`),
      },
    });
    await send(sessionId, "second input");

    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await held(sessionId)).toEqual({
      release: relA,
      model: TEST_MODEL,
      extensions: [research],
      unapplied: null,
      reason: null,
    });
    expect(await moves(sessionId)).toEqual([
      { from: relA, to: relA, attemptId: first.claimed.attempt_id },
    ]);

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.extensions).toEqual([
      claimed(research),
    ]);
    expect((await poll(second.worker)).input?.message).toBe("second input");
    // The checkpoint of the first turn was made with no skill: the config it
    // ran is offered as it was.
    expect(second.claimed.restore).toMatchObject({ revision: 0 });
    const ran = first.claimed.runtime_config;
    expect(second.claimed.restore_runtime_configs).toContainEqual({
      ...ran,
      provider: {
        ...ran.provider,
        auth: second.claimed.runtime_config.provider.auth,
      },
    });
    expect(await moves(sessionId)).toHaveLength(1);
  });

  test("hands a worker it sent away no turn when that worker asks again, its answer lost", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    await version(agent, "research");
    await turnOn(agent, "research");
    await send(sessionId, "second input");
    expect(await poll(worker)).toMatchObject(DRAINING);

    expect(await poll(worker)).toMatchObject(DRAINING);
    expect(await moves(sessionId)).toHaveLength(1);
  });

  test("hands the turn the worker already holds again, with the skills it claimed", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    const turn = await poll(worker);
    await version(agent, "research");
    await turnOn(agent, "research");

    expect((await poll(worker)).input?.turn_id).toBe(turn.input?.turn_id);
    expect((await held(sessionId)).extensions).toEqual([]);
  });
});

describe("a session with no worker when its agent's skills changed", () => {
  test("is pinned to the skill's new version by the claim that binds its next worker, which takes the waiting turn at once", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const before = await version(agent, "research");
    await turnOn(agent, "research");
    const sessionId = await queuedSession(relA, [before]);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    const after = await version(agent, "research");
    await send(sessionId, "second input");

    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.extensions).toEqual([claimed(after)]);
    expect((await poll(second.worker)).input?.message).toBe("second input");
    expect((await held(sessionId)).extensions).toEqual([after]);
    expect(await attemptsOf(sessionId)).toHaveLength(2);
    // The config the first turn ran is kept with the version it ran.
    expect(second.claimed.restore_runtime_configs?.[0]?.extensions).toEqual([
      claimed(before),
    ]);
    expect(await moves(sessionId)).toEqual([
      { from: relA, to: relA, attemptId: null },
    ]);
  });

  test("runs without a skill turned off, and still offers the config it ran with that skill", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    const sessionId = await queuedSession(relA, [research]);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    await turnOff(agent, "research");
    await send(sessionId, "second input");

    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.extensions).toBeUndefined();
    expect((await held(sessionId)).extensions).toEqual([]);
    expect(second.claimed.restore_runtime_configs?.[0]?.extensions).toEqual([
      claimed(research),
    ]);
    // Kept with its own skills, the config is offered with those only.
    expect(
      (second.claimed.restore_runtime_configs ?? []).filter(
        (config) => config.extensions === undefined,
      ),
    ).toEqual([]);
  });

  test("moves its release and its skills in one move when both changed", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "second input");

    const second = await claim(sessionId);
    expect(second.claimed.runtime_config).toMatchObject({
      model: OPUS,
      extensions: [claimed(research)],
    });
    expect(await held(sessionId)).toMatchObject({
      release: relB,
      model: OPUS,
      extensions: [research],
    });
    expect(await moves(sessionId)).toEqual([
      { from: relA, to: relB, attemptId: null },
    ]);
  });
});

describe("a turn boundary that leaves the skills as they are", () => {
  test("a session already holding the agent's skills keeps its worker, which takes the next turn, and nothing is recorded", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    const sessionId = await queuedSession(relA, [research]);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    await send(sessionId, "second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await held(sessionId)).toEqual({
      release: relA,
      model: TEST_MODEL,
      extensions: [research],
      unapplied: null,
      reason: null,
    });
    expect(await moves(sessionId)).toEqual([]);
    expect(await attemptsOf(sessionId)).toHaveLength(1);
  });

  test("a session holding two skills keeps its worker at the next boundary: the list it holds is the agent's, in the agent's order", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    const research = await version(agent, "research");
    const review = await version(agent, "review");
    await turnOn(agent, "research");
    await turnOn(agent, "review");
    await send(sessionId, "second input");
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    const pinned = (await held(sessionId)).extensions as SessionExtension[];
    expect(pinned).toHaveLength(2);
    expect(pinned).toEqual(expect.arrayContaining([research, review]));
    await confirmExecutionGone(db, first.worker.executionId);

    const second = await claim(sessionId);
    await runTurn(second.worker);
    await send(sessionId, "third input");

    expect((await poll(second.worker)).input?.message).toBe("third input");
    expect((await held(sessionId)).extensions).toEqual(pinned);
    expect(await moves(sessionId)).toHaveLength(1);
    expect(await attemptsOf(sessionId)).toHaveLength(2);
  });

  test("a preview session keeps the skills it was started with", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    await send(sessionId, "second input");
    // Marked on the row: only an agent's admin starts or writes to one.
    await db
      .update(schema.sessions)
      .set({ preview: true })
      .where(eq(schema.sessions.id, sessionId));
    await version(agent, "research");
    await turnOn(agent, "research");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect((await held(sessionId)).extensions).toEqual([]);
  });

  test("a host that does not say how its runtimes take skills pins no skill: the worker keeps the turn", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const plain = testWorkerGateway(
      db,
      testSessionCatalog({
        models: [TEST_MODEL],
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
        ...READ,
      }),
    );
    const sessionId = await queuedSession(relA);
    const { worker } = await claim(sessionId, plain);
    await runTurn(worker, plain);
    await version(agent, "research");
    await turnOn(agent, "research");
    await send(sessionId, "second input");

    expect((await poll(worker, plain)).input?.message).toBe("second input");
    expect((await held(sessionId)).extensions).toEqual([]);
    expect(await moves(sessionId)).toEqual([]);
  });
});

describe("a session whose agent's skills cannot be loaded", () => {
  test("carries on with the skills it holds on the worker it has, is told once, and is clear of it once the skills are put right", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    const sessionId = await queuedSession(relA, [research]);
    const thread = await fixtureSessionThread(db, sessionId);
    const { worker } = await claim(sessionId);
    await runTurn(worker);
    // Required, and following a skill that has no current version.
    await db
      .update(schema.extensionBundles)
      .set({ current: false })
      .where(eq(schema.extensionBundles.id, research.bundle_id));
    await send(sessionId, "second input");

    expect((await poll(worker)).input?.message).toBe("second input");
    expect(await held(sessionId)).toEqual({
      release: relA,
      model: TEST_MODEL,
      extensions: [research],
      unapplied: relA,
      reason: "skills_unresolved",
    });
    expect(await moves(sessionId)).toEqual([]);
    const told = async () =>
      (
        await db
          .select({ dedupeKey: schema.slackOutbox.dedupeKey })
          .from(schema.slackOutbox)
          .where(eq(schema.slackOutbox.sessionId, sessionId))
      ).map((row) => row.dedupeKey);
    const key = `release-unapplied:${thread.workspaceId}:${sessionId}:${relA}:${thread.linkId}`;
    expect(await told()).toEqual([key]);

    await runTurn(worker);
    await send(sessionId, "third input");
    expect((await poll(worker)).input?.message).toBe("third input");
    expect(await told()).toEqual([key]);

    await db
      .update(schema.extensionBundles)
      .set({ current: true })
      .where(eq(schema.extensionBundles.id, research.bundle_id));
    await runTurn(worker);
    await send(sessionId, "fourth input");
    expect((await poll(worker)).input?.message).toBe("fourth input");
    expect(await held(sessionId)).toMatchObject({
      extensions: [research],
      unapplied: null,
      reason: null,
    });
  });
});

describe("a session this host cannot run, whose agent's skills changed", () => {
  /** A host whose connection no longer offers the session's model. */
  const withoutHeldModel = () =>
    testWorkerGateway(
      db,
      testSessionCatalog({
        models: [OPUS],
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
        ...READ,
      }),
      { skillCalling: SKILL_CALLING },
    );

  test("is given up on by the first claim, its skills not moved and nothing recorded: a move of the skills alone leaves it as unrunnable here", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    await version(agent, "research");
    await turnOn(agent, "research");
    const launch = await launchSession(db, { sessionId });

    await expect(
      withoutHeldModel().bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce: launch.nonce },
        },
      ),
    ).rejects.toMatchObject({ code: "CATALOG_MISMATCH" });
    expect(await held(sessionId)).toEqual({
      release: relA,
      model: TEST_MODEL,
      extensions: [],
      unapplied: null,
      reason: null,
    });
    expect(await moves(sessionId)).toEqual([]);
  });

  test("is pinned to an active release this host runs by that claim, with the agent's skills, in one move", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    const relB = await activated(relA, { model: OPUS });

    const { claimed: bound } = await claim(sessionId, withoutHeldModel());
    expect(bound.runtime_config).toMatchObject({
      model: OPUS,
      extensions: [claimed(research)],
    });
    expect(await held(sessionId)).toMatchObject({
      release: relB,
      model: OPUS,
      extensions: [research],
    });
    expect(await moves(sessionId)).toEqual([
      { from: relA, to: relB, attemptId: null },
    ]);
  });
});

describe("a config kept with no skills, the session's skills moved since", () => {
  test("still restores a checkpoint made with none after the skills moved twice: it is offered with none as well as with the skills now", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const sessionId = await queuedSession(relA);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    const before = await version(agent, "research");
    await turnOn(agent, "research");
    await send(sessionId, "second input");
    const second = await claim(sessionId);
    expect(second.claimed.runtime_config.extensions).toEqual([claimed(before)]);
    await runTurn(second.worker);
    await confirmExecutionGone(db, second.worker.executionId);
    const after = await version(agent, "research");
    await send(sessionId, "third input");

    const third = await claim(sessionId);
    expect(third.claimed.runtime_config.extensions).toEqual([claimed(after)]);
    const ran = first.claimed.runtime_config;
    expect(ran.extensions).toBeUndefined();
    expect(third.claimed.restore_runtime_configs).toContainEqual({
      ...ran,
      provider: {
        ...ran.provider,
        auth: third.claimed.runtime_config.provider.auth,
      },
    });
    expect(await moves(sessionId)).toHaveLength(2);
  });
});

describe("a config kept before a session's skills could move", () => {
  test("is offered both with the skills the session holds and with none: nothing tells which it ran", async () => {
    const relA = await makeFixtureRelease(db);
    const agent = await agentOf(relA);
    const research = await version(agent, "research");
    await turnOn(agent, "research");
    const sessionId = await queuedSession(relA, [research]);
    const first = await claim(sessionId);
    await runTurn(first.worker);
    await confirmExecutionGone(db, first.worker.executionId);
    // A release that moved only the model, kept the way a build before kept
    // it: no skill list.
    const relB = await activated(relA, { model: OPUS });
    await send(sessionId, "second input");
    const second = await claim(sessionId);
    await runTurn(second.worker);
    await confirmExecutionGone(db, second.worker.executionId);
    const [row] = await db
      .select({ legacy: schema.sessions.legacyRuntimeConfigs })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    const kept = (row?.legacy as RuntimeConfig[]).map(
      ({ extensions: _extensions, ...rest }) => rest,
    );
    expect(kept).not.toHaveLength(0);
    await db
      .update(schema.sessions)
      .set({ legacyRuntimeConfigs: kept })
      .where(eq(schema.sessions.id, sessionId));
    expect((await held(sessionId)).release).toBe(relB);
    await send(sessionId, "third input");

    const { claimed: again } = await claim(sessionId);
    const offered = (again.restore_runtime_configs ?? []).filter(
      (config) => config.model === TEST_MODEL,
    );
    expect(offered.map((config) => config.extensions)).toContainEqual([
      claimed(research),
    ]);
    expect(offered.map((config) => config.extensions)).toContainEqual(
      undefined,
    );
  });
});

/**
 * Another release of the agent `earlier` belongs to, made active: what an
 * admin's save does.
 */
async function activated(
  earlier: string,
  spec: Parameters<typeof releaseSpecColumns>[0],
): Promise<string> {
  const [row] = await db
    .select()
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, earlier));
  if (!row) throw new Error("release vanished");
  const id = `sha256:${sha256(randomUUID())}`;
  await db
    .insert(schema.agentReleases)
    .values({ ...row, id, ...releaseSpecColumns(spec) });
  await db
    .update(schema.agents)
    .set({ activeReleaseId: id })
    .where(eq(schema.agents.id, row.agentId));
  return id;
}
