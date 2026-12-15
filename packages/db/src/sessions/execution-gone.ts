import { randomUUID } from "node:crypto";
import {
  ENDED_ATTEMPT_STATES,
  KILL_RECEIPT_OPERATIONS,
  type PostSessionMessageResponse,
  TURN_WORKER_GONE_REASON,
} from "@werft-ai/contracts";
import {
  type ConfirmExecutionGoneInput,
  type ConfirmExecutionGoneResult,
  launchNonceFingerprint,
  launchRetryDelayMs,
  payloadHash,
  publicStatus,
  storedPendingReasonHoldsWork,
  WORKER_LEASE_LOST_END_REASON,
  WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/platform";
import {
  and,
  arrayContains,
  count,
  eq,
  gt,
  inArray,
  isNull,
  max,
  min,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";
import {
  findIdempotent,
  INPUT_RECEIPT_OPERATIONS,
  type IdempotencyScope,
  OPEN_TURN_STATUSES,
} from "../control-shared.ts";
import { dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  apiKeys,
  attempts,
  executions,
  memberships,
  queueMessages,
  receipts,
  routines,
  sessions,
  turns,
  unassignedSessions,
  users,
  workerCredentials,
  workerLaunches,
} from "../schema.ts";
import { usageOf } from "../usage/index.ts";
import { queueAchievementJudgment } from "./achievement-judgments.ts";
import { finishClose, recordDrainedTaskClose } from "./close-control.ts";
import { contextCoverage, contextGap, raiseContextGap } from "./context-gap.ts";
import { earliestUnknownTurn } from "./control-locks.ts";
import type { ControlResultEvent } from "./control-observability.ts";
import { terminateReceiptResult } from "./control-unit-of-work.ts";
import { cutTurnLeftTrace } from "./cut-turn-trace.ts";
import { CLOSE, drainBlocker, drainOf, openDrainReceipt } from "./drain.ts";
import { enqueueWithin } from "./enqueue.ts";
import type { SessionRow } from "./fence.ts";
import {
  abandonUndeliveredParked,
  type ContinuationSources,
  closeParkedGroup,
} from "./parked-group.ts";
import { openPauseReceipt, pauseReceiptResult } from "./pause-control.ts";
import {
  abandonUndeliveredAnswers,
  closeWorkerRequests,
  recordLostInputWait,
} from "./pending-requests.ts";
import { awaitingInputAt } from "./pending-status.ts";
import {
  recordStartupFailure,
  unsupportedFeaturesEndReason,
} from "./restore-failures.ts";
import {
  failResume,
  RESUME_LAUNCH_LIMIT,
  resumeLaunchesSpent,
} from "./resume-control.ts";
import { APPEND_MESSAGE } from "./postgres-unit-of-work.ts";
import { carriedTurnQueue } from "./queue-keys.ts";
import { insertAcceptance, systemReceipt } from "./receipt-writes.ts";
import { recordStatus } from "./session-events.ts";
import {
  openTurnInterruptAsked,
  settleTurnInterrupts,
} from "./turn-interrupts.ts";

type TurnRow = typeof turns.$inferSelect;

/*
 * The steps confirmExecutionGoneAtomic takes, in one transaction and in the
 * order it calls them. Each step expects the locks the steps before it took:
 * the launch row, then the session row, then the execution's attempts.
 */

/**
 * How a turn whose worker went away ends: its terminal reason, and the words
 * its receipt and the session's status event carry. The error code stays
 * WORKER_OWNERSHIP_LOST whatever the reason.
 */
export type LostWorkerTurnEnd = { reason: string; message: string };

/** A worker that gave its lease up by itself. */
export const WORKER_OWNERSHIP_LOST_END: LostWorkerTurnEnd = {
  reason: WORKER_OWNERSHIP_LOST_REASON,
  message:
    "the worker lost its lease before the turn was finalized; the session goes on from its last checkpoint",
};

/** A worker that went away with no word, where no person asked for the stop. */
export const WORKER_GONE_END: LostWorkerTurnEnd = {
  reason: TURN_WORKER_GONE_REASON,
  message:
    "the worker went away before the turn was finalized; the session goes on from its last checkpoint",
};

type Settled = { settled: ConfirmExecutionGoneResult };
type ExitTurn = { id: number; sequence: number };

export async function revokeCredentials(
  tx: Database,
  attemptId: string,
  now: Date,
) {
  await tx
    .update(workerCredentials)
    .set({ revokedAt: now })
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        isNull(workerCredentials.revokedAt),
      ),
    );
}

/**
 * Locks the launch row, then judges whether the exit is this caller's to
 * settle: a resource of an incarnation the caller never saw, or a launch the
 * scheduler is rebuilding, is answered here and nothing else is touched.
 */
export async function lockLaunchForExit(
  tx: Database,
  input: ConfirmExecutionGoneInput,
): Promise<
  | Settled
  | {
      launch:
        | { claimedAttemptId: string | null; replacementReason: string | null }
        | undefined;
    }
> {
  const { executionId, incarnation } = input;
  const [launch] = await tx
    .select({
      claimedAttemptId: workerLaunches.claimedAttemptId,
      nonceHash: workerLaunches.nonceHash,
      replacementReason: workerLaunches.replacementReason,
    })
    .from(workerLaunches)
    .where(eq(workerLaunches.executionId, executionId))
    .limit(1)
    .for("update");
  if (
    incarnation !== undefined &&
    (!launch ||
      (launch.nonceHash ? launchNonceFingerprint(launch.nonceHash) : null) !==
        incarnation.nonceFingerprint ||
      (incarnation.claimed !== undefined &&
        (launch.claimedAttemptId !== null) !== incarnation.claimed))
  ) {
    // Judged under the row lock a create's credential issue and a
    // claim both take, so the caller's resource either is still the
    // launch's incarnation here or has been succeeded by one it never
    // saw — whose binding is not the caller's to end.
    return {
      settled: {
        sessionReleased: false,
        slotReleased: false,
        superseded: true,
      },
    };
  }
  if (
    launch &&
    launch.replacementReason !== null &&
    launch.claimedAttemptId === null
  ) {
    // The scheduler has committed to rebuilding this launch from its
    // intent and may be between the teardown and the create right
    // now. Its resource being gone is that plan in progress, not an
    // exit: releasing here would hand the session a new launch under
    // a new generation, which is exactly what the record exists to
    // prevent. A claimed launch is never rebuilt, so it stays
    // confirmable whatever the column says; so does one asked to go,
    // which is killed rather than rebuilt — a replacement recorded
    // after the terminate would otherwise hold its slot forever.
    const [execution] = await tx
      .select({ desiredState: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, executionId))
      .limit(1);
    if (execution?.desiredState !== "terminated") {
      return {
        settled: {
          deferred: true,
          sessionReleased: false,
          slotReleased: false,
        },
      };
    }
  }
  return { launch };
}

/**
 * Locks the session bound to the execution, then its attempts through the
 * ownership judgment. A worker that said it lost its lease is judged only
 * once that lease has run out too: until then nothing is settled.
 */
export async function lockSessionForExit(
  tx: Database,
  input: ConfirmExecutionGoneInput,
): Promise<
  Settled | { found: SessionRow | undefined; ownership: "lost" | "no" }
> {
  const { executionId } = input;
  const [found] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.executionId, executionId))
    .limit(1)
    .for("update");
  // Before the slot and the binding go back.
  const ownership = await ownershipLoss(tx, {
    executionId,
    sessionId: found?.id ?? null,
    said: input.endReason === WORKER_LEASE_LOST_END_REASON,
  });
  if (ownership === "waiting") {
    return {
      settled: {
        leasePending: true,
        sessionReleased: false,
        slotReleased: false,
      },
    };
  }
  return { found, ownership };
}

/**
 * Whether the worker of an execution seen gone gave its lease up by itself.
 * `lost` takes both halves: the scheduler saw it exit as a worker that lost
 * its lease (`said`, or the mark an earlier look left on the attempt), and
 * every lease the execution held has run out on the database clock, so the
 * server no longer counts it the owner either. `waiting`: it said so, but a
 * lease is still live under an open turn that nothing asked to kill; the mark
 * is left for the look that comes after the lease runs out. `no`: judged as
 * any other vanished worker.
 */
async function ownershipLoss(
  tx: Database,
  input: { executionId: string; sessionId: string | null; said: boolean },
): Promise<"lost" | "waiting" | "no"> {
  const held = await tx
    .select({
      endReason: attempts.endReason,
      leaseExpiresAt: attempts.leaseExpiresAt,
    })
    .from(attempts)
    .where(eq(attempts.executionId, input.executionId))
    .for("update");
  if (
    held.length === 0 ||
    !(
      input.said ||
      held.some((attempt) => attempt.endReason === WORKER_LEASE_LOST_END_REASON)
    )
  ) {
    return "no";
  }
  const at = await dbNow(tx);
  if (
    held.every((attempt) => attempt.leaseExpiresAt.getTime() < at.getTime())
  ) {
    return "lost";
  }
  if (input.sessionId === null) return "no";
  const [open] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .limit(1);
  // Nothing to judge: the exit settles now, as an idle worker's does.
  if (!open) return "no";
  // Nor is a kill asked of the execution held up: the stop or the fence
  // that asked for it settles now, as before.
  const [execution] = await tx
    .select({ desiredState: executions.desiredState })
    .from(executions)
    .where(eq(executions.id, input.executionId))
    .limit(1);
  if (execution?.desiredState === "terminated") return "no";
  await tx
    .update(attempts)
    .set({ endReason: WORKER_LEASE_LOST_END_REASON })
    .where(
      and(
        eq(attempts.executionId, input.executionId),
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
        isNull(attempts.endReason),
      ),
    );
  return "waiting";
}

/** One slot returns per launch, however many times the exit is seen. */
export async function releaseLaunchSlot(
  tx: Database,
  executionId: string,
  now: Date,
): Promise<boolean> {
  const slot = await tx
    .update(workerLaunches)
    .set({ slotReleasedAt: now })
    .where(
      and(
        eq(workerLaunches.executionId, executionId),
        isNull(workerLaunches.slotReleasedAt),
      ),
    )
    .returning({ executionId: workerLaunches.executionId });
  return slot.length === 1;
}

/** Returns when the execution was observed, never earlier than before. */
export async function observeExecutionTerminated(
  tx: Database,
  executionId: string,
  now: Date,
): Promise<{ observedAt: Date | null } | undefined> {
  const [observed] = await tx
    .update(executions)
    .set({
      observedState: "terminated",
      desiredState: "terminated",
      observedAt: sql`GREATEST(${executions.observedAt}, ${now})`,
    })
    .where(eq(executions.id, executionId))
    .returning({ observedAt: executions.observedAt });
  return observed;
}

/** Every attempt of the execution still open is lost, its credentials revoked. */
export async function endOpenAttempts(
  tx: Database,
  input: { executionId: string; endReason: string | undefined; now: Date },
): Promise<void> {
  const { executionId, now } = input;
  const open = await tx
    .update(attempts)
    .set({
      state: "lost",
      endedAt: now,
      // The mark an earlier look left says more than this one can.
      endReason: sql`COALESCE(${attempts.endReason}, ${input.endReason ?? "execution_gone"})`,
    })
    .where(
      and(
        eq(attempts.executionId, executionId),
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
      ),
    )
    .returning({ id: attempts.id });
  for (const attempt of open) {
    await revokeCredentials(tx, attempt.id, now);
  }
}

type LostTurnsInput = {
  sessionId: string;
  now: Date;
  controlResults: ControlResultEvent[];
  settlePushIntents: (turnRowId: number) => Promise<unknown>;
};

/**
 * Whether a person asked for the stop this exit is the end of: the session
 * is being terminated or closed, its execution was revoked, or an interrupt
 * of an open turn still waits. Nobody can say what such a turn did, so it is
 * left unknown. Not read from the execution's desired state, which the lease
 * sweep writes as a person's terminate does.
 */
async function personAskedForStop(
  tx: Database,
  session: Pick<SessionRow, "id" | "admissionState" | "executionRevokedAt">,
): Promise<boolean> {
  return (
    session.admissionState === "stopping" ||
    session.admissionState === "closing" ||
    session.admissionState === "closed" ||
    session.executionRevokedAt !== null ||
    (await openTurnInterruptAsked(tx, session.id))
  );
}

/**
 * How many times one request runs when each run is cut off with no trace of
 * having reached outside: the first and two more, as a mention turn and a
 * failing startup are tried. It ends the platform's own runs and refuses
 * nothing: a person's [Continue] and new input are taken whatever the count.
 */
export const CUT_TURN_RUNS = 3;

/**
 * What became of a cut-off turn's input: run again by itself, or not, after
 * the turn that was itself such a run (`gave_up`).
 */
export type CutTurnRetry = "again" | "gave_up";

type ExitSession = Pick<
  SessionRow,
  | "id"
  | "ownerId"
  | "workspaceId"
  | "agentReleaseId"
  | "admissionState"
  | "executionRevokedAt"
>;

/**
 * Which exits fail their open turns rather than leave them unknown, and how
 * those turns end: a worker that gave its lease up by itself, once that
 * lease has run out (`ownership` "lost"), and any other worker that went
 * away where no person asked for the stop. Each such turn's input may run
 * again by itself (retryCutTurn).
 */
export async function failLostWorkerTurns(
  tx: Database,
  input: Omit<LostTurnsInput, "sessionId"> & {
    session: ExitSession;
    ownership: "lost" | "no";
  },
): Promise<{
  turns: ExitTurn[];
  end: LostWorkerTurnEnd | null;
  retry: CutTurnRetry | null;
}> {
  const { ownership, session, ...rest } = input;
  const end =
    ownership === "lost"
      ? WORKER_OWNERSHIP_LOST_END
      : (await personAskedForStop(tx, session))
        ? null
        : WORKER_GONE_END;
  if (end === null) return { turns: [], end, retry: null };
  const turns = await endLostWorkerTurns(tx, {
    ...rest,
    sessionId: session.id,
    end,
  });
  let retry: CutTurnRetry | null = null;
  for (const turn of turns) {
    retry = (await retryCutTurn(tx, { session, turnRowId: turn.id })) ?? retry;
  }
  return { turns, end, retry };
}

/**
 * Runs a cut-off turn's input again by itself when nothing says the turn
 * reached outside (cutTurnLeftTrace: no mark of a call let out, no accepted
 * call_mcp receipt) and the input has run fewer than CUT_TURN_RUNS times.
 * Not when a turn already waits behind it, which goes on from it
 * (cut-off-input.ts); not under an admission other than active; not for a
 * requester, agent or routine that could not ask for it now. A turn passed
 * over is left to a person's [Continue], as every cut-off turn was before.
 * Who started the session is not read: only the turn row and what it names.
 *
 * The new turn copies the cut-off one, as a start_fresh rerun does, and is
 * the one continuation a person's [Continue] of that turn would queue: it
 * takes that continuation's key, so a press answers with it. Its launch
 * waits out the startup backoff, on the column the launch gate reads; the
 * failure count stays as it is, so no startup failure is reported.
 */
async function retryCutTurn(
  tx: Database,
  input: { session: ExitSession; turnRowId: number },
): Promise<CutTurnRetry | null> {
  const { session } = input;
  const [cut] = await tx
    .select()
    .from(turns)
    .where(eq(turns.id, input.turnRowId))
    .limit(1);
  if (cut === undefined) return null;
  const runs = await cutTurnRuns(tx, cut);
  const continuation: IdempotencyScope = {
    principal: session.ownerId,
    actor: null,
    requestId: null,
    operation: APPEND_MESSAGE,
    resource: `${session.id}:continue`,
    key: String(cut.sequence),
  };
  const again =
    runs < CUT_TURN_RUNS &&
    session.admissionState === "active" &&
    !(await turnBehind(tx, cut)) &&
    (await findIdempotent(tx, continuation)) === undefined &&
    !(await cutTurnLeftTrace(tx, {
      ownerId: session.ownerId,
      sessionId: session.id,
      turnSequence: cut.sequence,
    })) &&
    (await requesterStands(tx, session, cut));
  if (!again) return runs > 1 ? "gave_up" : null;
  const [last] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(eq(turns.sessionId, session.id));
  const sequence = (last?.sequence ?? cut.sequence) + 1;
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId: session.id,
      sequence,
      message: cut.message,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      actorId: cut.actorId,
      channel: cut.channel,
      // The Slack message stays the cut-off turn's: the new one is no reply to it.
      slackMessage: null,
      traceContext: cut.traceContext,
      usageBasis: cut.usageBasis,
      usageTeamId: cut.usageTeamId,
      requesterKind: cut.requesterKind,
      requesterId: cut.requesterId,
      requesterAuth: cut.requesterAuth,
      callerChannel: cut.callerChannel ?? cut.slackMessage?.channel_id ?? null,
      callerLimitDigest: cut.callerLimitDigest,
      sources: cut.sources,
      prependedTurn: cut.sequence,
      prependSkipReason: "retry",
      sentByPerson: cut.sentByPerson,
      fromPersonMessage: cut.fromPersonMessage,
      ...(await carriedTurnQueue(tx, session.id, cut)),
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert turn");
  await enqueueWithin(tx, {
    sessionId: session.id,
    turnId: turn.id,
    payload: { message: cut.message },
  });
  const receiptId = randomUUID();
  const response: PostSessionMessageResponse = {
    turn_id: String(sequence),
    receipt_id: receiptId,
    receipt_status: "accepted",
  };
  await insertAcceptance(
    tx,
    systemReceipt({
      id: receiptId,
      ownerId: session.ownerId,
      operation: APPEND_MESSAGE,
      targetRef: {
        session_id: session.id,
        turn_id: String(sequence),
        request_id: null,
      },
      result: response,
      requestId: null,
    }),
    {
      principal: continuation.principal,
      operation: continuation.operation,
      resource: continuation.resource,
      key: continuation.key,
      payloadHash: payloadHash({ continue_turn: cut.sequence }),
    },
  );
  await tx
    .update(sessions)
    .set({ restoreRetryAt: fromDbNow(launchRetryDelayMs(runs)) })
    .where(eq(sessions.id, session.id));
  return "again";
}

/** How many runs of one input the cut-off turn ends: it and the runs before it. */
async function cutTurnRuns(
  tx: Database,
  cut: Pick<TurnRow, "sessionId" | "prependedTurn" | "prependSkipReason">,
): Promise<number> {
  let runs = 1;
  let at = cut;
  while (
    runs < CUT_TURN_RUNS &&
    at.prependSkipReason === "retry" &&
    at.prependedTurn !== null
  ) {
    const [before] = await tx
      .select({
        sessionId: turns.sessionId,
        prependedTurn: turns.prependedTurn,
        prependSkipReason: turns.prependSkipReason,
      })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, cut.sessionId),
          eq(turns.sequence, at.prependedTurn),
        ),
      )
      .limit(1);
    if (before === undefined) break;
    runs += 1;
    at = before;
  }
  return runs;
}

/** A turn after the cut-off one that goes on from it, as [Continue] reads it. */
async function turnBehind(
  tx: Database,
  cut: Pick<TurnRow, "sessionId" | "sequence">,
): Promise<boolean> {
  const [later] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, cut.sessionId),
        gt(turns.sequence, cut.sequence),
        ne(turns.status, "cancelled"),
      ),
    )
    .limit(1);
  return later !== undefined;
}

/**
 * Whether whoever the cut-off turn ran for could ask for it now: the
 * session's agent is active, and the person (their user and membership),
 * the key, the routine or the Slack bot the turn names is still there and
 * may use the agent. Read, not locked: the session row is held, and these
 * rows come before it in the lock order a revocation takes them in. A turn
 * with no requester of its own (the platform's, or a session with no
 * workspace) asks for nothing beyond the agent.
 */
async function requesterStands(
  tx: Database,
  session: Pick<SessionRow, "workspaceId" | "agentReleaseId">,
  cut: Pick<TurnRow, "actorId" | "requesterKind" | "requesterId">,
): Promise<boolean> {
  const [agent] =
    session.agentReleaseId === null
      ? []
      : await tx
          .select({ id: agents.id, status: agents.status })
          .from(agentReleases)
          .innerJoin(agents, eq(agents.id, agentReleases.agentId))
          .where(eq(agentReleases.id, session.agentReleaseId))
          .limit(1);
  if (session.agentReleaseId !== null && agent?.status !== "active") {
    return false;
  }
  const workspaceId = session.workspaceId;
  const id = cut.requesterId;
  const kind = cut.requesterKind;
  const may = (who: {
    userId: string | null;
    role: string | null;
    keyAgentId?: string | null;
  }) =>
    agent === undefined || workspaceId === null
      ? Promise.resolve(true)
      : usageOf(tx, {
          workspaceId,
          agentId: agent.id,
          who: { keyAgentId: null, ...who },
          lock: false,
        }).then((usage) => usage.allowed);
  if (kind === "user" || (kind === null && cut.actorId !== null)) {
    const role = await memberRole(tx, workspaceId, id ?? cut.actorId);
    return role !== null && (await may({ userId: id ?? cut.actorId, role }));
  }
  if (kind === null || id === null) return kind === null;
  if (workspaceId === null || agent === undefined) return false;
  if (kind === "routine") {
    const [routine] = await tx
      .select({ id: routines.id })
      .from(routines)
      .where(
        and(
          eq(routines.id, id),
          eq(routines.workspaceId, workspaceId),
          eq(routines.agentId, agent.id),
          eq(routines.state, "on"),
        ),
      )
      .limit(1);
    return routine !== undefined;
  }
  if (kind === "slack_bot") {
    const [allows] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.id, agent.id),
          arrayContains(agents.slackAllowedBotUserIds, [id]),
        ),
      )
      .limit(1);
    return allows !== undefined;
  }
  // The agent's own turn, a push follow-up: the agent is all it needs.
  if (kind === "agent") return true;
  if (kind !== "api_key") return false;
  const [key] = await tx
    .select({
      kind: apiKeys.kind,
      createdByUserId: apiKeys.createdByUserId,
      agentId: apiKeys.agentId,
      lapsed: sql<boolean>`${apiKeys.revokedAt} IS NOT NULL OR ${apiKeys.expiresAt} <= now()`,
    })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId)))
    .limit(1);
  if (key === undefined || key.lapsed) return false;
  if (key.kind !== "personal") {
    // A key bound to an agent reaches that agent alone (keyReaches).
    if (key.agentId !== null && key.agentId !== agent.id) return false;
    return may({ userId: null, role: null, keyAgentId: key.agentId });
  }
  const role = await memberRole(tx, workspaceId, key.createdByUserId);
  return role !== null && (await may({ userId: key.createdByUserId, role }));
}

/** The person's role in the workspace while they and their membership stand. */
async function memberRole(
  tx: Database,
  workspaceId: string | null,
  userId: string | null,
): Promise<string | null> {
  if (userId === null) return null;
  const [user] = await tx
    .select({ disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (user === undefined || user.disabledAt !== null) return null;
  // A session with no workspace has no membership to lose.
  if (workspaceId === null) return "";
  const [member] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, userId),
        isNull(memberships.disabledAt),
      ),
    )
    .limit(1);
  return member?.role ?? null;
}

/**
 * A worker that went away wrote nothing after it: its turn failed, ending
 * as `end` says, and the session goes on from its last checkpoint. Only a
 * turn that left no trace of reaching outside runs again by itself
 * (retryCutTurn); what any other did after that checkpoint is for a person
 * to check. `settlePushIntents` is the action domain's settlement of each
 * turn's push intents, run in its place in this order.
 */
export async function endLostWorkerTurns(
  tx: Database,
  input: LostTurnsInput & { end: LostWorkerTurnEnd },
): Promise<ExitTurn[]> {
  const { sessionId, now, end } = input;
  const lostTurns = await tx
    .update(turns)
    .set({
      status: "failed",
      endedAt: now,
      terminalReason: end.reason,
    })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  for (const turn of lostTurns) {
    input.controlResults.push(
      ...(await settleTurnInterrupts(tx, {
        sessionId,
        turnRowId: turn.id,
        turnSequence: turn.sequence,
        terminal: "failed",
        terminalReason: end.reason,
        at: now,
      })),
    );
    // The turn left no state to push.
    await input.settlePushIntents(turn.id);
  }
  if (lostTurns.length > 0) {
    // A terminal head would block delivery of what is queued behind it.
    await tx.delete(queueMessages).where(
      inArray(
        queueMessages.turnId,
        lostTurns.map((turn) => turn.id),
      ),
    );
    // `result` stays the acceptance response (receiptSchema.result).
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: { code: "WORKER_OWNERSHIP_LOST", message: end.message },
        updatedAt: now,
      })
      .where(
        and(
          inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          inArray(
            sql`${receipts.targetRef}->>'turn_id'`,
            lostTurns.map((turn) => String(turn.sequence)),
          ),
        ),
      );
  }
  return lostTurns;
}

/**
 * Any other turn that was handed to the execution and never finalized has
 * no knowable result now that the execution is gone. Saying nothing would
 * leave it looking like work in progress, so it is recorded as unknown here
 * and its input stays on the queue until an operator decides. The judgement
 * lives in the same transaction that removes the binding.
 */
export async function markUnresolvedTurns(
  tx: Database,
  input: {
    sessionId: string;
    now: Date;
    controlResults: ControlResultEvent[];
  },
): Promise<ExitTurn[]> {
  const { sessionId, now } = input;
  const unresolved = await tx
    .update(turns)
    .set({
      status: "outcome_unknown",
      outcomeUnknown: true,
      endedAt: now,
      terminalReason: "execution_gone",
    })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  for (const turn of unresolved) {
    input.controlResults.push(
      ...(await settleTurnInterrupts(tx, {
        sessionId,
        turnRowId: turn.id,
        turnSequence: turn.sequence,
        terminal: "outcome_unknown",
        terminalReason: "execution_gone",
        at: now,
      })),
    );
  }
  return unresolved;
}

/**
 * Requests the gone worker raised can never be answered by it; left open
 * they would keep the session reporting pending input forever. A parked one
 * was never the worker's to answer: it stays open.
 */
export async function closeGoneWorkerRequests(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<void> {
  const closed = await closeWorkerRequests(tx, sessionId, now);
  await abandonUndeliveredAnswers(tx, sessionId, now);
  await abandonUndeliveredParked(tx, sessionId, now);
  await recordLostInputWait(tx, { sessionId, closed, now });
}

/** The input receipt of each turn left unknown goes unknown with it. */
export async function markUnresolvedReceipts(
  tx: Database,
  input: { sessionId: string; unresolved: readonly ExitTurn[]; now: Date },
): Promise<void> {
  const { sessionId, now } = input;
  for (const turn of input.unresolved) {
    // `result` stays the acceptance response (receiptSchema.result).
    await tx
      .update(receipts)
      .set({
        status: "unknown",
        error: {
          code: "RECOVERY_REQUIRED",
          message: "execution ended before the turn was finalized",
        },
        updatedAt: now,
      })
      .where(
        and(
          inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          sql`${receipts.targetRef}->>'turn_id' = ${String(turn.sequence)}`,
        ),
      );
  }
}

export type ExitSettlement = Awaited<ReturnType<typeof judgeExitSettlement>>;

/**
 * Where the exit leaves the session, judged from what the steps before it
 * left: it reads, and writes nothing.
 */
export async function judgeExitSettlement(
  tx: Database,
  input: {
    session: SessionRow;
    launch: { claimedAttemptId: string | null } | undefined;
    unresolved: readonly ExitTurn[];
    lost: {
      turns: readonly ExitTurn[];
      end: LostWorkerTurnEnd | null;
      retry?: CutTurnRetry | null;
    };
  },
) {
  const { session, launch, unresolved } = input;
  const { turns: lostTurns, end: lostEnd } = input.lost;
  const lostRetry = input.lost.retry ?? null;
  // A session that asked for this kill (terminate, execution
  // revocation) lands in `stopped`. A turn the kill left unresolved
  // still holds it for a recovery decision, as after any other exit,
  // but its status says stopped: the operator asked for the stop, the
  // session did not fail. A session an operator already closed stays
  // closed: the unknown turn is recorded above, but nothing reopens
  // the session.
  const stopping = session.admissionState === "stopping";
  const unresolvedStatus = stopping ? "stopped" : "failed";
  const closed = session.admissionState === "closed";
  // A pause completes only here, on the observed absence, and only onto
  // a checkpoint that covers every turn that ran. One that cannot has
  // lost the only attempt that could still have committed it
  // the pause fails and the session is active again, as after any lost
  // worker, so a new one restores the last trusted checkpoint for the
  // queued input — unless that checkpoint leaves a turn behind, which
  // the context check below hands to an operator. A blocking pending reason (a dropped mirror batch, or
  // one this build does not know) cannot be carried on from, so that
  // one goes to an operator instead, as a cancel would.
  // A close drains and settles the same way, into closed.
  const drain = drainOf(session.admissionState);
  const pauseBlockedBy =
    drain !== undefined && unresolved.length === 0
      ? await drainBlocker(tx, session)
      : undefined;
  const drained = pauseBlockedBy === null;
  const paused = drained && drain?.settlesInto === "paused";
  const closedNow = drained && drain?.settlesInto === "closed";
  const pauseFailed = pauseBlockedBy !== undefined && pauseBlockedBy !== null;
  // Nor does a session a deleted source stopped go back to active: it
  // would sit there with nothing able to run or close it cleanly, so
  // it waits for an operator's close.
  const pauseFailedInto =
    storedPendingReasonHoldsWork(session.checkpointPendingReason) ||
    session.sourceDeletedAt !== null
      ? "recovery_required"
      : "active";
  // A worker that claimed a resuming session and ended before it
  // reported ready did not prove the checkpoint restores, nor that it
  // cannot: the session stays resuming and is signalled again until
  // RESUME_LAUNCH_LIMIT claimed launches have died that way, then an
  // operator decides. A launch that never claimed spends nothing. An
  // engine that lacks a feature the settings need fails it at once:
  // every launch would refuse the same way.
  const resumeClaimed =
    session.admissionState === "resuming"
      ? (launch?.claimedAttemptId ?? null)
      : null;
  const resumeUnsupported =
    resumeClaimed === null
      ? null
      : await unsupportedFeaturesEndReason(tx, resumeClaimed);
  const resumeFailed =
    resumeClaimed !== null &&
    (resumeUnsupported !== null ||
      (await resumeLaunchesSpent(tx, session.id)) >= RESUME_LAUNCH_LIMIT);
  // A session left taking work would hand its next input to a worker
  // that cannot restore the turns it ran. Judged here, where
  // the loss becomes certain, so it shows before anyone sends another
  // message; the claim gate stays the one that cannot be bypassed. A
  // failed pause lands here too: the pointer it could not advance is
  // exactly the one that leaves the last turn uncovered.
  const activeNow =
    session.admissionState === "active" ||
    (pauseFailed && pauseFailedInto === "active");
  const coverage =
    !closed && unresolved.length === 0 && activeNow
      ? await contextCoverage(tx, session)
      : null;
  // Not under a restart a person asked for: the turns this worker left
  // uncovered are the context given up, which the next claim writes off.
  const contextLost =
    coverage !== null &&
    session.contextRestartRequestedAt === null &&
    contextGap(session, coverage);
  // The worker claimed and ended before it was ready for input: its
  // restore never reported ready, or it never asked for input
  // . Without counting it the session goes straight back in
  // line and the next worker fails the same way, one generation after
  // another. A resume counts its own launches; a pause, terminate,
  // close or revocation has taken the session out of `active`.
  const failedStartup =
    session.admissionState === "active" &&
    unresolved.length === 0 &&
    !contextLost &&
    launch?.claimedAttemptId != null &&
    session.restoreAttemptId === launch.claimedAttemptId
      ? launch.claimedAttemptId
      : null;
  // Where a lost turn leaves a session nothing below moves: taking
  // input with nothing running, as after an idle worker's end. Never
  // `failed`: the session did not fail, and no launch is counted.
  const [waiting] =
    lostTurns.length === 0 || closed
      ? []
      : await tx
          .select({ queued: count() })
          .from(turns)
          .where(
            and(eq(turns.sessionId, session.id), eq(turns.status, "queued")),
          );
  const lostInto =
    waiting === undefined
      ? null
      : waiting.queued > 0
        ? ("queued" as const)
        : ("idle" as const);
  return {
    unresolvedCount: unresolved.length,
    lostCount: lostTurns.length,
    stopping,
    unresolvedStatus,
    closed,
    drain,
    pauseBlockedBy,
    drained,
    paused,
    closedNow,
    pauseFailed,
    pauseFailedInto,
    resumeUnsupported,
    resumeFailed,
    activeNow,
    coverage,
    contextLost,
    failedStartup,
    lostInto,
    lostEnd,
    lostRetry,
  } as const;
}

/** The binding goes, the epoch moves, and the admission the judgment named. */
export async function writeExitSession(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  now: Date,
): Promise<void> {
  const {
    lostInto,
    closed,
    unresolvedCount,
    unresolvedStatus,
    stopping,
    paused,
    closedNow,
    pauseFailed,
    pauseFailedInto,
  } = settlement;
  await tx
    .update(sessions)
    .set({
      podId: null,
      executionId: null,
      leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
      restoreAttemptId: null,
      updatedAt: now,
      ...(lostInto === null ? {} : { status: lostInto, lastTurnAt: now }),
      ...(closed
        ? {}
        : unresolvedCount > 0
          ? {
              status: unresolvedStatus,
              admissionState: "recovery_required" as const,
            }
          : stopping
            ? {
                status: "stopped" as const,
                admissionState: "stopped" as const,
              }
            : paused
              ? { admissionState: "paused" as const }
              : closedNow
                ? {
                    status: "stopped" as const,
                    admissionState: "closed" as const,
                  }
                : pauseFailed
                  ? pauseFailedInto === "active"
                    ? { admissionState: "active" as const }
                    : {
                        status: "failed" as const,
                        admissionState: "recovery_required" as const,
                      }
                  : {}),
    })
    .where(eq(sessions.id, session.id));
}

/**
 * What the run's end leaves to judge or count: the achievement judgment of
 * a run that ended with nothing unknown, a startup that never got ready, a
 * resume that has spent its launches. Returns the startup's outcome.
 */
export async function settleRunEnd(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  now: Date,
) {
  const { unresolvedCount, stopping, paused, closedNow, closed } = settlement;
  // The run ended with nothing left unknown: idle between turns,
  // paused or closed. A pause or close of a session with no run has
  // nothing running to stop, and its last run already queued this.
  if (
    unresolvedCount === 0 &&
    !stopping &&
    (paused ||
      closedNow ||
      closed ||
      (session.admissionState === "active" && session.status === "idle"))
  ) {
    await queueAchievementJudgment(tx, session.id, { trigger: "idle" });
  }
  const startupOutcome =
    settlement.failedStartup === null
      ? null
      : await recordStartupFailure(tx, {
          session,
          attemptId: settlement.failedStartup,
          now,
        });
  if (settlement.resumeFailed && unresolvedCount === 0) {
    await failResume(tx, {
      sessionId: session.id,
      error: {
        code: "RECOVERY_REQUIRED",
        message:
          settlement.resumeUnsupported ??
          `${RESUME_LAUNCH_LIMIT} executions restoring the checkpoint ended before any reported ready`,
      },
      now,
    });
  }
  return startupOutcome;
}

/** The open pause or close receipt settles with the drain it waited on. */
export async function settleDrainReceipt(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
): Promise<void> {
  const { drain, pauseBlockedBy, pauseFailedInto } = settlement;
  if (settlement.paused) {
    await tx
      .update(receipts)
      .set({
        status: "succeeded",
        error: null,
        result: await pauseReceiptResult(tx, session),
        updatedAt: observedAt,
      })
      .where(openPauseReceipt(session.id));
  } else if (settlement.pauseFailed) {
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: {
          code:
            pauseFailedInto === "active"
              ? "CHECKPOINT_UNAVAILABLE"
              : "RECOVERY_REQUIRED",
          message: `the execution ended before the ${drain?.operation} could commit (${pauseBlockedBy})`,
        },
        updatedAt: observedAt,
      })
      .where(openDrainReceipt(session.id));
  }
}

/**
 * Every admission this exit settles is a status change the event stream has
 * to carry, or a client following it stays at stopping, pausing or wherever
 * the unknown turn left it. Written in the transaction that settles the kill
 * and pause receipts, so the stream never reports stopped under an open
 * terminate. A lost turn under an admission this exit does not settle: the
 * stream says why the turn ended and that the session stays.
 */
export async function recordExitStatus(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
): Promise<void> {
  const {
    closed,
    unresolvedCount,
    unresolvedStatus,
    stopping,
    drained,
    drain,
    pauseFailed,
    pauseFailedInto,
    pauseBlockedBy,
    lostInto,
    lostEnd,
    lostRetry,
  } = settlement;
  const settledInto = closed
    ? null
    : unresolvedCount > 0
      ? "recovery_required"
      : stopping
        ? "stopped"
        : drained
          ? (drain?.settlesInto ?? null)
          : pauseFailed
            ? pauseFailedInto
            : null;
  if (settledInto !== null) {
    await recordStatus(tx, {
      sessionId: session.id,
      phase:
        settledInto === "recovery_required"
          ? // A failed pause has no unresolved turn and is not stopping.
            unresolvedCount > 0
            ? unresolvedStatus
            : "failed"
          : settledInto === "stopped" || settledInto === "closed"
            ? "stopped"
            : // A park settles paused with its requests still open.
              publicStatus(
                session.status,
                await awaitingInputAt(tx, session.id, await dbNow(tx)),
              ),
      extra: {
        admission_state: settledInto,
        ...(pauseFailed
          ? {
              [drain?.operation === "close" ? "close_failed" : "pause_failed"]:
                pauseBlockedBy,
            }
          : {}),
      },
      turnRowId: null,
      now: observedAt,
    });
  }
  if (lostInto !== null && lostEnd !== null && settledInto === null) {
    await recordStatus(tx, {
      sessionId: session.id,
      phase: lostInto,
      extra: {
        admission_state: session.admissionState,
        code: "WORKER_OWNERSHIP_LOST",
        // Which of the two ends it was: the code is the same for both.
        terminal_reason: lostEnd.reason,
        message: lostEnd.message,
        failed_turn_count: settlement.lostCount,
        // Whether its input runs again by itself, or ran its last time.
        ...(lostRetry === null ? {} : { retry: lostRetry }),
      },
      turnRowId: null,
      now: observedAt,
    });
  }
}

/**
 * Answers that came while the park was still draining could not carry it
 * on then; with the asker gone, the session can.
 */
export async function carryParkedAnswers(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
  sources: ContinuationSources,
): Promise<void> {
  if (
    settlement.closed ||
    settlement.closedNow ||
    settlement.unresolvedCount > 0
  ) {
    return;
  }
  const [settled] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, session.id))
    .limit(1);
  if (settled) {
    await closeParkedGroup(
      tx,
      settled,
      { by: "execution_gone", at: observedAt },
      sources,
    );
  }
}

/**
 * A close that drained finishes here; a close with nothing to drain closed
 * the session at once and waited only on this absence.
 */
export async function settleCloseReceipts(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  input: { observedAt: Date; controlResults: ControlResultEvent[] },
): Promise<void> {
  const { observedAt, controlResults } = input;
  if (settlement.closedNow) {
    const [open] = await tx
      .select({ id: receipts.id, acceptedAt: receipts.createdAt })
      .from(receipts)
      .where(openDrainReceipt(session.id))
      .limit(1);
    if (open) {
      await tx
        .update(receipts)
        .set({
          status: "succeeded",
          error: null,
          result: await finishClose(tx, session, {
            receiptId: open.id,
            now: observedAt,
          }),
          updatedAt: observedAt,
        })
        .where(eq(receipts.id, open.id));
      await recordDrainedTaskClose(tx, session, open.id);
      controlResults.push({
        acceptedAt: open.acceptedAt,
        controlId: open.id,
        effectiveAt: observedAt,
        operation: "close",
        outcome: "succeeded",
        reasonCode: "drained",
        sessionId: session.id,
      });
    }
  }
  if (settlement.closed) {
    const settledCloses = await tx
      .update(receipts)
      .set({ status: "succeeded", updatedAt: observedAt })
      .where(
        and(
          eq(receipts.operation, CLOSE),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
        ),
      )
      .returning({ id: receipts.id, acceptedAt: receipts.createdAt });
    for (const settled of settledCloses) {
      controlResults.push({
        acceptedAt: settled.acceptedAt,
        controlId: settled.id,
        effectiveAt: observedAt,
        operation: "close",
        outcome: "succeeded",
        reasonCode: "execution_gone",
        sessionId: session.id,
      });
    }
  }
}

/**
 * After the pause's own outcome, so the stream ends on where the session
 * actually is.
 */
export async function raiseExitContextGap(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
): Promise<void> {
  const { coverage } = settlement;
  if (!settlement.contextLost || coverage === null) return;
  await raiseContextGap(tx, {
    session,
    coverage,
    detectedAt: "execution_gone",
    now: observedAt,
  });
}

/** A drain whose turn the exit left unknown fails its receipt. */
export async function failDrainOnUnknownTurn(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
): Promise<void> {
  const { drain } = settlement;
  if (drain === undefined || settlement.unresolvedCount === 0) return;
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "RECOVERY_REQUIRED",
        message: `execution ended before the turn the ${drain.operation} was draining was finalized`,
      },
      updatedAt: observedAt,
    })
    .where(openDrainReceipt(session.id));
}

/**
 * The terminate receipt, and an execution revocation's, succeeds only here,
 * on the observed absence; one that already went `unknown` past its
 * deadline is upgraded. The turn it names is the earliest still unknown,
 * whether it became so just now or in an earlier exit the session is still
 * recovering from.
 */
export async function settleKillReceipts(
  tx: Database,
  session: SessionRow,
  input: { now: Date; controlResults: ControlResultEvent[] },
): Promise<void> {
  const { now } = input;
  const settledKills = await tx
    .update(receipts)
    .set({
      status: "succeeded",
      error: null,
      result: terminateReceiptResult({
        checkpointRevision: session.checkpointRevision,
        unconfirmedTurnId: await earliestUnknownTurn(tx, session.id),
      }),
      updatedAt: now,
    })
    .where(
      and(
        inArray(receipts.operation, KILL_RECEIPT_OPERATIONS),
        inArray(receipts.status, ["accepted", "unknown"]),
        sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
      ),
    )
    .returning({
      acceptedAt: receipts.createdAt,
      controlId: receipts.id,
      operation: receipts.operation,
    });
  for (const settled of settledKills) {
    if (settled.operation !== "terminate") continue;
    input.controlResults.push({
      acceptedAt: settled.acceptedAt,
      controlId: settled.controlId,
      effectiveAt: now,
      operation: "terminate",
      outcome: "succeeded",
      reasonCode: "execution_gone",
      sessionId: session.id,
    });
  }
}

/**
 * Re-signal only when nothing is left unresolved: an unknown turn must not
 * be re-run by the next claim. In line from its oldest input, so a worker
 * asked to give its slot up costs its session no place.
 */
export async function signalNextWorker(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  input: { startupOutcome: string | null; now: Date },
): Promise<void> {
  const [queuedRow] = await tx
    .select({ queued: count(), earliest: min(turns.createdAt) })
    .from(turns)
    .where(and(eq(turns.sessionId, session.id), eq(turns.status, "queued")));
  const queued = queuedRow?.queued ?? 0;
  if (
    settlement.unresolvedCount === 0 &&
    ((queued > 0 &&
      settlement.activeNow &&
      !settlement.contextLost &&
      input.startupOutcome !== "recovery_required") ||
      (session.admissionState === "resuming" && !settlement.resumeFailed))
  ) {
    await tx
      .insert(unassignedSessions)
      .values({
        sessionId: session.id,
        signaledAt: queuedRow?.earliest ?? input.now,
        partition: session.partition,
      })
      .onConflictDoNothing({ target: unassignedSessions.sessionId });
  }
}
