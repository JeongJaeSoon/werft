import { randomUUID } from "node:crypto";
import { FINAL_ADMISSION_STATES } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  ActiveExecution,
  CapacityWait,
  DrainState,
  ExecutionObservation,
  ExecutionRef,
  IdleWorkers,
  LaunchCredentialState,
  LaunchFailureInput,
  LaunchFailureOutcome,
  ReplaceReason,
  ReserveLaunchInput,
  SchedulerStore,
  SessionBudget,
  Setting,
  StoredLaunchIntent,
  WorkerImageRefusal,
  WorkspaceTtls,
} from "@werft-ai/platform";
import {
  DEFAULT_NONCE_TTL_MS,
  hashWorkerToken,
  imageIdentity,
  launchNonceFingerprint,
  parseExecutionResources,
  readSetting,
  WORKER_LEASE_LOST_END_REASON,
} from "@werft-ai/platform";
import { mint, WIRE_VALUES } from "@werft-ai/system";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { readPointerImageRuntime } from "../checkpoints/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { OPEN_TURN_STATUSES, UUID } from "../control-shared.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  sessions,
  turns,
  unassignedSessions,
  workerImageRefusals,
  workerLaunches,
} from "../schema.ts";
import {
  afterRoomReturn,
  awaitingLaunch,
  confirmExecutionGone,
  detachedReclaimable,
  detachedSince,
  expireOverdueTerminations,
  hasRestorePoint,
  holdIncompatibleBeforeLaunch,
  idleSince,
  idleWorkerCondition,
  keptWithoutClaim,
  launchRefusal,
  readLineFacts,
  recordEvent,
  recordQueueSample,
  recordRoomWait,
  recordSchedulerPass,
  replacementLeavesUnasked,
  returnSlotAfterRoomWait,
  seatHandoverStore,
  seatsHandedOver,
  sessionUncovered,
  setAsideReclaimable,
  slotOnItsWayBack,
  turnYieldStore,
  type WorkerSources,
  waitedSinceCapacityWait,
} from "../sessions/index.ts";
import {
  backendKindOf,
  observedStateOf,
  replaceReasonOf,
  workerRuntimeOf,
} from "./execution-row.ts";
import { announceLowered } from "./isolation-lowered.ts";
import {
  hasOpenLaunchPlan,
  launchPlanStore,
  takeOpenLaunchPlan,
  useLaunchPlan,
} from "./launch-plans.ts";
import { launchFailedCause, quarantineLaunch } from "./launch-quarantine.ts";
import { acquireSchedulerPassLock, type PassLockClient } from "./pass-lock.ts";

export type PostgresSchedulerStoreOptions = {
  /** See `acquireSchedulerPassLock`. */
  connectForLock: () => Promise<PassLockClient>;
  /** Lifetime of a bootstrap nonce; matches the gateway's own default. */
  nonceTtlMs?: number;
  /**
   * A session that has spent it is not launched for: its worker would be
   * told to release at its first poll, and the next pass would launch
   * another, round and round. Read for each page of demand and each
   * reservation, outside the transaction; a failed read fails that call.
   */
  sessionBudget: Setting<SessionBudget>;
  logger?: StructuredLogger;
  /** `LEAVES_UNSAVED` unless a test says otherwise. */
  leavesUnsaved?: boolean;
};

const DESIRED_RUNNING = "running";

/**
 * What `last_launch_error` and the failed input's receipt keep of the
 * provider's message. Enough to name the image or the daemon's refusal;
 * the scheduler's log has the rest.
 */
const LAUNCH_ERROR_MAX_CHARS = 1_000;

/**
 * Overdue terminate receipts one pass turns `unknown`. A backlog
 * is worked off over several passes, as the reconciler's batch does, rather
 * than in one statement that can outlast the pass.
 */
export const OVERDUE_TERMINATION_SWEEP_LIMIT = 100;

/**
 * The one ledger. A launch holds its slot — and its session — from the
 * moment it is reserved until `confirmExecutionGone` hands both back, so
 * nothing else gets to count capacity.
 */
function holdsSlot() {
  return isNull(workerLaunches.slotReleasedAt);
}

/** `count` of `ids` picked at random; all of them when it is left out. */
function pickAtRandom(ids: string[], count = ids.length): Set<string> {
  for (let i = 0; i < Math.min(count, ids.length); i += 1) {
    const j = i + Math.floor(Math.random() * (ids.length - i));
    [ids[i], ids[j]] = [ids[j] as string, ids[i] as string];
  }
  return new Set(ids.slice(0, count));
}

/** The launch's execution is still meant to run: nothing asked it to go. */
function launchStillWanted(db: Database) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(executions)
      .where(
        and(
          eq(executions.id, workerLaunches.executionId),
          eq(executions.desiredState, DESIRED_RUNNING),
        ),
      ),
  );
}

/** The session columns the `reserve` launch gate reads. */
const RESERVE_FACTS = {
  admissionState: sessions.admissionState,
  costUsd: sessions.costUsd,
  providerTokens: sessions.providerTokens,
  executionRevokedAt: sessions.executionRevokedAt,
  sourceDeletedAt: sessions.sourceDeletedAt,
  takeoverRequiredAt: sessions.takeoverRequiredAt,
  restoreRetryAt: sessions.restoreRetryAt,
  workspaceReclaimId: sessions.workspaceReclaimId,
};

/** The scheduler, with the surface's part its worker side reads sources through. */
export function createPostgresSchedulerStore(
  db: Database,
  sources: WorkerSources,
  options: PostgresSchedulerStoreOptions,
): SchedulerStore {
  const nonceTtlMs = options.nonceTtlMs ?? DEFAULT_NONCE_TTL_MS;
  const budgetNow = () => readSetting(options.sessionBudget);
  const confirmGone = confirmExecutionGone(db, sources, {
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return {
    ...turnYieldStore(db),
    ...seatHandoverStore(db, options.leavesUnsaved),
    ...launchPlanStore(db, budgetNow),
    acquirePassLock: () => acquireSchedulerPassLock(options.connectForLock),

    async inspectDemand({ limit, excluding = [], longWork, personFirst }) {
      const [active] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(workerLaunches)
        .where(holdsSlot());
      const activeExecutionCount = active?.count ?? 0;
      if (limit <= 0) {
        return {
          activeExecutionCount,
          waiting: [],
          owners: [],
          truncated: false,
        };
      }
      // Only a session with a plan that launches is in the line a launch is
      // reserved from: one with no plan yet, or held by its plan, takes no
      // place, so the sessions behind it are not kept waiting.
      const eligible = and(
        awaitingLaunch(db, await budgetNow()),
        hasOpenLaunchPlan(sessions.id),
      ) as SQL;
      const handedOver = await seatsHandedOver(db);
      const line = {
        limit,
        excluding,
        eligible,
        longWork,
        personFirst: Math.max(personFirst ?? 0, handedOver),
      };
      return {
        activeExecutionCount,
        ...(await readLineFacts(db, line)),
        handedOver,
      };
    },

    recordQueueSample: async (slotLimit) =>
      recordQueueSample(db, await budgetNow(), slotLimit),
    recordPass: (pass) => recordSchedulerPass(db, pass),

    async reserveLaunch(
      input: ReserveLaunchInput,
    ): Promise<StoredLaunchIntent | null> {
      const budget = await budgetNow();
      return db.transaction(async (tx) => {
        // One advisory lock serializes every reservation so the capacity
        // check below cannot be raced by another scheduler pass; the session
        // row lock then covers the per-session checks.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('executions:reserve_launch'))`,
        );
        const [capacity] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workerLaunches)
          .where(holdsSlot());
        if ((capacity?.count ?? 0) >= input.slotLimit) return null;
        const [session] = await tx
          .select({
            ...RESERVE_FACTS,
            partition: sessions.partition,
            executionGeneration: sessions.executionGeneration,
          })
          .from(sessions)
          .where(eq(sessions.id, input.sessionId))
          .limit(1)
          .for("update");
        if (
          !session ||
          (await launchRefusal("reserve", session, {
            budget,
            now: () => dbNow(tx),
          })) !== null
        ) {
          return null;
        }
        const [signal] = await tx
          .select({ sessionId: unassignedSessions.sessionId })
          .from(unassignedSessions)
          .where(eq(unassignedSessions.sessionId, input.sessionId))
          .limit(1);
        if (!signal) return null;
        const [open] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(eq(workerLaunches.sessionId, input.sessionId), holdsSlot()),
          )
          .limit(1);
        if (open) return null;
        // The plan is read under the session's lock: one made before the
        // agent was raised, or for another installation, launches nothing.
        const plan = input.launchPlan
          ? await takeOpenLaunchPlan(tx, {
              sessionId: input.sessionId,
              installed: input.launchPlan.installed,
            })
          : undefined;
        if (plan === null) return null;
        // Generations are per session and every reservation writes both rows
        // together, so the executions history is the whole of it, but for a
        // forked session's first launch: its row starts at the generation its
        // copied transcript parts end at, and the launch goes past that.
        const [latest] = await tx
          .select({ generation: max(executions.generation) })
          .from(executions)
          .where(eq(executions.sessionId, input.sessionId));
        const [previous] =
          input.retractedImages === undefined
            ? []
            : await tx
                .select({ image: workerLaunches.image })
                .from(workerLaunches)
                .where(eq(workerLaunches.sessionId, input.sessionId))
                .orderBy(desc(workerLaunches.generation))
                .limit(1);
        const from =
          previous?.image == null ? null : imageIdentity(previous.image);
        const movedFrom =
          from !== null &&
          from !== imageIdentity(input.image) &&
          input.retractedImages?.some((image) => imageIdentity(image) === from)
            ? (previous?.image ?? null)
            : null;
        const intent: StoredLaunchIntent = {
          executionId: `${WIRE_VALUES.executionId.prefix}${randomUUID()}`,
          generation:
            Math.max(latest?.generation ?? 0, session.executionGeneration) + 1,
          image: input.image,
          operationId: randomUUID(),
          queueOwner: input.queue.owner,
          resources: parseExecutionResources(input.resources),
          runtime: plan?.runtime ?? input.runtime ?? null,
          sessionId: input.sessionId,
        };
        await tx.insert(executions).values({
          backend: input.backend,
          createdAt: input.now,
          desiredState: DESIRED_RUNNING,
          generation: intent.generation,
          id: intent.executionId,
          launchOperationId: intent.operationId,
          observedState: "pending",
          sessionId: intent.sessionId,
        });
        // The launch is registered in the same transaction that takes the
        // slot: there is no window where capacity is spent but the worker
        // that spends it could not claim. The nonce columns stay null until
        // a container is actually created for this launch.
        await tx.insert(workerLaunches).values({
          backend: input.backend,
          createdAt: DB_NOW,
          executionId: intent.executionId,
          generation: intent.generation,
          image: intent.image,
          partition: session.partition,
          planId: plan?.id ?? null,
          queueOwner: input.queue.owner,
          queueSource: input.queue.source,
          resources: intent.resources,
          runtime: intent.runtime,
          sessionId: intent.sessionId,
          slotReservedAt: input.now,
          ...(input.imageRuntime === undefined
            ? {}
            : {
                runtimeEngine: input.imageRuntime.engine,
                runtimeSdkVersion: input.imageRuntime.sdkVersion,
                runtimeCliVersion: input.imageRuntime.cliVersion,
                runtimeProfileScheme: input.imageRuntime.profileDigestScheme,
              }),
        });
        if (plan && input.launchPlan) {
          const launch = { ...intent, image: input.image };
          await useLaunchPlan(tx, plan, launch, input.launchPlan.installed);
          await announceLowered(tx, sources.notices, plan, options.logger);
        }
        await tx
          .update(sessions)
          .set({
            executionId: intent.executionId,
            firstWorkerImage: sql`COALESCE(${sessions.firstWorkerImage}, ${intent.image})`,
            updatedAt: input.now,
          })
          .where(eq(sessions.id, input.sessionId));
        if (movedFrom !== null) {
          await recordEvent(tx, {
            sessionId: input.sessionId,
            type: "system",
            payload: {
              type: "system",
              subtype: "worker_image_replaced",
              from: movedFrom,
              to: intent.image,
              reason: "retracted",
            },
            turnRowId: null,
            now: await dbNow(tx),
          });
          await sources.notices.enqueueWorkerImageReplacedNotices(tx, {
            sessionId: input.sessionId,
            generation: intent.generation,
          });
        }
        return intent;
      });
    },

    pointerRuntimeOf: (sessionId) => readPointerImageRuntime(db, sessionId),

    async awaitsTakeover(sessionId) {
      const [session] = await db
        .select(RESERVE_FACTS)
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);
      return (
        session !== undefined &&
        (await launchRefusal("reserve", session, {
          budget: await budgetNow(),
          now: () => dbNow(db),
        })) === "no_takeover"
      );
    },

    async workerImageRefusals(): Promise<WorkerImageRefusal[]> {
      const rows = await db.select().from(workerImageRefusals);
      return rows.map((row) => ({
        image: row.image,
        assumed: {
          engine: row.assumedEngine,
          sdkVersion: row.assumedSdkVersion,
          cliVersion: row.assumedCliVersion,
          profileDigestScheme: row.assumedProfileScheme,
        },
      }));
    },

    holdIncompatibleBeforeLaunch: (input) =>
      holdIncompatibleBeforeLaunch(db, sources.notices, input),

    async issueBootstrapNonce(
      ref: ExecutionRef,
      attempt?: number,
    ): Promise<string> {
      const nonce = mint("launchToken");
      const rotated = await db
        .update(workerLaunches)
        .set({
          nonceHash: hashWorkerToken(nonce),
          // Written on the database clock, where `claimAtomic` judges it.
          nonceExpiresAt: fromDbNow(nonceTtlMs),
        })
        .where(
          and(
            eq(workerLaunches.executionId, ref.executionId),
            eq(workerLaunches.generation, ref.generation),
            // Issuing invalidates whatever this launch held before, so it is
            // refused once a worker has traded the nonce for a binding or
            // the slot has gone back.
            isNull(workerLaunches.claimedAttemptId),
            holdsSlot(),
            attempt === undefined
              ? undefined
              : eq(workerLaunches.launchAttempts, attempt),
            // And while a failed attempt's backoff runs, or once the launch
            // was asked to go: a pass that lost its lock mid-ensure must not
            // hand a fresh credential to a launch another pass has failed or
            // given up on.
            or(
              isNull(workerLaunches.launchRetryAt),
              lte(workerLaunches.launchRetryAt, DB_NOW),
            ),
            launchStillWanted(db),
          ),
        )
        .returning({ executionId: workerLaunches.executionId });
      if (rotated.length !== 1) {
        throw new Error(
          `Launch ${ref.executionId} generation ${ref.generation} is claimed, released, backing off, asked to go, past this attempt or unknown; no bootstrap credential was issued`,
        );
      }
      return nonce;
    },

    async revokeBootstrapNonce(ref: ExecutionRef): Promise<boolean> {
      // Clearing the hash is what shuts the door: `claimAtomic` finds a launch
      // by hash, and null matches nothing. Both statements take the same row
      // lock, so a claim commits strictly before or strictly after this — the
      // loser sees the winner's state and gives up.
      //
      // The expiry stays as it was. A teardown that fails after this leaves a
      // launch with no credential and a past expiry, which is exactly what
      // brings the next pass back here to try again.
      const revoked = await db
        .update(workerLaunches)
        .set({ nonceHash: null })
        .where(
          and(
            eq(workerLaunches.executionId, ref.executionId),
            eq(workerLaunches.generation, ref.generation),
            isNull(workerLaunches.claimedAttemptId),
            holdsSlot(),
            lte(workerLaunches.nonceExpiresAt, DB_NOW),
          ),
        )
        .returning({ executionId: workerLaunches.executionId });
      return revoked.length === 1;
    },

    async recordCapacityWait(
      ref: ExecutionRef,
      message: string,
    ): Promise<CapacityWait | null> {
      return db.transaction(async (tx) => {
        const [launch] = await tx
          .select({
            message: workerLaunches.capacityWaitMessage,
            since: workerLaunches.capacityWaitSince,
          })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return null;
        const [row] = await tx
          .update(workerLaunches)
          .set({
            capacityWaitSince: sql`coalesce(${workerLaunches.capacityWaitSince}, ${DB_NOW})`,
            capacityWaitMessage: message.slice(0, LAUNCH_ERROR_MAX_CHARS),
            // A resource that finds room late still holds this credential,
            // so the door stays open while the wait lasts.
            nonceExpiresAt: sql`greatest(${workerLaunches.nonceExpiresAt}, ${fromDbNow(nonceTtlMs)})`,
          })
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
              isNull(workerLaunches.claimedAttemptId),
              isNotNull(workerLaunches.nonceHash),
              holdsSlot(),
              launchStillWanted(tx),
            ),
          )
          .returning({
            since: workerLaunches.capacityWaitSince,
            waitedMs: waitedSinceCapacityWait(),
          });
        if (!row || row.since === null) return null;
        const began = launch.since === null;
        return {
          since: row.since,
          waitedMs: Math.max(0, Math.round(Number(row.waitedMs))),
          began,
          previousMessage: began ? null : launch.message,
        };
      });
    },

    recordRoomWait: (ref, message) =>
      recordRoomWait(db, ref, message.slice(0, LAUNCH_ERROR_MAX_CHARS)),

    returnSlotAfterRoomWait: (ref, waitedAtLeastMs) =>
      returnSlotAfterRoomWait(db, ref, waitedAtLeastMs),

    async clearCapacityWait(ref: ExecutionRef): Promise<number | null> {
      return db.transaction(async (tx) => {
        const [launch] = await tx
          .select({ waitedMs: waitedSinceCapacityWait() })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
              isNotNull(workerLaunches.capacityWaitSince),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return null;
        await tx
          .update(workerLaunches)
          .set({ capacityWaitSince: null, capacityWaitMessage: null })
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
            ),
          );
        return Math.max(0, Math.round(Number(launch.waitedMs)));
      });
    },

    async requestReplacement(
      ref: ExecutionRef,
      reason: ReplaceReason,
      expectedCount: number,
      expectedNonceFingerprint?: string | null,
    ): Promise<number | null> {
      // The fingerprint is compared inside the row lock as well, so a
      // credential issued anew since the caller read its snapshot is never
      // the one this write revokes.
      const credentialFence =
        expectedNonceFingerprint === undefined
          ? undefined
          : expectedNonceFingerprint === null
            ? isNull(workerLaunches.nonceHash)
            : sql`encode(sha256(${workerLaunches.nonceHash}), 'hex') = ${expectedNonceFingerprint}`;
      // The same guard as issuing a credential: a launch that bound a worker
      // or gave its slot back has nothing to rebuild, and saying so here is
      // what stops the caller tearing its resource down. Clearing the hash
      // is what shuts the door (see `revokeBootstrapNonce`): a claim commits
      // strictly before this row lock or finds nothing to claim after it.
      return db.transaction(async (tx) => {
        const [launch] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return null;
        // Read after the row lock, in a statement of its own: a terminate
        // takes the same lock before it asks for the kill, so one that got
        // there first is seen here, and a launch asked to go is killed, not
        // rebuilt. Folded into the update below, the check would be judged
        // on the snapshot taken before the wait.
        const [execution] = await tx
          .select({ desiredState: executions.desiredState })
          .from(executions)
          .where(
            and(
              eq(executions.id, ref.executionId),
              eq(executions.generation, ref.generation),
            ),
          )
          .limit(1);
        if (execution?.desiredState !== DESIRED_RUNNING) return null;
        const [row] = await tx
          .update(workerLaunches)
          .set({
            nonceHash: null,
            replacementCount: sql`${workerLaunches.replacementCount} + 1`,
            replacementReason: reason,
          })
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
              isNull(workerLaunches.claimedAttemptId),
              holdsSlot(),
              eq(workerLaunches.replacementCount, expectedCount),
              credentialFence,
            ),
          )
          .returning({ count: workerLaunches.replacementCount });
        return row?.count ?? null;
      });
    },

    async recordLaunchFailure(
      ref: ExecutionRef,
      input: LaunchFailureInput,
    ): Promise<LaunchFailureOutcome> {
      const error = input.error.slice(0, LAUNCH_ERROR_MAX_CHARS);
      const credentialFence =
        input.expectedNonceFingerprint === undefined
          ? undefined
          : input.expectedNonceFingerprint === null
            ? isNull(workerLaunches.nonceHash)
            : sql`encode(sha256(${workerLaunches.nonceHash}), 'hex') = ${input.expectedNonceFingerprint}`;
      return db.transaction(async (tx) => {
        // Launch, session, then execution: the order every other path takes
        // its locks in, so this never deadlocks against a claim or an exit.
        const [launch] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return "stale";
        // After the row lock and in a statement of its own, as in
        // `requestReplacement`: a terminate that got there first is seen.
        const [execution] = await tx
          .select({ desiredState: executions.desiredState })
          .from(executions)
          .where(
            and(
              eq(executions.id, ref.executionId),
              eq(executions.generation, ref.generation),
            ),
          )
          .limit(1);
        if (execution?.desiredState !== DESIRED_RUNNING) return "stale";
        const [row] = await tx
          .update(workerLaunches)
          .set({
            launchFailureCount: sql`${workerLaunches.launchFailureCount} + 1`,
            launchAttempts: sql`${workerLaunches.launchAttempts} + 1`,
            lastLaunchError: error,
            launchRetryAt: input.quarantine
              ? null
              : fromDbNow(input.retryDelayMs),
            nonceHash: null,
            // Given up on, there is nothing left to rebuild; waiting, the
            // pending replacement is what keeps the gone resource from
            // reading as an exit.
            ...(input.quarantine ? { replacementReason: null } : {}),
          })
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
              isNull(workerLaunches.claimedAttemptId),
              holdsSlot(),
              eq(workerLaunches.launchFailureCount, input.expectedCount),
              eq(workerLaunches.launchAttempts, input.expectedAttempts),
              credentialFence,
            ),
          )
          .returning({ sessionId: workerLaunches.sessionId });
        if (!row) return "stale";
        if (!input.quarantine) return "backing_off";
        await quarantineLaunch(
          tx,
          ref,
          row.sessionId,
          launchFailedCause(error),
        );
        return "quarantined";
      });
    },

    async beginLaunchAttempt(
      ref: ExecutionRef,
      expectedAttempts: number,
    ): Promise<number | null> {
      const [row] = await db
        .update(workerLaunches)
        .set({ launchAttempts: sql`${workerLaunches.launchAttempts} + 1` })
        .where(
          and(
            eq(workerLaunches.executionId, ref.executionId),
            eq(workerLaunches.generation, ref.generation),
            eq(workerLaunches.launchAttempts, expectedAttempts),
            holdsSlot(),
            // A launch asked to go since the pass read it — by a terminate,
            // or by the gateway failing its session — gets no new resource.
            launchStillWanted(db),
          ),
        )
        .returning({ attempts: workerLaunches.launchAttempts });
      return row?.attempts ?? null;
    },

    async requestDrain(
      ref: ExecutionRef,
      deadlineMs: number | null,
      uncoveredWaitMs: number | null = null,
    ): Promise<DrainState | null> {
      return db.transaction(async (tx) => {
        // The launch row first, as a claim takes it, then the session a
        // worker's next-input locks before it reads the request: either the
        // turn it hands out is seen below, or it sees the request and hands
        // out nothing.
        const [launch] = await tx
          .select({
            claimedAttemptId: workerLaunches.claimedAttemptId,
            drainRequestedAt: workerLaunches.drainRequestedAt,
          })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
              isNull(workerLaunches.slotReleasedAt),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch || launch.claimedAttemptId === null) return null;
        const [execution] = await tx
          .select({ desiredState: executions.desiredState })
          .from(executions)
          .where(
            and(
              eq(executions.id, ref.executionId),
              eq(executions.generation, ref.generation),
            ),
          )
          .limit(1);
        if (execution?.desiredState !== DESIRED_RUNNING) return null;
        // The session still bound to this launch; one it let go of has no
        // turn here to wait for.
        const [session] = await tx
          .select({
            id: sessions.id,
            restoreAttemptId: sessions.restoreAttemptId,
          })
          .from(sessions)
          .where(eq(sessions.executionId, ref.executionId))
          .limit(1)
          .for("update");
        const open =
          session === undefined
            ? []
            : await tx
                .select({ id: turns.id })
                .from(turns)
                .where(
                  and(
                    eq(turns.sessionId, session.id),
                    inArray(turns.status, OPEN_TURN_STATUSES),
                  ),
                )
                .limit(1);
        // A worker that has not asked for input yet is still restoring or
        // starting up; cut short, it would count as a failed startup
        // . Its first poll ends that, and gets no turn.
        const startingUp =
          session !== undefined &&
          session.restoreAttemptId === launch.claimedAttemptId;
        const busy = open.length > 0 || startingUp;
        const asked = launch.drainRequestedAt !== null;
        const facts = { asked, busy, waitMs: uncoveredWaitMs };
        const unasked = await replacementLeavesUnasked(tx, ref, session, facts);
        if (unasked) return unasked;
        const [requested] = await tx
          .update(workerLaunches)
          .set({
            drainRequestedAt: sql`COALESCE(${workerLaunches.drainRequestedAt}, ${DB_NOW})`,
          })
          .where(eq(workerLaunches.executionId, ref.executionId))
          .returning({
            overdue:
              deadlineMs === null
                ? sql<boolean>`false`
                : sql<boolean>`${workerLaunches.drainRequestedAt} + ${deadlineMs} * interval '1 millisecond' <= ${DB_NOW}`,
            requestedForMs: sql<number>`floor(extract(epoch from ${DB_NOW} - ${workerLaunches.drainRequestedAt}) * 1000)::float8`,
          });
        // A worker waiting in nextInput is told now, not at its next
        // interval; only the pass that first asks says so.
        if (session !== undefined && launch.drainRequestedAt === null) {
          await notifyAfterCommit(tx, "session_events", session.id);
        }
        return {
          awaitsCheckpoint: false,
          busy,
          overdue: requested?.overdue === true,
          requestedForMs: requested?.requestedForMs ?? 0,
        };
      });
    },

    async idleWorkers(backend): Promise<IdleWorkers> {
      const rows = await db
        .select({
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
          image: workerLaunches.image,
          sessionId: sessions.id,
          // A drained worker with a turn still open is not giving its room
          // back soon; only one with none is on its way out, asked to go or
          // going at its turn's end.
          stopping: sql<boolean>`${slotOnItsWayBack()}`,
          drainRequested: sql<boolean>`${workerLaunches.drainRequestedAt} IS NOT NULL`,
          idle: sql<boolean>`${idleWorkerCondition()}`,
          idleSince: idleSince(),
        })
        .from(workerLaunches)
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .innerJoin(
          sessions,
          eq(sessions.executionId, workerLaunches.executionId),
        )
        .where(
          and(
            holdsSlot(),
            eq(workerLaunches.backend, backend),
            isNotNull(workerLaunches.claimedAttemptId),
            eq(executions.desiredState, DESIRED_RUNNING),
          ),
        )
        .orderBy(asc(idleSince()), asc(workerLaunches.executionId));
      const worker = (row: (typeof rows)[number]) => ({
        executionId: row.executionId,
        generation: row.generation,
        image: row.image,
        sessionId: row.sessionId,
      });
      return {
        idle: rows
          .filter(
            (row) => !row.stopping && !row.drainRequested && row.idle === true,
          )
          .map((row) => ({
            ...worker(row),
            idleSince: new Date(row.idleSince),
          })),
        stopping: rows.filter((row) => row.stopping).map(worker),
      };
    },

    async requestIdleStop(ref: ExecutionRef) {
      return db.transaction(async (tx) => {
        // Launch, then session, as `requestDrain`: a next-input either
        // hands its turn out before the session lock is taken here, and the
        // worker is judged busy, or reads the request and hands out nothing.
        const [launch] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, ref.executionId),
              eq(workerLaunches.generation, ref.generation),
              isNotNull(workerLaunches.claimedAttemptId),
              isNull(workerLaunches.drainRequestedAt),
              holdsSlot(),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return "moved_on";
        const [execution] = await tx
          .select({ desiredState: executions.desiredState })
          .from(executions)
          .where(
            and(
              eq(executions.id, ref.executionId),
              eq(executions.generation, ref.generation),
            ),
          )
          .limit(1);
        if (execution?.desiredState !== DESIRED_RUNNING) return "moved_on";
        const [session] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.executionId, ref.executionId))
          .limit(1)
          .for("update");
        if (session === undefined) return "moved_on";
        const [idle] = await tx
          .select({ idle: sql<boolean>`${idleWorkerCondition()}` })
          .from(workerLaunches)
          .innerJoin(
            sessions,
            eq(sessions.executionId, workerLaunches.executionId),
          )
          .where(eq(workerLaunches.executionId, ref.executionId))
          .limit(1);
        if (idle?.idle !== true) return "not_idle";
        // Its checkpoint must cover every turn it ran: a worker gone with a
        // turn uncovered leaves its session to an operator, not to its next
        // input.
        if (await sessionUncovered(tx, session.id)) return "uncovered";
        await tx
          .update(workerLaunches)
          .set({ drainRequestedAt: DB_NOW })
          .where(eq(workerLaunches.executionId, ref.executionId));
        // As requestDrain: the idle worker's waiting poll reads it now.
        await notifyAfterCommit(tx, "session_events", session.id);
        return "requested";
      });
    },

    async settleReplacement(
      ref: ExecutionRef,
      expectedCount: number,
    ): Promise<void> {
      await db
        .update(workerLaunches)
        .set({ replacementReason: null })
        .where(
          and(
            eq(workerLaunches.executionId, ref.executionId),
            eq(workerLaunches.generation, ref.generation),
            // A replacement asked for since belongs to whoever asked.
            eq(workerLaunches.replacementCount, expectedCount),
          ),
        );
    },

    async bootstrapCredentialState(
      ref: ExecutionRef,
    ): Promise<LaunchCredentialState> {
      const [row] = await db
        .select({
          claimedAttemptId: workerLaunches.claimedAttemptId,
          nonceHash: workerLaunches.nonceHash,
        })
        .from(workerLaunches)
        .where(
          and(
            eq(workerLaunches.executionId, ref.executionId),
            eq(workerLaunches.generation, ref.generation),
            holdsSlot(),
          ),
        )
        .limit(1);
      if (!row) {
        throw new Error(
          `Launch ${ref.executionId} generation ${ref.generation} is released or unknown; it accepts no bootstrap credential`,
        );
      }
      if (row.claimedAttemptId !== null) return { claimed: true };
      return {
        claimed: false,
        fingerprint: row.nonceHash
          ? launchNonceFingerprint(row.nonceHash)
          : null,
      };
    },

    async listActiveExecutions(backend): Promise<ActiveExecution[]> {
      const rows = await db
        .select({
          afterRoomReturn: afterRoomReturn(),
          backend: workerLaunches.backend,
          capacityWaitSince: workerLaunches.capacityWaitSince,
          claimedAttemptId: workerLaunches.claimedAttemptId,
          desiredState: executions.desiredState,
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
          image: workerLaunches.image,
          launchAttempts: workerLaunches.launchAttempts,
          launchFailureCount: workerLaunches.launchFailureCount,
          launchRetryAt: workerLaunches.launchRetryAt,
          launchRetryDue: sql<boolean>`${workerLaunches.launchRetryAt} IS NULL OR ${workerLaunches.launchRetryAt} <= ${DB_NOW}`,
          nonceExpiresAt: workerLaunches.nonceExpiresAt,
          nonceExpired: sql<boolean>`${workerLaunches.nonceExpiresAt} <= ${DB_NOW}`,
          nonceHash: workerLaunches.nonceHash,
          observedAt: executions.observedAt,
          observedState: executions.observedState,
          operationId: executions.launchOperationId,
          providerRef: executions.providerRef,
          queueOwner: workerLaunches.queueOwner,
          replacementCount: workerLaunches.replacementCount,
          replacementReason: workerLaunches.replacementReason,
          resources: workerLaunches.resources,
          runtime: workerLaunches.runtime,
          sessionId: executions.sessionId,
        })
        .from(workerLaunches)
        // A launch with no execution row has not been claimed and was not
        // reserved here; whoever registered it owns its resource.
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .where(and(holdsSlot(), eq(workerLaunches.backend, backend)))
        .orderBy(asc(workerLaunches.slotReservedAt), asc(executions.id));
      // Rows written before the intent columns existed come back with a null
      // operation id; the scheduler closes them out rather than relaunching.
      return rows.map((row) => ({
        afterRoomReturn: row.afterRoomReturn === true,
        backend: backendKindOf(row.backend),
        capacityWaitSince: row.capacityWaitSince,
        claimed: row.claimedAttemptId !== null,
        desiredState:
          row.desiredState === "terminated" ? "terminated" : "running",
        executionId: row.executionId,
        generation: row.generation,
        image: row.image,
        launchAttempts: row.launchAttempts,
        launchFailureCount: row.launchFailureCount,
        launchRetryAt: row.launchRetryAt,
        launchRetryDue: row.launchRetryDue === true,
        nonceExpiresAt: row.nonceExpiresAt,
        // Null while no credential was issued; the comparison yields null too.
        nonceExpired: row.nonceExpired === true,
        nonceFingerprint: row.nonceHash
          ? launchNonceFingerprint(row.nonceHash)
          : null,
        observedAt: row.observedAt,
        observedState: observedStateOf(row.observedState),
        operationId: row.operationId,
        providerRef: row.providerRef,
        pendingReplacement:
          row.replacementReason === null
            ? null
            : replaceReasonOf(row.replacementReason),
        queueOwner: row.queueOwner,
        replacementCount: row.replacementCount,
        // The CHECK keeps the two null together; a shape the scheduler
        // could not launch fails here rather than at some later create.
        resources:
          row.resources === null
            ? null
            : parseExecutionResources(row.resources),
        runtime: workerRuntimeOf(row.runtime),
        sessionId: row.sessionId,
      }));
    },

    async filterKnown(refs, backend): Promise<ExecutionRef[]> {
      if (refs.length === 0) return [];
      const rows = await db
        .select({
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
        })
        .from(workerLaunches)
        .where(
          and(
            inArray(
              workerLaunches.executionId,
              refs.map((ref) => ref.executionId),
            ),
            holdsSlot(),
            eq(workerLaunches.backend, backend),
          ),
        );
      const generations = new Map(
        rows.map((r) => [r.executionId, r.generation]),
      );
      return refs.filter(
        (ref) => generations.get(ref.executionId) === ref.generation,
      );
    },

    async filterRetainedSessions(
      sessionIds: string[],
      options: WorkspaceTtls,
    ): Promise<string[]> {
      if (sessionIds.length === 0) return [];
      // Binding a non-uuid to a uuid column is an error, not a miss, and a
      // thrown query would take the whole GC step down. They are also
      // exactly the ids nothing here can judge, so they are retained.
      const unjudgeable = sessionIds.filter((id) => !UUID.test(id));
      const judgeable = sessionIds.filter((id) => UUID.test(id));
      if (judgeable.length === 0) return unjudgeable;
      // A launch holds its session until `confirmExecutionGone`, so that is
      // also how long the workspace may still be mounted.
      const launched = exists(
        db
          .select({ one: sql`1` })
          .from(workerLaunches)
          .where(and(eq(workerLaunches.sessionId, sessions.id), holdsSlot())),
      );
      const rows = await db
        .select({
          id: sessions.id,
          // Retained as any active session is, until picked below.
          detached:
            options.detachedTtlMs === undefined
              ? sql<boolean>`false`
              : sql<boolean>`(${detachedSince(fromDbNow(-options.detachedTtlMs))} AND NOT ${launched})`,
        })
        .from(sessions)
        .where(
          and(
            // One parameter however many volumes there are, so no pass meets
            // the driver's parameter count.
            sql`${sessions.id} IN (SELECT r.id::uuid FROM jsonb_array_elements_text(${JSON.stringify(judgeable)}::jsonb) AS r(id))`,
            or(
              sql`${sessions.workspaceRetainedUntil} > ${DB_NOW}`,
              // The workspace of a session that may come back is kept: one
              // that is `stopped`, `paused`, set aside or active with no
              // worker only until its time is up, then only via
              // `claimWorkspaceReclaim`, which resume and launch wait for.
              // It resumes from its checkpoint, restored over whatever the
              // volume held, so past that point the volume is a cache, not
              // the session's work.
              and(
                notInArray(sessions.admissionState, [
                  ...FINAL_ADMISSION_STATES,
                ]),
                or(
                  keptWithoutClaim(),
                  and(
                    sql`${sessions.admissionState} = 'stopped'`,
                    options.stoppedTtlMs === undefined
                      ? sql`true`
                      : sql`${sessions.updatedAt} > ${fromDbNow(-options.stoppedTtlMs)}`,
                  ),
                  and(
                    sql`${sessions.admissionState} = 'paused'`,
                    options.pausedTtlMs === undefined
                      ? sql`true`
                      : // No clock yet goes on to the claim, which stamps it.
                        or(
                          isNull(sessions.checkpointRevision),
                          sql`${sessions.pausedAt} > ${fromDbNow(-options.pausedTtlMs)}`,
                        ),
                  ),
                ),
              ),
              launched,
            ),
          ),
        );
      // At random: the ones a claim keeps refusing never hold the others
      // out of every pass.
      const candidates = pickAtRandom(
        rows.filter((row) => row.detached).map((row) => row.id),
        options.detachedBatch,
      );
      return [
        ...unjudgeable,
        ...rows.map((row) => row.id).filter((id) => !candidates.has(id)),
      ];
    },

    async claimWorkspaceReclaim({
      sessionId,
      workspaceId,
      stoppedTtlMs,
      pausedTtlMs,
      detachedTtlMs,
    }) {
      if (!UUID.test(sessionId)) return { kind: "retained" };
      return db.transaction(async (tx) => {
        // Resume's order (`lockSessionForControl`): the bound launch first,
        // then the session. Taking them the other way round would deadlock
        // against a resume waiting on the session with the launch in hand.
        const [peek] = await tx
          .select({ executionId: sessions.executionId })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .limit(1);
        if (!peek) return { kind: "unclaimed" };
        if (peek.executionId !== null) {
          await tx
            .select({ executionId: workerLaunches.executionId })
            .from(workerLaunches)
            .where(eq(workerLaunches.executionId, peek.executionId))
            .limit(1)
            .for("update");
        }
        const [session] = await tx
          .select({
            admissionState: sessions.admissionState,
            checkpointPendingReason: sessions.checkpointPendingReason,
            checkpointRevision: sessions.checkpointRevision,
            contextResetCheckpointRevision:
              sessions.contextResetCheckpointRevision,
            executionId: sessions.executionId,
            pausedAt: sessions.pausedAt,
            pendingClaim: sessions.workspaceReclaimId,
            podId: sessions.podId,
            retainedUntil: sessions.workspaceRetainedUntil,
            updatedAt: sessions.updatedAt,
          })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .limit(1)
          .for("update");
        // Rebound between the peek and the lock: judged again next pass.
        if (!session || session.executionId !== peek.executionId) {
          return { kind: "retained" };
        }
        const [slot] = await tx
          .select({ one: sql`1` })
          .from(workerLaunches)
          .where(and(eq(workerLaunches.sessionId, sessionId), holdsSlot()))
          .limit(1);
        if (slot) return { kind: "retained" };
        if (session.admissionState === "closed") {
          return session.retainedUntil !== null &&
            session.retainedUntil.getTime() > (await dbNow(tx)).getTime()
            ? { kind: "retained" }
            : { kind: "unclaimed" };
        }
        // One claim at a time; a pending one is finished by the sweep.
        if (session.pendingClaim !== null) return { kind: "retained" };
        const now = await dbNow(tx);
        if (session.admissionState === "stopped") {
          if (
            stoppedTtlMs === undefined ||
            session.updatedAt.getTime() > now.getTime() - stoppedTtlMs
          ) {
            return { kind: "retained" };
          }
        } else if (session.admissionState === "paused") {
          if (pausedTtlMs === undefined) return { kind: "retained" };
          // Paused before paused_at existed: its TTL starts now, kept until
          // then. A migration backfill would hold every row lock at once.
          if (session.pausedAt === null) {
            await tx
              .update(sessions)
              .set({ pausedAt: now })
              .where(eq(sessions.id, sessionId));
            return { kind: "retained" };
          }
          // Its resume restores this checkpoint over whatever the volume
          // holds; a session its resume would refuse keeps the volume.
          if (
            session.pausedAt.getTime() > now.getTime() - pausedTtlMs ||
            !hasRestorePoint(session) ||
            session.podId !== null
          ) {
            return { kind: "retained" };
          }
        } else if (
          !(await setAsideReclaimable(tx, sessionId)) &&
          !(await detachedReclaimable(tx, sessionId, now, detachedTtlMs))
        ) {
          return { kind: "retained" };
        }
        const claim = randomUUID();
        await tx
          .update(sessions)
          .set({
            workspaceReclaimClaimedAt: now,
            workspaceReclaimId: claim,
            workspaceReclaimWorkspaceId: workspaceId,
          })
          .where(eq(sessions.id, sessionId));
        return { kind: "claimed", claimId: claim };
      });
    },

    async finishWorkspaceReclaim({ sessionId, claimId: claim, outcome }) {
      // `updated_at` is left alone: it is the stop's clock, and a released
      // claim must not restart the TTL it was judged by.
      await db
        .update(sessions)
        .set({
          workspaceReclaimClaimedAt: null,
          workspaceReclaimId: null,
          workspaceReclaimWorkspaceId: null,
          ...(outcome === "removed" ? { workspaceReclaimedAt: DB_NOW } : {}),
          workspaceStamp: outcome === "removed" ? null : undefined,
        })
        .where(
          and(
            eq(sessions.id, sessionId),
            eq(sessions.workspaceReclaimId, claim),
          ),
        );
    },

    async listPendingWorkspaceReclaims() {
      const rows = await db
        .select({
          claim: sessions.workspaceReclaimId,
          sessionId: sessions.id,
          workspaceId: sessions.workspaceReclaimWorkspaceId,
        })
        .from(sessions)
        .where(
          and(
            isNotNull(sessions.workspaceReclaimId),
            isNotNull(sessions.workspaceReclaimWorkspaceId),
            // A claim left from before a close that keeps the workspace waits
            // out the keep, then settles as any other.
            or(
              isNull(sessions.workspaceRetainedUntil),
              sql`${sessions.workspaceRetainedUntil} <= ${DB_NOW}`,
            ),
          ),
        )
        .orderBy(asc(sessions.workspaceReclaimClaimedAt));
      return rows.flatMap(({ claim, sessionId, workspaceId }) =>
        claim === null || workspaceId === null
          ? []
          : [{ claimId: claim, sessionId, workspaceId }],
      );
    },

    async recordObservation(
      ref: ExecutionRef,
      observation: ExecutionObservation,
    ): Promise<void> {
      await db
        .update(executions)
        .set({
          observedAt: observation.observedAt,
          observedState: observation.state,
          ...(observation.providerRef === null
            ? {}
            : { providerRef: observation.providerRef }),
        })
        .where(
          and(
            eq(executions.id, ref.executionId),
            eq(executions.generation, ref.generation),
          ),
        );
    },

    async recordStillRunning(refs, observedAt) {
      if (refs.length === 0) return;
      // One parameter however many rows, so no pass meets the driver's
      // parameter count.
      const listed = JSON.stringify(
        refs.map((ref) => ({
          id: ref.executionId,
          generation: ref.generation,
        })),
      );
      // A worker's heartbeat and a kill hold their row to commit: waiting on
      // one would hold every row locked so far against all the others.
      const stillRunning = db
        .select({ id: executions.id })
        .from(executions)
        .where(
          and(
            sql`(${executions.id}, ${executions.generation}) IN (SELECT r.id, r.generation FROM jsonb_to_recordset(${listed}::jsonb) AS r(id text, generation int))`,
            eq(executions.observedState, "running"),
          ),
        )
        .orderBy(asc(executions.id))
        .for("no key update", { skipLocked: true });
      await db
        .update(executions)
        .set({ observedAt })
        .where(inArray(executions.id, stillRunning));
    },

    async listKillRequests(backend) {
      // By the launch's generation, like `listActiveExecutions`: a row it
      // names too many is inspected, never one too few.
      return db
        .select({
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
        })
        .from(workerLaunches)
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .where(
          and(
            holdsSlot(),
            eq(workerLaunches.backend, backend),
            eq(executions.desiredState, "terminated"),
          ),
        );
    },

    async recordLeaseGivenUp(ref) {
      // Over the lease sweep's word as well: that the lease ran out says
      // less than that the worker gave it up, and the settle needs both.
      await db
        .update(attempts)
        .set({ endReason: WORKER_LEASE_LOST_END_REASON })
        .where(
          and(
            eq(attempts.executionId, ref.executionId),
            eq(attempts.executionGeneration, ref.generation),
            or(
              isNull(attempts.endReason),
              eq(attempts.endReason, "lease_expired"),
            ),
          ),
        );
    },

    async confirmExecutionGone(executionId, now, incarnation, endReason) {
      const result = await confirmGone({
        executionId,
        now,
        ...(incarnation === null ? {} : { incarnation }),
        ...(endReason === undefined ? {} : { endReason }),
      });
      return result.superseded
        ? "superseded"
        : result.deferred
          ? "deferred"
          : result.leasePending
            ? "lease_pending"
            : "confirmed";
    },

    async desiredStateOf(ref) {
      const [row] = await db
        .select({ desiredState: executions.desiredState })
        .from(executions)
        .where(
          and(
            eq(executions.id, ref.executionId),
            eq(executions.generation, ref.generation),
          ),
        )
        .limit(1);
      if (!row) return null;
      return row.desiredState === "terminated" ? "terminated" : "running";
    },

    markOverdueTerminations(input): Promise<number> {
      return expireOverdueTerminations(db, {
        ...input,
        limit: OVERDUE_TERMINATION_SWEEP_LIMIT,
        ...(options.logger ? { logger: options.logger } : {}),
      });
    },
  };
}
