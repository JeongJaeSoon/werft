import { randomUUID } from "node:crypto";
import type { ExecutionBackend, WorkerRuntime } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type ConfirmExecutionGoneResult,
  DEFAULT_NONCE_TTL_MS,
  hashWorkerToken,
  type ReserveLaunchInput,
  type SchedulerDemand,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { eq } from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { launchPlans, sessions, workerLaunches } from "../schema.ts";
import {
  restoreExecutionAtomic,
  revokeExecutionAtomic,
} from "../sessions/execution-revocation.ts";

export type TestLaunch = {
  executionId: string;
  generation: number;
  nonce: string;
};

/** Whose share a test's reservation is for, where the test does not care. */
export const TEST_QUEUE: ReserveLaunchInput["queue"] = {
  owner: queueOwnerKeySchema.parse("agent:test-queue"),
  source: queueSourceKeySchema.parse("chat"),
};

/** The sessions a pass would consider, in no particular order. */
export function waitingIds(demand: SchedulerDemand): string[] {
  return demand.waiting.map((session) => session.sessionId);
}

const SPEC = {
  image: "sha256:worker",
  queue: TEST_QUEUE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

/**
 * Launches for a session the way the scheduler does — reservation, then the
 * bootstrap nonce its container would carry — so a test claims through the
 * production path. Budget is not judged here: the gate a test exercises is
 * the claim's own. Throws when the session is not launchable now.
 */
export async function launchSession(
  db: Database,
  input: {
    sessionId: string;
    backend?: ExecutionBackend;
    image?: string;
    imageRuntime?: ReserveLaunchInput["imageRuntime"];
    nonceTtlMs?: number;
    now?: Date;
  },
): Promise<TestLaunch> {
  const store = createPostgresSchedulerStore(db, {
    connectForLock: () =>
      Promise.reject(new Error("launchSession takes no pass lock")),
    sessionBudget: { costUsd: Number.POSITIVE_INFINITY, tokens: null },
    ...(input.nonceTtlMs === undefined ? {} : { nonceTtlMs: input.nonceTtlMs }),
  });
  const intent = await store.reserveLaunch({
    ...SPEC,
    backend: input.backend ?? "local_docker",
    image: input.image ?? SPEC.image,
    ...(input.imageRuntime === undefined
      ? {}
      : { imageRuntime: input.imageRuntime }),
    now: input.now ?? new Date(),
    sessionId: input.sessionId,
    slotLimit: Number.MAX_SAFE_INTEGER,
  });
  if (!intent) {
    throw new Error(`Session ${input.sessionId} is not launchable`);
  }
  const nonce = await store.issueBootstrapNonce({
    executionId: intent.executionId,
    generation: intent.generation,
  });
  return {
    executionId: intent.executionId,
    generation: intent.generation,
    nonce,
  };
}

/**
 * An open launch plan for a session waiting for a worker, so the line reads
 * it as one the scheduler would launch. `null` writes a plan that holds the
 * session instead. A session that has an open plan keeps it.
 */
export async function planLaunchFor(
  db: Database,
  sessionId: string,
  runtime: WorkerRuntime | null = "standard",
): Promise<void> {
  await db
    .insert(launchPlans)
    .values({
      sessionId,
      outcome: runtime === null ? "hold" : "launch",
      level: runtime === null ? "highest" : "standard",
      runtime,
      deviation: runtime === null ? "highest_unavailable" : null,
      decidedBy: runtime === null ? "installation" : "agent_setting",
      agentLevel: null,
      installedStandard: true,
      installedHighest: runtime === "highest",
    })
    .onConflictDoNothing();
}

/**
 * A launch reserved for no session, which `claimAtomic` serves from its
 * partition's head. No production path writes one; it is for the tests of
 * that branch alone.
 */
export async function insertUnreservedLaunch(
  db: Database,
  input: { partition: string },
): Promise<TestLaunch> {
  const executionId = `exec-${randomUUID()}`;
  const nonce = mint("launchToken");
  await db.insert(workerLaunches).values({
    executionId,
    generation: 1,
    partition: input.partition,
    sessionId: null,
    backend: "local_docker",
    nonceHash: hashWorkerToken(nonce),
    nonceExpiresAt: fromDbNow(DEFAULT_NONCE_TTL_MS),
  });
  return { executionId, generation: 1, nonce };
}

/**
 * The backend observing the execution gone, with no incarnation to fence
 * on — `SchedulerStore.confirmExecutionGone` given null — returning what was
 * released rather than the scheduler's verdict.
 */
export function confirmExecutionGone(
  db: Database,
  executionId: string,
  now: Date = new Date(),
): Promise<ConfirmExecutionGoneResult> {
  return createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId,
    now,
  });
}

/** The session's worker is seen gone, its work done; the next one is new. */
export async function workerLeaves(
  db: Database,
  sessionId: string,
): Promise<void> {
  const [bound] = await db
    .select({ executionId: sessions.executionId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!bound?.executionId) throw new Error(`no worker of ${sessionId}`);
  await confirmExecutionGone(db, bound.executionId);
}

/**
 * The next launch of a session whose last worker was turned away: that one is
 * seen gone, and the wait after it is over.
 */
export async function relaunchSession(
  db: Database,
  sessionId: string,
): Promise<TestLaunch> {
  await workerLeaves(db, sessionId);
  await db
    .update(sessions)
    .set({ restoreRetryAt: null })
    .where(eq(sessions.id, sessionId));
  return launchSession(db, { sessionId });
}

/**
 * Leaves a session `stopped` and open to a resume: its execution is revoked,
 * seen gone, and the revocation lifted.
 */
export async function stopSession(
  db: Database,
  sessionId: string,
): Promise<void> {
  const [bound] = await db
    .select({ executionId: sessions.executionId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const stop = { sessionId, reason: "stopped by a test", now: new Date() };
  const revoked = await revokeExecutionAtomic(db, stop);
  if (revoked.outcome !== "revoked") throw new Error(revoked.outcome);
  if (bound?.executionId) await confirmExecutionGone(db, bound.executionId);
  const restored = await restoreExecutionAtomic(db, stop);
  if (restored.outcome !== "restored") throw new Error(restored.outcome);
}
