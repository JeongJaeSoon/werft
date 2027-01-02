import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { PlatformPrompt } from "@werft-ai/contracts";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  hashWorkerToken,
  type LaunchIntent,
  runScheduler,
  type SchedulerLogger,
  WARM_BOOT_GENERATION,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agentVersions,
  events,
  executions,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
  workspaces,
} from "./schema.ts";
import { availableActions } from "./sessions/available-actions.ts";
import { enqueueWithin } from "./sessions/enqueue.ts";
import { startupFailedAttention } from "./sessions/restore-failures.ts";
import { WORKER_WAIT_MS } from "./sessions/worker-wait.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import {
  insertUnreservedLaunch,
  planLaunchFor,
  TEST_QUEUE,
} from "./testing/launches.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testClaimCatalog,
} from "./testing/spec-pins.ts";

/**
 * The claim lifecycle end to end, on the real store and the real claim:
 * the scheduler drives a fake provider, and a worker presents the nonce the
 * provider was created with, the way the gateway's bootstrapClaim does.
 */

const REPOSITORY = {
  repositoryId: "repo-a",
  url: "https://example.invalid/repo.git",
  branch: "main",
};
/** What this host runs: the test connection and the one repository. */
const RUNNABLE = testClaimCatalog([REPOSITORY]);
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 };
const MINUTE_MS = 60_000;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
let work: ReturnType<typeof createPostgresWorkerUnitOfWork>;

/** A provider that holds each container's nonce the way its env would. */
class NonceHoldingBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  readonly containers = new Map<
    string,
    { intent: LaunchIntent; nonce: string; state: "running" | "terminated" }
  >();
  readonly ensured: LaunchIntent[] = [];
  /** Throws after the credential is minted, like a create that failed. */
  failNextCreate = false;
  /** Containers an isolation contract bump left behind. */
  readonly stale = new Set<string>();
  /** Runs when a terminate has removed its container, before it returns. */
  onTerminated: (() => Promise<void>) | undefined;

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string): Promise<string> {
    return `sha256:${reference}`;
  }

  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    this.ensured.push(intent);
    const key = keyOf(intent);
    const existing = this.containers.get(key);
    if (existing) return { created: false, providerRef: key, state: "running" };
    const nonce = await intent.issueBootstrapNonce();
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("create failed");
    }
    this.containers.set(key, { intent, nonce, state: "running" });
    return { created: true, providerRef: key, state: "running" };
  }

  async inspect(ref: ExecutionRef): Promise<ExecutionObservation> {
    const container = this.containers.get(keyOf(ref));
    return container
      ? {
          found: true,
          observedAt: new Date(),
          providerRef: keyOf(ref),
          state: container.state,
          ...(this.stale.has(keyOf(ref)) ? { stale: true } : {}),
        }
      : {
          found: false,
          observedAt: new Date(),
          providerRef: null,
          state: "unknown",
        };
  }

  async listManaged() {
    return [...this.containers.values()].map(({ intent, state }) => ({
      current: !this.stale.has(keyOf(intent)),
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef: keyOf(intent),
      sessionId: intent.sessionId,
      state,
    }));
  }

  async terminate(ref: ExecutionRef) {
    if (!this.containers.delete(keyOf(ref))) {
      return { outcome: "absent" as const };
    }
    await this.onTerminated?.();
    return { outcome: "terminated" as const, providerRef: keyOf(ref) };
  }

  nonceOf(ref: ExecutionRef): string {
    const container = this.containers.get(keyOf(ref));
    if (!container) throw new Error(`no container for ${keyOf(ref)}`);
    return container.nonce;
  }

  /** Its worker found nothing to claim and exited. */
  exit(ref: ExecutionRef): void {
    const container = this.containers.get(keyOf(ref));
    if (!container) throw new Error(`no container for ${keyOf(ref)}`);
    container.state = "terminated";
  }
}

function keyOf(ref: ExecutionRef): string {
  return `${ref.executionId}#${ref.generation}`;
}

const silent: SchedulerLogger = {
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

function pass(
  backend: ExecutionBackend,
  options: { launchFailureLimit?: number } = {},
) {
  return runScheduler({
    backend,
    image: "worker:test",
    installedIsolation: { standard: true, highest: false },
    logger: silent,
    resources: RESOURCES,
    slotLimit: 10,
    store,
    ...options,
  });
}

/** A release whose runtime_config_snapshot is `snapshot`. */
async function releaseWith(
  snapshot: unknown,
  card: Record<string, unknown> = {},
): Promise<string> {
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const id = `rel-${crypto.randomUUID()}`;
  await db.insert(workspaces).values({ id: workspaceId, slug: id, name: id });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "bot",
    name: "bot",
  });
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: {
      role: "r",
      instructions: "i",
      model: "m",
      capabilities: {},
      ...card,
    },
    contentSha256: "0".repeat(64),
  });
  await db.insert(agentReleases).values({
    id,
    agentId,
    versionId,
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: snapshot,
    effectiveTools: [],
  });
  return id;
}

/**
 * A session with one queued turn, waiting for a launch, pinned on the test
 * connection (the spec every test release holds).
 */
async function queuedSession(
  partition = "default",
  agentReleaseId: string | null = null,
  pin = sessionPinColumns(),
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    admissionState: "active",
    agentReleaseId,
    ...pin,
    branch: REPOSITORY.branch,
    id,
    ownerId: "owner-a",
    partition,
    repoUrl: REPOSITORY.url,
    repositoryId: REPOSITORY.repositoryId,
  });
  await db.insert(turns).values({
    message: "hello",
    sequence: 1,
    sessionId: id,
    status: "queued",
  });
  await db.insert(unassignedSessions).values({ sessionId: id, partition });
  return id;
}

/** By a worker that announced nothing, unless `announced` says what it did. */
function claim(
  ref: ExecutionRef,
  nonce: string,
  announced: { qualifiedExtensionNames?: true } = {},
) {
  return work.claimAtomic({
    ...announced,
    attemptId: `att-${crypto.randomUUID()}`,
    settingsGeneration: null,
    unsettledRepositoryIds: new Set(),
    unsettledConnectionIds: new Set(),
    budget: { costUsd: 1_000, tokens: null },
    credentialHash: hashWorkerToken(`wkt-${crypto.randomUUID()}`),
    credentialTtlMs: 60_000,
    egress: {
      providerHash: hashWorkerToken(`wep-${crypto.randomUUID()}`),
      repositoryHash: hashWorkerToken(`wer-${crypto.randomUUID()}`),
      objectStoreHash: hashWorkerToken(`weo-${crypto.randomUUID()}`),
      bindingsOf: () => ({
        provider: "provider",
        repository: "repository",
        object_store: "sessions/s/",
      }),
    },
    executionGeneration: ref.generation,
    executionId: ref.executionId,
    leaseTtlMs: 60_000,
    nonceHash: hashWorkerToken(nonce),
    now: new Date(),
    runnable: RUNNABLE,
  });
}

async function launchesOf(sessionId: string) {
  return db
    .select()
    .from(workerLaunches)
    .where(eq(workerLaunches.sessionId, sessionId))
    .orderBy(workerLaunches.generation);
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async (text: string) => {
        const result = await client.query<Record<string, unknown>>(text);
        return { rows: result.rows };
      },
      release: () => undefined,
      on: () => undefined,
      off: () => undefined,
    }),
  });
  work = createPostgresWorkerUnitOfWork(db);
});

afterEach(async () => {
  await client.close();
});

describe("claim lifecycle", () => {
  test("the binding carries the release's answer language: only ko, en or ja; follow-user, a release before the field, an unknown value and no release all bind none", async () => {
    const languageBound = async (agentReleaseId: string | null) => {
      const backend = new NonceHoldingBackend();
      await queuedSession("default", agentReleaseId);
      const [ref] = (await pass(backend)).launched;
      if (!ref) throw new Error("nothing launched");
      const bound = await claim(ref, backend.nonceOf(ref));
      if (bound.outcome !== "claimed") throw new Error(bound.outcome);
      return bound.binding.releaseLanguage;
    };
    expect(await languageBound(null)).toBeNull();
    for (const language of ["ko", "en", "ja"] as const) {
      expect(
        await languageBound(await releaseWith({ tools: [], language })),
      ).toBe(language);
    }
    expect(
      await languageBound(
        await releaseWith({ tools: [], language: "follow-user" }),
      ),
    ).toBeNull();
    expect(await languageBound(await releaseWith({ tools: [] }))).toBeNull();
    expect(
      await languageBound(await releaseWith({ tools: [], language: "fr" })),
    ).toBeNull();
  });

  test("the binding says the release follows the person's language only for a stored follow-user", async () => {
    const followsBound = async (agentReleaseId: string | null) => {
      const backend = new NonceHoldingBackend();
      await queuedSession("default", agentReleaseId);
      const [ref] = (await pass(backend)).launched;
      if (!ref) throw new Error("nothing launched");
      const bound = await claim(ref, backend.nonceOf(ref));
      if (bound.outcome !== "claimed") throw new Error(bound.outcome);
      return bound.binding.followsUserLanguage === true;
    };
    expect(
      await followsBound(
        await releaseWith({ tools: [], language: "follow-user" }),
      ),
    ).toBe(true);
    expect(await followsBound(null)).toBe(false);
    for (const card of [{ tools: [] }, { tools: [], language: "ko" }]) {
      expect(await followsBound(await releaseWith(card))).toBe(false);
    }
  });

  test("the binding skips the WebFetch host check unless the session's workspace stored true", async () => {
    const skipped = async (settings: Record<string, unknown> | null) => {
      const backend = new NonceHoldingBackend();
      const sessionId = await queuedSession();
      if (settings !== null) {
        const workspaceId = crypto.randomUUID();
        await db
          .insert(workspaces)
          .values({ id: workspaceId, slug: workspaceId, name: "w", settings });
        await db
          .update(sessions)
          .set({ workspaceId })
          .where(eq(sessions.id, sessionId));
      }
      const [ref] = (await pass(backend)).launched;
      if (!ref) throw new Error("nothing launched");
      const bound = await claim(ref, backend.nonceOf(ref));
      if (bound.outcome !== "claimed") throw new Error(bound.outcome);
      return bound.binding.skipWebFetchPreflight;
    };
    expect(await skipped(null)).toBe(false);
    expect(await skipped({})).toBe(true);
    expect(await skipped({ web_fetch_preflight: true })).toBe(false);
    expect(await skipped({ web_fetch_preflight: "true" })).toBe(true);
    expect(await skipped({ web_fetch_preflight: false })).toBe(true);
  });

  test("[보안] the binding turns WebSearch off unless the workspace has it on and the release's agent is not off", async () => {
    const off = async (workspaceOn: boolean, agentOff: boolean) => {
      const backend = new NonceHoldingBackend();
      const releaseId = await releaseWith({ tools: [] });
      const [release] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      const [agent] = await db
        .select({ workspaceId: schema.agents.workspaceId })
        .from(schema.agents)
        .where(eq(schema.agents.id, release?.agentId ?? ""));
      const workspaceId = agent?.workspaceId ?? "";
      await db
        .update(workspaces)
        .set({ settings: { web_search: workspaceOn } })
        .where(eq(workspaces.id, workspaceId));
      await db
        .update(schema.agents)
        .set({ webSearchOff: agentOff })
        .where(eq(schema.agents.id, release?.agentId ?? ""));
      const sessionId = await queuedSession("default", releaseId);
      await db
        .update(sessions)
        .set({ workspaceId })
        .where(eq(sessions.id, sessionId));
      const [ref] = (await pass(backend)).launched;
      if (!ref) throw new Error("nothing launched");
      const bound = await claim(ref, backend.nonceOf(ref));
      if (bound.outcome !== "claimed") throw new Error(bound.outcome);
      await client.query("DELETE FROM unassigned_sessions");
      return bound.binding.webSearchOff;
    };
    expect(await off(true, false)).toBe(false);
    expect(await off(true, true)).toBe(true);
    expect(await off(false, false)).toBe(true);
    expect(await off(false, true)).toBe(true);
  });

  test("the binding carries the session's own spec, verified, and a pin that does not verify is never run as a guess", async () => {
    const bindingOf = async (pin: ReturnType<typeof sessionPinColumns>) => {
      const backend = new NonceHoldingBackend();
      await queuedSession(
        "default",
        await releaseWith({ model: TEST_MODEL, tools: ["Read"] }),
        pin,
      );
      const [ref] = (await pass(backend)).launched;
      if (!ref) throw new Error("nothing launched");
      return claim(ref, backend.nonceOf(ref));
    };
    // A release's own spec, as a session of it holds it.
    const own = await bindingOf(sessionPinColumns());
    if (own.outcome !== "claimed") throw new Error(own.outcome);
    expect(own.binding.spec.connection.id).toBe(TEST_CONNECTION_ID);
    expect(own.binding.model).toBe(TEST_MODEL);
    expect(own.binding.specDigest).toBe(releaseSpecColumns().specDigest);
    // The session's spec, not the release's.
    await client.query("DELETE FROM unassigned_sessions");
    const auto = await bindingOf(
      sessionPinColumns(TEST_MODEL, { permission_mode: "auto" }),
    );
    if (auto.outcome !== "claimed") throw new Error(auto.outcome);
    expect(auto.binding.spec.permission_mode).toBe("auto");
    // A pin whose digest does not hold is a broken row, not a spec.
    await client.query("DELETE FROM unassigned_sessions");
    await expect(
      bindingOf({
        ...sessionPinColumns(),
        specDigest: `sha256:${"0".repeat(64)}`,
      }),
    ).rejects.toThrow(/no spec that verifies/);
  });

  test("the binding carries the session row's platform prompt as stored, and none for a revision 0 row", async () => {
    const promptBound = async (prompt: PlatformPrompt | null) => {
      const backend = new NonceHoldingBackend();
      const sessionId = await queuedSession("default");
      await db
        .update(sessions)
        .set({ platformPrompt: prompt })
        .where(eq(sessions.id, sessionId));
      const [ref] = (await pass(backend)).launched;
      if (!ref) throw new Error("nothing launched");
      const bound = await claim(ref, backend.nonceOf(ref));
      if (bound.outcome !== "claimed") throw new Error(bound.outcome);
      return bound.binding.platformPrompt;
    };
    const prompt: PlatformPrompt = {
      prompt_revision: 1,
      agent_identity: { name: "code-review", description: "Reviews" },
      origin_surface: "slack_dm",
      language: "en",
      repository: "acme/app",
    };
    expect(await promptBound(null)).toBeNull();
    expect(await promptBound(prompt)).toEqual(prompt);
  });

  test("a claimed execution lost after its claim comes back as the next generation with a new nonce; the old nonce claims nothing", async () => {
    const backend = new NonceHoldingBackend();
    const sessionId = await queuedSession();

    const first = await pass(backend);
    expect(first.launched).toHaveLength(1);
    const [gen1] = first.launched;
    if (!gen1) throw new Error("nothing launched");
    const oldNonce = backend.nonceOf(gen1);
    expect((await claim(gen1, oldNonce)).outcome).toBe("claimed");

    // The worker dies and takes its container with it, after the claim.
    backend.containers.delete(keyOf(gen1));
    const second = await pass(backend);

    // The spent launch is closed and never re-created under its own
    // identity. It died before asking for input, so the session it gave back
    // waits out a startup backoff and is then launched again one
    // generation on.
    expect(second.terminatedObserved).toEqual([gen1]);
    expect(second.reensured).toEqual([]);
    expect(second.launched).toEqual([]);
    await db
      .update(sessions)
      .set({ restoreRetryAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(sessions.id, sessionId));
    const third = await pass(backend);
    expect(third.launched).toHaveLength(1);
    const [gen2] = third.launched;
    if (!gen2) throw new Error("nothing relaunched");
    expect(gen2.generation).toBe(gen1.generation + 1);
    expect(gen2.executionId).not.toBe(gen1.executionId);
    const newNonce = backend.nonceOf(gen2);
    expect(newNonce).not.toBe(oldNonce);
    const launches = await launchesOf(sessionId);
    expect(launches.map((l) => l.generation)).toEqual([1, 2]);
    expect(launches[0]?.slotReleasedAt).not.toBeNull();
    expect(launches[1]?.slotReleasedAt).toBeNull();
    const [intent1, intent2] = backend.ensured;
    expect(intent2?.operationId).not.toBe(intent1?.operationId);

    // The old nonce opens neither the launch it was issued for nor the new
    // one; only the new nonce binds the new generation.
    expect((await claim(gen1, oldNonce)).outcome).toBe("invalid_credential");
    expect((await claim(gen2, oldNonce)).outcome).toBe("invalid_credential");
    const bound = await claim(gen2, newNonce);
    expect(bound.outcome).toBe("claimed");
    if (bound.outcome !== "claimed") throw new Error("unreachable");
    expect(bound.binding.executionGeneration).toBe(2);
  });

  test("a create that failed before any claim is retried as the same intent, and only the credential it finally holds is accepted", async () => {
    const backend = new NonceHoldingBackend();
    const sessionId = await queuedSession();
    backend.failNextCreate = true;

    const first = await pass(backend);
    expect(first.launched).toEqual([]);
    expect(first.failedLaunches).toHaveLength(1);
    const [ref] = first.failedLaunches;
    if (!ref) throw new Error("nothing attempted");
    // The failure holds the next attempt back; spent here on the
    // database clock rather than waited out.
    await db
      .update(workerLaunches)
      .set({ launchRetryAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(workerLaunches.executionId, ref.executionId));

    const second = await pass(backend);
    expect(second.reensured).toEqual([ref]);
    expect(second.launched).toEqual([]);
    const [failed, retried] = backend.ensured;
    // The same launch: execution, generation and the provider's idempotency
    // key all carry over. The nonce is minted again on the create path, so
    // whatever the failed create was handed is already dead.
    expect(retried?.executionId).toBe(failed?.executionId ?? "");
    expect(retried?.generation).toBe(1);
    expect(retried?.operationId).toBe(failed?.operationId ?? "");
    expect(await launchesOf(sessionId)).toHaveLength(1);

    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("claimed");
  });

  test("a session whose execution in another partition exits idle is signalled back to that partition by its next message", async () => {
    const backend = new NonceHoldingBackend();
    const partition = `p-${crypto.randomUUID()}`;
    const sessionId = await queuedSession(partition);

    const first = await pass(backend);
    const [gen1] = first.launched;
    if (!gen1) throw new Error("nothing launched");
    expect((await launchesOf(sessionId))[0]?.partition).toBe(partition);
    expect((await claim(gen1, backend.nonceOf(gen1))).outcome).toBe("claimed");

    // The turn finishes and the worker exits with nothing left to do: the
    // binding goes away and no signal is left behind.
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    backend.containers.delete(keyOf(gen1));
    expect((await pass(backend)).terminatedObserved).toEqual([gen1]);
    const [idle] = await db
      .select({ executionId: sessions.executionId, podId: sessions.podId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(idle).toEqual({ executionId: null, podId: null });
    expect(
      await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId)),
    ).toEqual([]);

    await db.transaction((tx) =>
      enqueueWithin(tx, { sessionId, payload: { message: "again" } }),
    );
    expect(
      await db
        .select({ partition: unassignedSessions.partition })
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId)),
    ).toEqual([{ partition }]);
  });

  test("a claim never moves a session: a pool worker in another partition cannot take it, even with its signal rewritten there", async () => {
    const first = `p-${crypto.randomUUID()}`;
    const sessionId = await queuedSession(first);
    const second = `p-${crypto.randomUUID()}`;
    await db
      .update(unassignedSessions)
      .set({ partition: second })
      .where(eq(unassignedSessions.sessionId, sessionId));
    const pool = await insertUnreservedLaunch(db, { partition: second });

    expect((await claim(pool, pool.nonce)).outcome).toBe("no_session");
    expect(
      await db
        .select({ partition: sessions.partition, podId: sessions.podId })
        .from(sessions)
        .where(eq(sessions.id, sessionId)),
    ).toEqual([{ partition: first, podId: null }]);
  });

  test("a claimed container an isolation contract bump made stale stays up while its turn runs, and is replaced once the turn has ended", async () => {
    const backend = new NonceHoldingBackend();
    const sessionId = await queuedSession();
    const [gen1] = (await pass(backend)).launched;
    if (!gen1) throw new Error("nothing launched");
    expect((await claim(gen1, backend.nonceOf(gen1))).outcome).toBe("claimed");
    // Its worker is past its first poll and runs the turn.
    await db
      .update(sessions)
      .set({ restoreAttemptId: null })
      .where(eq(sessions.id, sessionId));
    await db
      .update(turns)
      .set({ status: "running" })
      .where(eq(turns.sessionId, sessionId));

    backend.stale.add(keyOf(gen1));
    const draining = await pass(backend);
    expect(draining.draining).toEqual([gen1]);
    expect(draining.replaced).toEqual([]);
    expect(backend.containers.has(keyOf(gen1))).toBe(true);

    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    const replaced = await pass(backend);
    expect(replaced.draining).toEqual([]);
    expect(replaced.drainsOverdue).toEqual([]);
    expect(replaced.replaced).toEqual([gen1]);
    expect(backend.containers.has(keyOf(gen1))).toBe(false);
    const [session] = await db
      .select({
        executionId: sessions.executionId,
        restoreFailureCount: sessions.restoreFailureCount,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session).toEqual({ executionId: null, restoreFailureCount: 0 });
  });

  const QUALIFIED = { qualifiedExtensionNames: true as const };
  /** A session an older worker cannot take on, and what reads and moves it. */
  async function heldByOlderWorkers() {
    const backend = new NonceHoldingBackend();
    const sessionId = await queuedSession();
    const held = eq(sessions.id, sessionId);
    await db
      .update(sessions)
      .set({
        extensions: [
          {
            bundle_id: crypto.randomUUID(),
            name: "source-a:skill",
            digest: "0".repeat(64),
            scope: "agent",
          },
        ],
      })
      .where(held);
    const row = async () => {
      const [found] = await db.select().from(sessions).where(held);
      if (!found) throw new Error("the session vanished");
      return found;
    };
    return {
      backend,
      sessionId,
      row,
      /** Its next launch, once the wait before it is over. */
      async launch() {
        // The launch before it, if any, is taken down here, and its slot comes
        // back; the session is launched for no earlier than its wait allows.
        const [first] = (await pass(backend)).launched;
        if (first) return first;
        await db
          .update(sessions)
          .set({ restoreRetryAt: new Date(Date.now() - 1_000) })
          .where(held);
        const [ref] = (await pass(backend)).launched;
        if (!ref) throw new Error("nothing launched");
        return ref;
      },
      /** An older worker asks for it, and exits as it is refused. */
      async turnedAway(ref: ExecutionRef) {
        const refused = await claim(ref, backend.nonceOf(ref));
        backend.exit(ref);
        return refused.outcome;
      },
      async turnStatuses() {
        const found = await db
          .select({ status: turns.status })
          .from(turns)
          .where(eq(turns.sessionId, sessionId));
        return found.map(({ status }) => status);
      },
    };
  }

  test("a claim's retry is refused what the worker did not announce it can carry, and changes nothing", async () => {
    const { backend, launch, row } = await heldByOlderWorkers();
    const ref = await launch();
    const nonce = backend.nonceOf(ref);
    expect((await claim(ref, nonce, QUALIFIED)).outcome).toBe("claimed");
    const bound = await row();
    expect((await claim(ref, nonce)).outcome).toBe(
      "qualified_extension_names_unsupported",
    );
    expect(await row()).toEqual(bound);
    expect((await claim(ref, nonce, QUALIFIED)).outcome).toBe("replayed");
  });

  test("a message outlasts every worker that cannot take its session on, and the first one that can runs it", async () => {
    const at = await heldByOlderWorkers();
    let since: Date | null = null;
    // More than the launches, and the startups, a session gives up after.
    for (let worker = 0; worker < 8; worker += 1) {
      const ref = await at.launch();
      expect(await at.turnedAway(ref)).toBe(
        "qualified_extension_names_unsupported",
      );
      const waiting = await at.row();
      since ??= waiting.workerWaitSince;
      expect(since).not.toBeNull();
      expect(waiting).toMatchObject({
        admissionState: "active",
        podId: null,
        restoreFailureCount: 0,
        workerWaitSince: since,
      });
      expect(waiting.restoreRetryAt?.getTime()).toBeGreaterThan(Date.now());
      expect(startupFailedAttention({ ...waiting, status: "queued" })).toEqual({
        code: "STARTUP_FAILED",
        reason: "worker_outdated",
        failures: 1,
        retry_at: waiting.restoreRetryAt?.toISOString() ?? null,
      });
      expect(await at.turnStatuses()).toEqual(["queued"]);
    }
    // Each went on a launch of its own, so on the image configured by then.
    expect(await launchesOf(at.sessionId)).toHaveLength(8);
    // The stream says so once, not at every try.
    const told = await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, at.sessionId));
    expect(told.map(({ payload }) => payload)).toMatchObject([
      { subtype: "startup_failed", reason: "worker_outdated" },
    ]);

    const ref = await at.launch();
    const nonce = at.backend.nonceOf(ref);
    expect((await claim(ref, nonce, QUALIFIED)).outcome).toBe("claimed");
    expect((await at.row()).workerWaitSince).toBeNull();
    expect(await at.turnStatuses()).toEqual(["queued"]);
  });

  test("while it waits, the session takes a message, a restart and a stop", async () => {
    const at = await heldByOlderWorkers();
    await at.turnedAway(await at.launch());
    await pass(at.backend);
    const { available_actions } = await availableActions(
      db as unknown as Database,
      await at.row(),
      0,
      null,
    );
    expect(available_actions).toEqual(["message", "restart", "terminate"]);
  });

  test("a day without a worker that can holds the session for a person, its message still waiting", async () => {
    const at = await heldByOlderWorkers();
    await at.turnedAway(await at.launch());
    const ago = (ms: number) => new Date(Date.now() - ms);
    const waitedFor = async (waited: number, lastTryDue: number) => {
      const ref = await at.launch();
      await db
        .update(sessions)
        .set({
          workerWaitSince: ago(waited),
          restoreRetryAt: ago(lastTryDue),
        })
        .where(eq(sessions.id, at.sessionId));
      await at.turnedAway(ref);
      return at.row();
    };

    expect(
      await waitedFor(WORKER_WAIT_MS - MINUTE_MS, MINUTE_MS),
    ).toMatchObject({ admissionState: "active", restoreFailureCount: 0 });
    // Nothing waited in between, a paused session's say: a new wait.
    const resumed = await waitedFor(WORKER_WAIT_MS * 2, WORKER_WAIT_MS);
    expect(resumed.admissionState).toBe("active");
    expect(resumed.workerWaitSince?.getTime()).toBeGreaterThan(
      ago(MINUTE_MS).getTime(),
    );

    const held = await waitedFor(WORKER_WAIT_MS + MINUTE_MS, MINUTE_MS);
    expect(held).toMatchObject({
      admissionState: "recovery_required",
      status: "failed",
      restoreFailureReason: "worker_outdated",
      restoreRetryAt: null,
      workerWaitSince: null,
    });
    expect(startupFailedAttention(held)).toMatchObject({
      reason: "worker_outdated",
      retry_at: null,
    });
    expect(await at.turnStatuses()).toEqual(["queued"]);
    // Nothing more is launched for it.
    await pass(at.backend);
    expect((await pass(at.backend)).launched).toEqual([]);
  });

  test("a session that pinned only bare extension names is claimed by a worker that announced nothing", async () => {
    const backend = new NonceHoldingBackend();
    const sessionId = await queuedSession();
    await db
      .update(sessions)
      .set({
        extensions: [
          {
            bundle_id: crypto.randomUUID(),
            name: "skill",
            digest: "0".repeat(64),
            scope: "agent",
          },
        ],
      })
      .where(eq(sessions.id, sessionId));
    const [ref] = (await pass(backend)).launched;
    if (!ref) throw new Error("nothing launched");
    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("claimed");
  });
});

describe("a warm worker, started before any session", () => {
  const IMAGE = "sha256:worker:test";

  /** Its launch, and its container as the provider holds it. */
  async function warmed(backend: NonceHoldingBackend): Promise<ExecutionRef> {
    const launch = await store.reserveWarm({
      backend: backend.kind,
      image: IMAGE,
      now: new Date(),
      resources: RESOURCES,
      runtime: "standard",
      slotLimit: 10,
      warmSeats: 1,
    });
    if (!launch) throw new Error("no warm launch reserved");
    const ref = {
      executionId: launch.executionId,
      generation: WARM_BOOT_GENERATION,
    };
    backend.containers.set(keyOf(ref), {
      intent: ref as LaunchIntent,
      nonce: await store.issueBootstrapNonce(ref),
      state: "running",
    });
    return ref;
  }

  async function given(sessionId: string) {
    await planLaunchFor(db, sessionId);
    const launch = await store.giveWarm({
      backend: "local_docker",
      image: IMAGE,
      launchPlan: { installed: { standard: true, highest: false } },
      now: new Date(),
      queue: TEST_QUEUE,
      resources: RESOURCES,
      sessionId,
    });
    if (!launch) throw new Error("no warm launch given");
    return { executionId: launch.executionId, generation: launch.generation };
  }

  test("does not take the head of the line: it is told to wait for its session, and its first ask is kept", async () => {
    const backend = new NonceHoldingBackend();
    const ref = await warmed(backend);
    const sessionId = await queuedSession();
    const ask = () => claim(ref, backend.nonceOf(ref));
    const firstAsk = async () =>
      (await db.select().from(workerLaunches))[0]?.warmFirstPolledAt;

    expect((await ask()).outcome).toBe("waits_for_session");
    const asked = await firstAsk();
    expect(asked).toBeInstanceOf(Date);
    expect((await ask()).outcome).toBe("waits_for_session");
    expect(await firstAsk()).toEqual(asked as Date);
    expect(
      await db
        .select({ sessionId: unassignedSessions.sessionId })
        .from(unassignedSessions),
    ).toEqual([{ sessionId }]);
  });

  test("claims the session it was given by the credential and generation it was started with, and is bound under the session's", async () => {
    const backend = new NonceHoldingBackend();
    const ref = await warmed(backend);
    const nonce = backend.nonceOf(ref);
    const sessionId = await queuedSession();
    const launch = await given(sessionId);

    expect((await claim(launch, nonce)).outcome).toBe("invalid_credential");
    const first = await claim(ref, nonce);
    const retry = await claim(ref, nonce);
    expect([first.outcome, retry.outcome]).toEqual(["claimed", "replayed"]);
    for (const answer of [first, retry]) {
      if (!("binding" in answer)) throw new Error(answer.outcome);
      expect(answer.binding).toMatchObject({
        executionGeneration: launch.generation,
        sessionId,
      });
    }
  });

  test("a pass leaves its container alone once it was given a session", async () => {
    const backend = new NonceHoldingBackend();
    const ref = await warmed(backend);
    const sessionId = await queuedSession();
    await given(sessionId);
    const summary = await pass(backend);
    expect(summary.launched).toEqual([]);
    expect([...backend.containers.keys()]).toEqual([keyOf(ref)]);
    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("claimed");
  });

  test("given and lost before its claim, it is built again under the name it had", async () => {
    const backend = new NonceHoldingBackend();
    const ref = await warmed(backend);
    const sessionId = await queuedSession();
    await given(sessionId);
    backend.containers.clear();

    await pass(backend);
    expect([...backend.containers.keys()]).toEqual([keyOf(ref)]);
    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("claimed");
  });

  test("given and asked to go, its container is removed and its slot given back", async () => {
    const backend = new NonceHoldingBackend();
    await warmed(backend);
    const sessionId = await queuedSession();
    const launch = await given(sessionId);
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, launch.executionId));

    await pass(backend);
    const [row] = (await launchesOf(sessionId)).filter(
      ({ executionId }) => executionId === launch.executionId,
    );
    expect(row?.slotReleasedAt).toBeInstanceOf(Date);
    expect(
      [...backend.containers.values()].map(({ intent }) => intent.executionId),
    ).not.toContain(launch.executionId);
  });
});

describe("an unclaimed exit", () => {
  // One failure is the limit here: an exit counted as one fails the input at
  // once, so a single pass tells counted from given back.
  const ONE_FAILURE = { launchFailureLimit: 1 };

  /** A session waiting with its input accepted, launched and not claimed. */
  async function launched(backend: NonceHoldingBackend) {
    const sessionId = await queuedSession();
    const receiptId = crypto.randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: "owner-a",
      operation: "create_session",
      targetRef: { session_id: sessionId, turn_id: "1" },
      result: { turn_id: "1", receipt_status: "accepted" },
    });
    const [ref] = (await pass(backend, ONE_FAILURE)).launched;
    if (!ref) throw new Error("nothing launched");
    return { sessionId, receiptId, ref };
  }

  async function inputOf(sessionId: string, receiptId: string) {
    const [session] = await db
      .select({ status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    const queued = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    const [receipt] = await db
      .select({ status: receipts.status, error: receipts.error })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    return {
      session: session?.status,
      turns: queued.map((turn) => turn.status),
      receipt,
    };
  }

  const markTakeover = (sessionId: string, at: Date | null) =>
    db
      .update(sessions)
      .set({ takeoverRequiredAt: at })
      .where(eq(sessions.id, sessionId));

  test("after its session was marked for a takeover gives its slot back uncounted with no backoff, keeps the input queued with no LAUNCH_FAILED, and once the takeover is released a new launch is claimed", async () => {
    const backend = new NonceHoldingBackend();
    const { sessionId, receiptId, ref } = await launched(backend);
    await markTakeover(sessionId, new Date());
    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("no_session");
    backend.exit(ref);

    const exited = await pass(backend, ONE_FAILURE);
    expect(exited.launchesAwaitingTakeover).toEqual([ref]);
    expect(exited.launchesQuarantined).toEqual([]);
    expect(exited.launchesBackingOff).toEqual([]);
    expect(exited.failedLaunches).toEqual([]);
    expect(exited.reensured).toEqual([]);
    expect(exited.launched).toEqual([]);
    const [given] = await launchesOf(sessionId);
    expect({
      failures: given?.launchFailureCount,
      retryAt: given?.launchRetryAt,
      error: given?.lastLaunchError,
      released: given?.slotReleasedAt != null,
    }).toEqual({ failures: 0, retryAt: null, error: null, released: true });
    expect(
      (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
    ).toBe(0);
    const waiting: Awaited<ReturnType<typeof inputOf>> = {
      session: "queued",
      turns: ["queued"],
      receipt: { status: "accepted", error: null },
    };
    expect(await inputOf(sessionId, receiptId)).toEqual(waiting);

    // Out of line while the mark stays: nothing is reserved for it.
    const held = await pass(backend, ONE_FAILURE);
    expect(held.launched).toEqual([]);
    expect(await launchesOf(sessionId)).toHaveLength(1);
    expect(await inputOf(sessionId, receiptId)).toEqual(waiting);

    await markTakeover(sessionId, null);
    const [next] = (await pass(backend, ONE_FAILURE)).launched;
    if (!next) throw new Error("nothing launched after the takeover");
    expect(next.generation).toBe(ref.generation + 1);
    expect((await claim(next, backend.nonceOf(next))).outcome).toBe("claimed");
  });

  test("whose takeover mark is cleared between the give-back teardown and the rebuild is built again as the same launch and claimed, with no failure counted and no LAUNCH_FAILED", async () => {
    const backend = new NonceHoldingBackend();
    const { sessionId, receiptId, ref } = await launched(backend);
    await markTakeover(sessionId, new Date());
    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("no_session");
    backend.exit(ref);
    let cleared = false;
    backend.onTerminated = async () => {
      backend.onTerminated = undefined;
      await markTakeover(sessionId, null);
      cleared = true;
    };

    const exited = await pass(backend, ONE_FAILURE);
    expect(cleared).toBe(true);
    expect(exited.reensured).toEqual([ref]);
    expect(exited.launchesAwaitingTakeover).toEqual([]);
    expect(exited.launchesQuarantined).toEqual([]);
    expect(exited.launchesBackingOff).toEqual([]);
    expect(exited.failedLaunches).toEqual([]);
    const [rebuilt, ...others] = await launchesOf(sessionId);
    expect(others).toEqual([]);
    expect({
      generation: rebuilt?.generation,
      failures: rebuilt?.launchFailureCount,
      retryAt: rebuilt?.launchRetryAt,
      error: rebuilt?.lastLaunchError,
      released: rebuilt?.slotReleasedAt != null,
    }).toEqual({
      generation: ref.generation,
      failures: 0,
      retryAt: null,
      error: null,
      released: false,
    });

    expect((await claim(ref, backend.nonceOf(ref))).outcome).toBe("claimed");
    const claimed = await inputOf(sessionId, receiptId);
    expect(claimed.receipt).toEqual({ status: "accepted", error: null });
    expect(claimed.session).not.toBe("failed");
  });

  test("of a session with no takeover mark is still counted as a failed launch", async () => {
    const backend = new NonceHoldingBackend();
    const { sessionId, receiptId, ref } = await launched(backend);
    backend.exit(ref);

    const exited = await pass(backend, ONE_FAILURE);
    expect(exited.launchesAwaitingTakeover).toEqual([]);
    expect(exited.launchesQuarantined).toEqual([ref]);
    const [counted] = await launchesOf(sessionId);
    expect(counted?.launchFailureCount).toBe(1);
    const failed = await inputOf(sessionId, receiptId);
    expect(failed.session).toBe("failed");
    expect(failed.turns).toEqual(["failed"]);
    expect(failed.receipt?.status).toBe("failed");
    expect(failed.receipt?.error).toMatchObject({ code: "LAUNCH_FAILED" });
  });

  test("of a session that is marked for a takeover and also has its execution revoked is counted as a failed launch, not given back", async () => {
    const backend = new NonceHoldingBackend();
    const { sessionId, receiptId, ref } = await launched(backend);
    await db
      .update(sessions)
      .set({
        takeoverRequiredAt: new Date(),
        executionRevokedAt: new Date(),
        executionRevokedReason: "agent_archived",
      })
      .where(eq(sessions.id, sessionId));
    backend.exit(ref);

    const exited = await pass(backend, ONE_FAILURE);
    expect(exited.launchesAwaitingTakeover).toEqual([]);
    expect(exited.launchesQuarantined).toEqual([ref]);
    const [counted] = await launchesOf(sessionId);
    expect(counted?.launchFailureCount).toBe(1);
    const failed = await inputOf(sessionId, receiptId);
    expect(failed.session).toBe("failed");
    expect(failed.turns).toEqual(["failed"]);
    expect(failed.receipt?.status).toBe("failed");
    expect(failed.receipt?.error).toMatchObject({ code: "LAUNCH_FAILED" });
  });
});
