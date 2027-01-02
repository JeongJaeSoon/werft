import { randomUUID } from "node:crypto";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  GiveWarmInput,
  ReserveLaunchInput,
  SchedulerStore,
  SessionBudget,
  StoredLaunchIntent,
  WarmLaunchStore,
} from "@werft-ai/platform";
import { imageIdentity, parseExecutionResources } from "@werft-ai/platform";
import { WIRE_VALUES } from "@werft-ai/system";
import { and, asc, desc, eq, isNull, max, sql } from "drizzle-orm";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  executions,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import {
  assignWarm,
  giveableWarm,
  hasRestorePoint,
  holdsExecutionSlot,
  launchRefusal,
  launchRuntimeColumns,
  lockLaunchReservations,
  recordEvent,
  restartsContext,
  restoreRef,
  reusableStamp,
  seatsHandedOver,
  type WorkerSources,
} from "../sessions/index.ts";
import { announceLowered } from "./isolation-lowered.ts";
import {
  type OpenPlan,
  takeOpenLaunchPlan,
  useLaunchPlan,
} from "./launch-plans.ts";

/** The session columns the `reserve` launch gate reads. */
export const RESERVE_FACTS = {
  admissionState: sessions.admissionState,
  costUsd: sessions.costUsd,
  providerTokens: sessions.providerTokens,
  executionRevokedAt: sessions.executionRevokedAt,
  sourceDeletedAt: sessions.sourceDeletedAt,
  takeoverRequiredAt: sessions.takeoverRequiredAt,
  restoreRetryAt: sessions.restoreRetryAt,
  workspaceReclaimId: sessions.workspaceReclaimId,
};

/** What a launch for the session starts from, read under the session's lock. */
type Launchable = Parameters<typeof restoreRef>[1] &
  Parameters<typeof restartsContext>[0] &
  Parameters<typeof reusableStamp>[1] & {
    generation: number;
    launchedBefore: boolean;
    partition: string;
    plan: OpenPlan | undefined;
  };

/**
 * The plan of a session that may take a warm worker, which starts on an empty
 * volume of its own and not the session's: only one whose files are in a
 * checkpoint, or that never had any, and that would not go on from its own
 * volume as that is, by its stamp or by a restart, which keeps the workspace
 * it finds. Any condition on which session takes one goes here.
 */
async function warmPlanOf(
  tx: Database,
  session: Launchable,
  input: GiveWarmInput,
): Promise<OpenPlan | null> {
  const { plan } = session;
  if (plan?.docker !== false || restartsContext(session)) return null;
  if (!session.launchedBefore) return plan;
  if (!hasRestorePoint(session)) return null;
  if (input.leaveVolume === true || session.workspaceStamp === null) {
    return plan;
  }
  const reuses = await reusableStamp(tx, session, {
    asked: true,
    image: input.image,
    restore: await restoreRef(tx, session),
  });
  return reuses === undefined ? plan : null;
}

/** Reserves launches for sessions: a new one, or a warm one already up. */
export function reservationStore(
  db: Database,
  sources: WorkerSources,
  options: {
    budgetNow: () => Promise<SessionBudget>;
    logger?: StructuredLogger;
  },
): Pick<SchedulerStore, "reserveLaunch"> & Pick<WarmLaunchStore, "giveWarm"> {
  /**
   * Everything a reservation checks and writes of the session itself. `place`
   * writes the launch's own two rows, or returns null when there is none to
   * give; nothing is written for the session then.
   */
  async function reserveFor(
    tx: Database,
    input: Omit<ReserveLaunchInput, "slotLimit">,
    budget: SessionBudget,
    place: (session: Launchable) => Promise<StoredLaunchIntent | null>,
  ): Promise<StoredLaunchIntent | null> {
    const [session] = await tx
      .select({
        ...RESERVE_FACTS,
        id: sessions.id,
        partition: sessions.partition,
        executionGeneration: sessions.executionGeneration,
        revision: sessions.revision,
        workspaceStamp: sessions.workspaceStamp,
        checkpointRevision: sessions.checkpointRevision,
        checkpointCommittedAt: sessions.checkpointCommittedAt,
        checkpointPendingReason: sessions.checkpointPendingReason,
        contextResetCheckpointRevision: sessions.contextResetCheckpointRevision,
        contextRestartRequestedAt: sessions.contextRestartRequestedAt,
        workspaceRestoreRevision: sessions.workspaceRestoreRevision,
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
        and(
          eq(workerLaunches.sessionId, input.sessionId),
          isNull(workerLaunches.slotReleasedAt),
        ),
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
    const from = previous?.image == null ? null : imageIdentity(previous.image);
    const movedFrom =
      from !== null &&
      from !== imageIdentity(input.image) &&
      input.retractedImages?.some((image) => imageIdentity(image) === from)
        ? (previous?.image ?? null)
        : null;
    const launched = latest?.generation ?? 0;
    const intent = await place({
      ...session,
      generation: Math.max(launched, session.executionGeneration) + 1,
      launchedBefore: launched > 0,
      plan,
    });
    if (intent === null) return null;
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
    }
    return intent;
  }

  return {
    async reserveLaunch(input) {
      const budget = await options.budgetNow();
      return db.transaction(async (tx) => {
        // One advisory lock serializes every reservation so the capacity
        // check below cannot be raced by another scheduler pass; the session
        // row lock then covers the per-session checks.
        await lockLaunchReservations(tx);
        const [capacity] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workerLaunches)
          .where(holdsExecutionSlot());
        if (
          (capacity?.count ?? 0) >= input.slotLimit &&
          (input.takesHandedOver !== true ||
            input.slotLimit === 0 ||
            (await seatsHandedOver(tx)).handedOverLeft === 0)
        ) {
          return null;
        }
        return reserveFor(tx, input, budget, async (session) => {
          const intent = {
            executionId: `${WIRE_VALUES.executionId.prefix}${randomUUID()}`,
            generation: session.generation,
            image: input.image,
            operationId: randomUUID(),
            queueOwner: input.queue.owner,
            resources: parseExecutionResources(input.resources),
            runtime: session.plan?.runtime ?? input.runtime ?? null,
            sessionId: input.sessionId,
          };
          await tx.insert(executions).values({
            backend: input.backend,
            createdAt: input.now,
            desiredState: "running",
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
            planId: session.plan?.id ?? null,
            queueOwner: input.queue.owner,
            queueSource: input.queue.source,
            resources: intent.resources,
            runtime: intent.runtime,
            sessionId: intent.sessionId,
            slotReservedAt: input.now,
            ...launchRuntimeColumns(input.imageRuntime),
          });
          return intent;
        });
      });
    },

    async giveWarm(input: GiveWarmInput) {
      const budget = await options.budgetNow();
      return db.transaction(async (tx) => {
        // Not held to the slot limit: warm seats are beside it. The lock keeps
        // a reservation from counting the slots while this one takes its own.
        await lockLaunchReservations(tx);
        return reserveFor(tx, input, budget, async (session) => {
          const plan = await warmPlanOf(tx, session, input);
          if (plan === null) return null;
          const { generation } = session;
          const resources = parseExecutionResources(input.resources);
          const runtime = launchRuntimeColumns(input.imageRuntime);
          const same = (Object.keys(runtime) as (keyof typeof runtime)[]).map(
            (column) =>
              sql`${workerLaunches[column]} IS NOT DISTINCT FROM ${runtime[column]}`,
          );
          const [warm] = await tx
            .select({
              executionId: workerLaunches.executionId,
              operationId: executions.launchOperationId,
            })
            .from(workerLaunches)
            .innerJoin(
              executions,
              eq(executions.id, workerLaunches.executionId),
            )
            .where(
              and(
                giveableWarm(),
                eq(workerLaunches.backend, input.backend),
                eq(workerLaunches.image, input.image),
                eq(workerLaunches.partition, session.partition),
                eq(workerLaunches.runtime, plan.runtime),
                sql`${workerLaunches.resources} = ${JSON.stringify(resources)}::jsonb`,
                ...same,
              ),
            )
            // One whose worker already asks for a session, before one starting.
            .orderBy(
              sql`${workerLaunches.warmFirstPolledAt} ASC NULLS LAST`,
              asc(workerLaunches.slotReservedAt),
            )
            .limit(1)
            .for("update", { of: workerLaunches, skipLocked: true });
          if (!warm) return null;
          const { executionId } = warm;
          const given = await assignWarm(tx, executionId, {
            generation,
            planId: plan.id,
            queueOwner: input.queue.owner,
            queueSource: input.queue.source,
            sessionId: input.sessionId,
            slotReservedAt: input.now,
          });
          if (!given) return null;
          return {
            executionId,
            generation,
            image: input.image,
            operationId: warm.operationId as string,
            queueOwner: input.queue.owner,
            resources,
            runtime: plan.runtime,
            sessionId: input.sessionId,
            warm: true,
          };
        });
      });
    },
  };
}
