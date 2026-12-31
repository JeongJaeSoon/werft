// Test fixtures only: sessions in every admission state, reached and moved by
// the product's own functions alone, and what each event did to one.
import type { PGlite } from "@electric-sql/pglite";
import {
  type AdmissionState,
  ENDED_ATTEMPT_STATES,
  type FinalizeRequest,
  isCutOffTurnReason,
  type RecoveryDecisionRequest,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import type {
  AdmissionEvent,
  AdmissionFacts,
  Caller,
} from "@werft-ai/platform";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { createSessionUnitOfWorkWithoutSurface } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agentUsage,
  attempts,
  events,
  receipts,
  sessionEndings,
  sessionPushes,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import {
  contextCoverage,
  contextGap,
  ranAfter,
} from "../sessions/context-gap.ts";
import { createPostgresSessionControl } from "../sessions/control-unit-of-work.ts";
import { revokeExecutionAtomic } from "../sessions/execution-revocation.ts";
import { createPostgresTurnInterrupts } from "../sessions/interrupt-control.ts";
import { reconcileExpiredLeases } from "../sessions/lease-reconcile.ts";
import type { OutsideStop } from "../sessions/outside-stop.ts";
import { hasRestorePoint } from "../sessions/pause-policy.ts";
import { RESTORE_FAILURE_LIMIT } from "../sessions/restore-failures.ts";
import {
  RESUME_LAUNCH_LIMIT,
  resumeLaunchesSpent,
} from "../sessions/resume-control.ts";
import { waitsAtSave } from "../sessions/saved-point.ts";
import { sessionAlias } from "../sessions/session-fragments.ts";
import { createPostgresSessionStops } from "../sessions/stop-control.ts";
import { createPostgresWorkerUnitOfWork } from "../sessions/worker-unit-of-work.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import {
  checkpointOf,
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "./gateway.ts";
import { launchSession } from "./launches.ts";
import { idOf, person } from "./people.ts";
import { queuedSession, sampleAppCatalog } from "./sessions.ts";
import { makeFixtureRelease, TEST_MODEL } from "./spec-pins.ts";

const CATALOG = sampleAppCatalog([TEST_MODEL]);

export type LifecycleSession = {
  sessionId: string;
  /** The newest worker that claimed it, gone or not. */
  worker?: TestWorker;
  /** Its last resume failed, and nothing took it on since. */
  resumeFailed?: boolean;
};

/** What an event did, in the words the table uses; null where it cannot happen. */
export type Observed = {
  to: AdmissionState;
  /** Why it was refused, or null. */
  refused: string | null;
  /** The receipts it wrote, and the controls' it settled, "<operation> <status>". */
  receipts: string[];
  /** What the session's thread was told. */
  told: string[];
  /** A turn ended or an ended one was decided on, and whether the Slack role was woken for one. */
  turnEnded: boolean;
  wokeForTurn: boolean;
  /** An interrupt is still open though no turn runs. */
  openInterrupt: boolean;
  /** What the session reads as after it, beside what that is read from. */
  standing: {
    status: string;
    /** The phase of the last status its stream told. */
    said: string | null;
    turns: { status: string; reason: string | null }[];
    /** A worker is asked for. */
    workerWanted: boolean;
    /** Only a person's message, or what is confirmed, takes it on from its save. */
    waitsAtSave: boolean;
  };
};

/** An event of the table, or one of the ways a turn ends or a worker goes that the table does not tell apart. */
export type LifecycleStep =
  | AdmissionEvent
  | "worker_released_unsaved"
  | "turn_failed"
  | "turn_interrupted"
  | "turn_unknown_saved"
  /** The running turn sends a push whose end nobody has learned. */
  | "push_sent"
  /** The same of a call to an MCP server. */
  | "call_sent"
  /** A terminate as an api of an older image leaves it. */
  | "older_terminate"
  /** A session that went on from its save, as an older image leaves it: stopped. */
  | "older_gap"
  /** An operator's revocation, taken back but for the state it left. */
  | "execution_revoked";

type Moved = { refused?: string; session?: LifecycleSession } | null;

const TURN_ENDED = "turn_ended";
const hasCode = (error: unknown, code: string) =>
  (error as { code?: unknown }).code === code;

/** The sessions of a workspace owner, started on its agent from the web. */
export async function sessionLifecycle(client: PGlite) {
  const setup = drizzle(client, { schema }) as unknown as Database;
  const workspaceId = crypto.randomUUID();
  const agentReleaseId = await makeFixtureRelease(setup, { workspaceId });
  const [release] = await setup
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, agentReleaseId));
  if (!release) throw new Error("no release");
  await setup
    .insert(agentUsage)
    .values({ agentId: release.agentId, workspaceId })
    .onConflictDoNothing();
  const admin = await person(setup, workspaceId, "owner");
  await joinFixtureTeam(setup, workspaceId, idOf(admin));
  if (!admin.actor) throw new Error("the owner names no one");
  const principal: Caller = {
    ...admin,
    actor: {
      ...admin.actor,
      webSessionId: webSessionIdSchema.parse(crypto.randomUUID()),
    },
  };

  let told: string[] = [];
  const db = drizzle(client, {
    schema,
    logger: {
      logQuery(_query, params) {
        if (params.includes("slack_wake") && params.includes(TURN_ENDED)) {
          told.push(TURN_ENDED);
        }
      },
    },
  });
  const surface = {
    sessionHeld: async () => false,
    continuedSources: async () => null,
    queuedInputCancelled: async () => {},
    contextRestarted: async () => {},
    handingSessionStopped: async () => false,
    accountWaitsStopped: async () => 0,
    remindersStopped: async () => {},
    waitsTakenBack: async () => 0,
    waitsOpen: async () => 0,
    workClosed: async () => {},
    stoppedOutside: async (_tx: Database, stop: OutsideStop) => {
      told.push(stop.kind);
    },
  } as unknown as Parameters<typeof createPostgresSessionControl>[1] &
    Parameters<typeof createPostgresSessionStops>[1];

  const rowOf = async (tx: Database, sessionId: string) => {
    const [row] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!row) throw new Error("the session vanished");
    return row;
  };
  const turnsOf = (tx: Database, sessionId: string) =>
    tx
      .select({
        sequence: turns.sequence,
        status: turns.status,
        reason: turns.terminalReason,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence));
  const standingOf = async (
    tx: Database,
    sessionId: string,
  ): Promise<Observed["standing"]> => {
    const [told] = await tx
      .select({ phase: sql<string>`${events.payload}->>'phase'` })
      .from(events)
      .where(and(eq(events.sessionId, sessionId), eq(events.type, "status")))
      .orderBy(desc(events.id))
      .limit(1);
    const wanted = await tx
      .select({ id: unassignedSessions.sessionId })
      .from(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, sessionId));
    const [at] = await tx
      .select({ save: sql<boolean>`${waitsAtSave(sessionAlias("sessions"))}` })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return {
      waitsAtSave: at?.save === true,
      status: (await rowOf(tx, sessionId)).status,
      said: told?.phase ?? null,
      turns: (await turnsOf(tx, sessionId)).map(({ status, reason }) => ({
        status,
        reason,
      })),
      workerWanted: wanted.length > 0,
    };
  };
  const runningTurn = async (tx: Database, sessionId: string) =>
    (await turnsOf(tx, sessionId)).find((turn) => turn.status === "running");

  const request = async (tx: Database, session: LifecycleSession) => ({
    principal,
    sessionId: session.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    expectedRevision: (await rowOf(tx, session.sessionId)).revision,
    reason: null,
    now: new Date(),
  });
  /** A control's answer: refused with its outcome, or taken. */
  const answered = (result: { outcome: string }): Moved =>
    ["accepted", "cancelled"].includes(result.outcome)
      ? {}
      : { refused: result.outcome };

  const controls = (tx: Database) => createPostgresSessionControl(tx, surface);
  const stop = async (
    tx: Database,
    { sessionId }: LifecycleSession,
    restart: { restart?: true },
  ) =>
    answered(
      await createPostgresSessionStops(tx, surface).cancelQueued({
        principal,
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        ...restart,
      }),
    );
  const decide = async (
    tx: Database,
    session: LifecycleSession,
    decision: RecoveryDecisionRequest["decision"],
  ) => {
    const unknown = (await turnsOf(tx, session.sessionId)).find(
      (turn) => turn.status === "outcome_unknown",
    );
    const onTurn =
      decision === "abandon" || decision === "confirm_completed"
        ? { target_turn_id: String(unknown?.sequence ?? 1) }
        : {};
    const { expectedRevision, reason: _, ...rest } = await request(tx, session);
    return answered(
      await controls(tx).decideRecoveryAtomic({
        ...rest,
        decision: {
          decision,
          ...onTurn,
          ...(decision === "confirm_completed" ? { evidence_ref: "seen" } : {}),
          expected_revision: expectedRevision,
          reason: "test",
        } as RecoveryDecisionRequest,
      }),
    );
  };
  const finalize = async (
    tx: Database,
    { sessionId, worker }: LifecycleSession,
    status: FinalizeRequest["terminal"]["status"],
    saves: boolean,
  ): Promise<Moved> => {
    const turn = await runningTurn(tx, sessionId);
    if (!worker || !turn) return null;
    const { checkpointRevision } = await rowOf(tx, sessionId);
    await testWorkerGateway(tx, CATALOG).finalize(worker.principal, {
      ...worker.scope,
      turn_id: String(turn.sequence),
      finalize_key: `${worker.scope.attempt_id}:${turn.sequence}`,
      final_source_sequence: 0,
      terminal: { status, reason: null, result: null, usage: null },
      checkpoint: saves
        ? checkpointOf(sessionId, (checkpointRevision ?? -1) + 1)
        : null,
    });
    return {};
  };

  const ready = async (
    tx: Database,
    { sessionId, worker }: LifecycleSession,
    restored: (revision: number | null) => number | null,
  ): Promise<Moved> => {
    if (!worker) return null;
    const { checkpointRevision } = await rowOf(tx, sessionId);
    try {
      await testWorkerGateway(tx, CATALOG).ready(worker.principal, {
        ...worker.scope,
        restored_revision: restored(checkpointRevision),
      });
    } catch (error) {
      // Told to the worker once the failed resume has committed.
      if (!hasCode(error, "CHECKPOINT_UNAVAILABLE")) throw error;
    }
    return {};
  };

  const does: Record<
    LifecycleStep,
    (tx: Database, session: LifecycleSession) => Promise<Moved>
  > = {
    input: async (tx, session) =>
      answered(
        await createSessionUnitOfWorkWithoutSurface(tx).appendInputAtomic({
          ...(await request(tx, session)),
          message: "more",
          limits: { storageLimitBytes: 1e15 },
        }),
      ),
    pause: async (tx, session) =>
      answered(await controls(tx).pauseAtomic(await request(tx, session))),
    resume: async (tx, session) =>
      answered(await controls(tx).resumeAtomic(await request(tx, session))),
    terminate: async (tx, session) =>
      answered(await controls(tx).terminateAtomic(await request(tx, session))),
    close: async (tx, session) =>
      answered(await controls(tx).closeAtomic(await request(tx, session))),
    stop: (tx, session) => stop(tx, session, {}),
    restart: (tx, session) => stop(tx, session, { restart: true }),
    interrupt: async (tx, session) => {
      const all = await turnsOf(tx, session.sessionId);
      const target =
        all.find((turn) => turn.status === "running") ??
        all.find((turn) => turn.status === "queued") ??
        all.at(-1);
      const {
        reason: _,
        expectedRevision: __,
        ...rest
      } = await request(tx, session);
      return answered(
        await createPostgresTurnInterrupts(tx, surface).interruptAtomic({
          ...rest,
          targetTurnId: String(target?.sequence),
        }),
      );
    },
    start_fresh: (tx, session) => decide(tx, session, "start_fresh"),
    abandon: (tx, session) => decide(tx, session, "abandon"),
    confirm_completed: (tx, session) =>
      decide(tx, session, "confirm_completed"),
    recovery_close: (tx, session) => decide(tx, session, "close"),
    retry_restore: (tx, session) => decide(tx, session, "retry_restore"),

    worker_claimed: async (tx, session) => {
      // Past the wait a failed startup puts before the next launch.
      await tx
        .update(sessions)
        .set({ restoreRetryAt: null })
        .where(eq(sessions.id, session.sessionId));
      try {
        return await tx.transaction(async (inner) => {
          const launch = await launchSession(inner, {
            sessionId: session.sessionId,
          });
          const claimed = await testWorkerGateway(
            inner,
            CATALOG,
          ).bootstrapClaim(
            { kind: "bootstrap" },
            {
              execution_id: launch.executionId,
              execution_generation: launch.generation,
              credential: { kind: "launch_nonce", nonce: launch.nonce },
              capabilities: { egress_start_bind: true },
            },
          );
          return {
            session: {
              ...session,
              worker: workerOf(claimed, launch.executionId),
            },
          };
        });
      } catch (error) {
        // No worker takes it: the scheduler launches none, or the test's
        // checkpoints name no image a restart could restore on.
        if (
          String(error).includes("is not launchable") ||
          hasCode(error, "BACKEND_UNAVAILABLE")
        ) {
          return null;
        }
        throw error;
      }
    },
    worker_ready: (tx, session) => ready(tx, session, (revision) => revision),
    restore_mismatch: (tx, session) =>
      ready(tx, session, (revision) => (revision ?? 0) + 1),
    input_taken: async (tx, { worker }) => {
      if (!worker) return null;
      const next = await testWorkerGateway(tx, CATALOG).nextInput(
        worker.principal,
        worker.scope,
      );
      return next.input ? {} : { refused: "no_input" };
    },
    turn_ended: (tx, session) => finalize(tx, session, "completed", true),
    turn_failed: (tx, session) => finalize(tx, session, "failed", false),
    turn_interrupted: (tx, session) =>
      finalize(tx, session, "interrupted", true),
    turn_unknown: (tx, session) =>
      finalize(tx, session, "outcome_unknown", false),
    turn_unknown_saved: (tx, session) =>
      finalize(tx, session, "outcome_unknown", true),
    worker_released: async (tx, { worker }) => {
      if (!worker) return null;
      const { released } = await testWorkerGateway(tx, CATALOG).release(
        worker.principal,
        { ...worker.scope, reason: "idle" },
      );
      return released ? {} : { refused: "stale_worker" };
    },
    worker_released_unsaved: async (tx, { sessionId, worker }) => {
      const last = (await turnsOf(tx, sessionId)).at(-1);
      if (!worker || !last) return null;
      // Its thread was told long enough ago that the saves fail.
      await tx
        .update(sessions)
        .set({ unsavedToldAt: sql`clock_timestamp() - interval '1 day'` })
        .where(eq(sessions.id, sessionId));
      const { released } = await testWorkerGateway(tx, CATALOG).release(
        worker.principal,
        {
          ...worker.scope,
          reason: "idle",
          unsaved: { turn_id: String(last.sequence), reason: "publish_failed" },
        },
      );
      return released ? {} : { refused: "stale_worker" };
    },
    lease_expired: async (tx, { worker }) => {
      if (!worker) return null;
      await tx
        .update(attempts)
        .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(attempts.id, worker.scope.attempt_id));
      return (await reconcileExpiredLeases(tx, {})).length > 0 ? {} : null;
    },
    worker_gone: async (tx, { sessionId, worker }) => {
      if (!worker || (await rowOf(tx, sessionId)).executionId === null) {
        return null;
      }
      await createPostgresWorkerUnitOfWork(tx, {
        ...conversationSessionSourceParticipation,
        audiences: async () => [{ kind: "unknown" }],
        place: async () => "unconfirmed",
        routineOn: async () => false,
        askerKind: async () => "unknown",
        channelsAnsweredNow: async () => [],
        readByMembersOnly: async () => false,
        threadPosts: async () => null,
        stoppedHandoffs: async () => null,
        absentConnections: async () => null,
        askedLanguage: async () => null,
        notices: slackSessionThreadNotices,
        stoppedOutside: surface.stoppedOutside,
        workClosed: surface.workClosed,
        routineRunTokensDue: async () => () => false,
        tellWaitEnded: async () => {},
      }).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
      });
      return {};
    },
    push_sent: async (tx, { sessionId }) => {
      const turn = await runningTurn(tx, sessionId);
      if (!turn) return null;
      await tx.insert(sessionPushes).values({
        id: crypto.randomUUID(),
        ownerId: workspaceId,
        sessionId,
        turnSequence: turn.sequence,
        requestId: crypto.randomUUID(),
        actor: {},
        repositoryId: "acme/api",
        ref: "refs/heads/agent/fix",
        commit: "a".repeat(40),
      });
      return {};
    },
    call_sent: async (tx, { sessionId }) => {
      const turn = await runningTurn(tx, sessionId);
      if (!turn) return null;
      await tx.insert(receipts).values({
        id: crypto.randomUUID(),
        ownerId: workspaceId,
        operation: "call_mcp",
        targetRef: { session_id: sessionId, turn_id: String(turn.sequence) },
        status: "accepted",
        result: { server_id: "tracker", tool: "create_issue" },
        // Not the transaction's time, which is before the turn's.
        createdAt: sql`clock_timestamp()`,
      });
      return {};
    },
    older_terminate: async (tx, session) => {
      const before = await rowOf(tx, session.sessionId);
      const taken = answered(
        await controls(tx).terminateAtomic(await request(tx, session)),
      );
      await tx
        .update(sessions)
        .set(
          before.executionId === null
            ? { admissionState: "stopped" }
            : { admissionState: "stopping", status: before.status },
        )
        .where(eq(sessions.id, session.sessionId));
      return taken;
    },
    older_gap: async (tx, { sessionId }) => {
      await tx
        .delete(sessionEndings)
        .where(eq(sessionEndings.sessionId, sessionId));
      await tx
        .update(sessions)
        .set({
          admissionState: "recovery_required",
          status: "failed",
          unsavedTurnSequence: null,
        })
        .where(eq(sessions.id, sessionId));
      return {};
    },
    execution_revoked: async (tx, { sessionId }) => {
      await revokeExecutionAtomic(tx, {
        sessionId,
        reason: "test",
        now: new Date(),
      });
      await tx
        .update(sessions)
        .set({
          executionRevokedAt: null,
          executionRevokedReason: null,
          executionRevokedBy: null,
        })
        .where(eq(sessions.id, sessionId));
      return {};
    },
  };

  /** What the table asks of a session before an event. */
  const factsOf = async (
    tx: Database,
    { sessionId, worker, resumeFailed }: LifecycleSession,
  ): Promise<AdmissionFacts> => {
    const row = await rowOf(tx, sessionId);
    const all = await turnsOf(tx, sessionId);
    const has = (status: string) => all.some((turn) => turn.status === status);
    const [attempt] = worker
      ? await tx
          .select()
          .from(attempts)
          .where(eq(attempts.id, worker.scope.attempt_id))
      : [];
    const open = [...(await receiptsOf(tx, sessionId)).values()];
    const coverage = await contextCoverage(tx, row);
    const unknown = all.find(
      ({ sequence, status }) =>
        status === "outcome_unknown" &&
        sequence > (row.unsavedTurnSequence ?? 0),
    );
    const openTurn = all
      .filter(
        ({ sequence, status, reason }) =>
          sequence > (row.unsavedTurnSequence ?? 0) &&
          (["running", "outcome_unknown"].includes(status) ||
            (status === "failed" && isCutOffTurnReason(reason))),
      )
      .at(-1);
    const pushes = await tx
      .select({ id: sessionPushes.id })
      .from(sessionPushes)
      .where(
        and(
          eq(sessionPushes.sessionId, sessionId),
          eq(sessionPushes.turnSequence, openTurn?.sequence ?? 0),
        ),
      );
    const ofContext = all.filter(
      ({ sequence, status }) =>
        sequence > (row.contextResetTurnSequence ?? 0) &&
        status !== "cancelled",
    );
    return {
      worker_bound: row.executionId !== null,
      worker_held:
        row.executionId !== null &&
        attempt !== undefined &&
        !ENDED_ATTEMPT_STATES.includes(attempt.state) &&
        attempt.leaseEpoch === row.leaseEpoch,
      turn_running: has("running"),
      turn_queued: has("queued"),
      interrupt_asked: open.includes("interrupt accepted"),
      unknown_turn: unknown !== undefined,
      unknown_covered:
        unknown !== undefined &&
        (coverage.checkpointedTurn ?? 0) >= unknown.sequence,
      restore_point: hasRestorePoint(row),
      saved_point:
        hasRestorePoint(row) &&
        row.status !== "stopped" &&
        row.restoreFailureCount < RESTORE_FAILURE_LIMIT &&
        row.contextRestartRequestedAt === null,
      outside_work: pushes.length > 0,
      uncovered:
        coverage.lastRanTurn !== null &&
        coverage.lastRanTurn >
          Math.max(coverage.checkpointedTurn ?? 0, coverage.unsavedTurn ?? 0),
      gap: contextGap(row, coverage),
      restart_asked: row.contextRestartRequestedAt !== null,
      work_to_lose:
        row.checkpointRevision !== null &&
        (row.contextResetCheckpointRevision === null ||
          row.checkpointRevision > row.contextResetCheckpointRevision ||
          (await ranAfter(tx, sessionId, row.contextResetTurnSequence ?? 0))),
      unanswered:
        (row.checkpointRevision === null ||
          (row.contextResetCheckpointRevision ?? -1) >=
            row.checkpointRevision) &&
        ofContext.length > 0 &&
        ofContext.filter(({ status }) => status !== "queued").at(-1)?.status !==
          "completed",
      restore_failed:
        hasRestorePoint(row) &&
        (row.restoreFailureCount >= RESTORE_FAILURE_LIMIT ||
          resumeFailed === true),
      last_try:
        row.admissionState === "resuming"
          ? (await resumeLaunchesSpent(tx, sessionId)) >= RESUME_LAUNCH_LIMIT
          : row.restoreAttemptId !== null &&
            row.restoreFailureCount + 1 >= RESTORE_FAILURE_LIMIT,
      close_open: open.includes("close accepted"),
      terminate_open: open.includes("terminate accepted"),
    };
  };

  const receiptsOf = async (tx: Database, sessionId: string) =>
    new Map(
      (
        await tx
          .select({
            id: receipts.id,
            operation: receipts.operation,
            status: receipts.status,
          })
          .from(receipts)
          .where(sql`${receipts.targetRef}->>'session_id' = ${sessionId}`)
      ).map(({ id, operation, status }) => [id, `${operation} ${status}`]),
    );

  /** Runs one step; what a refusal by throwing wrote is rolled back. */
  const fire = async (
    tx: Database,
    step: LifecycleStep,
    session: LifecycleSession,
  ): Promise<{ observed: Observed | null; session: LifecycleSession }> => {
    const { sessionId } = session;
    const isOpen = (status: string) => ["queued", "running"].includes(status);
    const before = await receiptsOf(tx, sessionId);
    const { admissionState: from } = await rowOf(tx, sessionId);
    const turnsBefore = await turnsOf(tx, sessionId);
    told = [];
    let moved: Moved;
    try {
      moved = await tx.transaction((inner) => does[step](inner, session));
    } catch (error) {
      if (!hasCode(error, "STALE_EPOCH")) throw error;
      moved = { refused: "stale_worker" };
      told = [];
    }
    if (moved === null) return { observed: null, session };
    const after = await receiptsOf(tx, sessionId);
    const turnsAfter = await turnsOf(tx, sessionId);
    const to = (await rowOf(tx, sessionId)).admissionState as AdmissionState;
    return {
      observed: {
        to,
        refused: moved.refused ?? null,
        receipts: [
          ...new Set(
            [...after]
              .filter(([id, shown]) => before.get(id) !== shown)
              // An open receipt of an input or an interrupt settles with its
              // turn, wherever that ends.
              .filter(
                ([id, shown]) =>
                  !before.has(id) || !/^(create|append|interrupt)/.test(shown),
              )
              .map(([, shown]) => shown),
          ),
        ].sort(),
        told: [...new Set(told)].filter((kind) => kind !== TURN_ENDED).sort(),
        turnEnded: turnsAfter.some(
          ({ sequence, status }) =>
            !isOpen(status) &&
            turnsBefore.some(
              (turn) => turn.sequence === sequence && turn.status !== status,
            ),
        ),
        wokeForTurn: told.includes(TURN_ENDED),
        openInterrupt:
          [...after.values()].includes("interrupt accepted") &&
          !turnsAfter.some(({ status }) => status === "running"),
        standing: await standingOf(tx, sessionId),
      },
      session: {
        ...(moved.session ?? session),
        // By how it stopped, not by what the product reads off the row.
        resumeFailed:
          to === "recovery_required" &&
          (from === "resuming" || session.resumeFailed === true),
      },
    };
  };

  /** A session just made, then each step in turn; a step that is refused fails. */
  const reach = async (
    tx: Database,
    steps: readonly LifecycleStep[],
  ): Promise<LifecycleSession> => {
    let session: LifecycleSession = {
      sessionId: await queuedSession(tx, {
        principal,
        agentReleaseId,
      }),
    };
    for (const step of steps) {
      const fired = await fire(tx, step, session);
      if (fired.observed === null || fired.observed.refused !== null) {
        throw new Error(
          `${steps.join(", ")}: ${step} ${fired.observed?.refused ?? "cannot happen"}`,
        );
      }
      session = fired.session;
    }
    return session;
  };

  /** Runs `work` and takes back what it wrote. */
  const undone = async <T>(
    on: Database,
    work: (tx: Database) => Promise<T>,
  ): Promise<T> => {
    const undo = new Error("undo");
    let result: { value: T } | undefined;
    try {
      await on.transaction(async (tx) => {
        result = { value: await work(tx) };
        throw undo;
      });
    } catch (error) {
      if (error !== undo) throw error;
    }
    if (!result) throw new Error("the work did not run");
    return result.value;
  };

  return {
    db: db as unknown as Database,
    principal,
    agentReleaseId,
    agentId: release.agentId,
    reach,
    fire,
    factsOf,
    rowOf,
    undone,
  };
}
