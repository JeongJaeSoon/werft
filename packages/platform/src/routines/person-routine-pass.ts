import {
  type ConversationId,
  type PersonRoutineRunReason,
  type SessionId,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { type Caller, SessionServiceError } from "../access-control/index.ts";
import {
  type DmRequester,
  RETRYABLE_SESSION_CODES,
} from "../conversations/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type {
  OpenPersonRoutineRun,
  PersonRoutineStore,
  RoutinePerson,
} from "./ports/person-routine-store.ts";
import { personRoutineRunInput, routineRunDecision } from "./routine-pass.ts";
import { agentRunBlock, type routineRunPlaces } from "./routine-run-place.ts";

// The pass that opens the runs of the routines people set with the assistant.
// Each run is a session of its own in a new thread of its person's DM.

/** A reason no run of the agent opens now, read before one is held. */
export type PersonRoutineBlock = Extract<
  PersonRoutineRunReason,
  "agent_stopped" | "budget_zero" | "budget_refused" | "provider_refused"
>;

/** Where Slack put a run's first line. */
export type PersonRunPost = {
  installationId: string;
  teamId: string;
  channelId: string;
  ts: string;
};

export type PersonRoutinePassDeps = {
  store: Pick<
    PersonRoutineStore,
    | "due"
    | "claim"
    | "pauseUnable"
    | "openRuns"
    | "skipsBefore"
    | "attachSession"
    | "finishRun"
    | "budgetRefused"
  >;
  /** Why no run opens now, or the release one opens with. */
  placeOf(
    agent: Pick<RoutinePerson, "workspaceId" | "agentId">,
  ): Promise<
    { block: PersonRoutineBlock } | { block: null; releaseId: string }
  >;
  /** The person's one conversation with the assistant. */
  conversationOf(person: RoutinePerson): Promise<ConversationId>;
  /** The person as they are now, or why they may not use the assistant. */
  requester: DmRequester;
  /**
   * The run's first line in the person's Slack DM, posted once. `none` for a
   * person with no DM there, and for a line Slack did not confirm: the run
   * then works on the web alone.
   */
  post(
    open: OpenPersonRoutineRun,
    at: { conversationId: ConversationId; releaseId: string },
  ): Promise<"pending" | "none" | PersonRunPost>;
  /** Makes the run's session a new thread of the DM, once. */
  thread(at: {
    conversationId: ConversationId;
    sessionId: SessionId;
    userId: string;
    /** When the run opened, epoch ms: all its work says is told after it. */
    since: number;
    post: PersonRunPost | null;
  }): Promise<void>;
  sessions: Pick<SessionService, "createSession">;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
};

export type PersonRoutinePassResult = {
  opened: number;
  skipped: number;
  started: number;
  ended: number;
  failed: number;
};

/**
 * Reads why no person's run opens now, as `routineRunPlaces` does of what it
 * asks of any agent: whether it works, its budget and its model connection.
 */
export function personRoutinePlaces(
  deps: Pick<
    Parameters<typeof routineRunPlaces>[0],
    "agents" | "budgets" | "providerRefused"
  >,
): PersonRoutinePassDeps["placeOf"] {
  return async ({ workspaceId, agentId }) => {
    const detail = await deps.agents.get(workspaceId, agentId);
    const release = detail?.active_settings ?? null;
    return detail?.agent.status === "active" && release !== null
      ? ((await agentRunBlock(deps, workspaceId, agentId, release)) ?? {
          block: null,
          releaseId: release.id,
        })
      : { block: "agent_stopped" };
  };
}

const UNFINISHED: ReadonlySet<TurnStatus> = new Set(UNFINISHED_TURN_STATUSES);

/**
 * Whether a run is over, by its own turns. One cut off is: each run is a
 * session of its own, which its person may still carry on, so the next waits
 * for nothing.
 */
export function personRunEnd(
  turns: readonly TurnStatus[],
): "open" | "ended" | "failed" {
  const last = turns.at(-1);
  if (last === undefined || turns.some((status) => UNFINISHED.has(status))) {
    return "open";
  }
  return last === "completed" ? "ended" : "failed";
}

/**
 * One pass over people's routines: holds each whose time has come, records a
 * run or why there is none, opens each run's session, and reads when it is
 * over. The run's row keys its Slack line and its session, so a pass that
 * stopped anywhere is gone on with by the next. Its person is read again
 * before a run is held and before its session opens; one who may not use the
 * assistant any more has the routine stopped, and only they start it again.
 */
export async function runPersonRoutinePass(
  deps: PersonRoutinePassDeps,
  options: { limit: number; deadline: number; now?: () => number },
): Promise<PersonRoutinePassResult> {
  const { store, logger } = deps;
  const now = options.now ?? Date.now;
  const result: PersonRoutinePassResult = {
    opened: 0,
    skipped: 0,
    started: 0,
    ended: 0,
    failed: 0,
  };

  /** Null for a person who may not use the assistant now; its routine stops. */
  const personNow = async (
    routine: RoutinePerson & { id: string },
    conversationId: ConversationId,
  ): Promise<Caller | null> => {
    const person = await deps.requester({
      workspaceId: routine.workspaceId,
      agentId: routine.agentId,
      conversationId,
      requesterUserId: routine.userId,
    });
    if (person === "requester_unconfirmed") {
      throw new Error("whether the person may use the assistant is not known");
    }
    if (typeof person !== "string") return person;
    await store.pauseUnable(routine.id);
    logger.info("Person's routine stopped: they cannot use the assistant", {
      routine_id: routine.id,
    });
    return null;
  };

  const finish = async (
    { run }: OpenPersonRoutineRun,
    end: Parameters<PersonRoutineStore["finishRun"]>[1],
    why?: string,
  ) => {
    await store.finishRun(run.id, end);
    result[end.state] += 1;
    if (end.state === "ended") return;
    logger.info("Person's routine run did not go through", {
      routine_id: run.routineId,
      run_id: run.id,
      reason: why ?? end.reason,
      run_reason: end.reason,
    });
  };

  const start = async (open: OpenPersonRoutineRun) => {
    const { routine, askedOn, run } = open;
    const failed = (why: string, reason: PersonRoutineRunReason = "failed") =>
      finish(open, { state: "failed", reason }, why);
    if (routine.state !== "on" || askedOn === null) {
      return failed(`routine_${routine.state}`);
    }
    const place = await deps.placeOf(routine);
    if (place.block !== null) return failed(place.block, place.block);
    const conversationId = await deps.conversationOf(routine);
    const person = await personNow(routine, conversationId);
    if (person === null) return failed("person_unable");
    const { releaseId } = place;
    const post = await deps.post(open, { conversationId, releaseId });
    if (post === "pending") return;
    let sessionId: SessionId;
    try {
      const opened = await deps.sessions.createSession(person, {
        idempotencyKey: `person-routine:${run.id}`,
        body: {
          agent_release_id: releaseId,
          message: personRoutineRunInput(
            routine.instructions,
            await store.skipsBefore(run),
          ),
          title: routine.name,
        },
        titleOfRoutine: true,
        shareScope: "private",
        parentConversationId: conversationId,
        wokenBy: {
          method: "person_routine",
          routine_id: routine.id,
          asked_on: askedOn,
        },
      });
      sessionId = opened.session_id as SessionId;
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      if (RETRYABLE_SESSION_CODES.has(error.code)) return;
      return failed(
        error.code,
        error.code === "BUDGET_EXCEEDED"
          ? "budget_refused"
          : error.code === "AGENT_NOT_RUNNABLE"
            ? "agent_stopped"
            : "failed",
      );
    }
    await deps.thread({
      conversationId,
      sessionId,
      userId: routine.userId,
      since: run.scheduledAt,
      post: post === "none" ? null : post,
    });
    await store.attachSession(run.id, sessionId);
    result.started += 1;
  };

  for (const routine of await store.due(options.limit)) {
    if (now() >= options.deadline) return result;
    try {
      const person = await personNow(
        routine,
        await deps.conversationOf(routine),
      );
      if (person === null) continue;
      const { block } = await deps.placeOf(routine);
      const claim = await store.claim(routine.id, (claimed) =>
        routineRunDecision(claimed, block),
      );
      if (claim?.run == null) continue;
      if (claim.run.state === "open") {
        result.opened += 1;
        continue;
      }
      result.skipped += 1;
      logger.info("Person's routine run skipped", {
        routine_id: routine.id,
        run_id: claim.run.id,
        reason: claim.run.reason,
      });
    } catch (error) {
      logger.warn("Person's routine not taken", {
        routine_id: routine.id,
        error,
      });
    }
  }

  let page = await store.openRuns(options.limit);
  while (page.length > 0) {
    for (const open of page) {
      if (now() >= options.deadline) return result;
      const { run } = open;
      try {
        if (run.sessionId === null) {
          await start(open);
          continue;
        }
        const end = personRunEnd(open.turns);
        if (end === "open") continue;
        await finish(
          open,
          end === "ended"
            ? { state: "ended" }
            : {
                state: "failed",
                reason: (await store.budgetRefused(run.sessionId))
                  ? "budget_refused"
                  : "failed",
              },
        );
      } catch (error) {
        logger.warn("Person's routine run not advanced", {
          routine_id: run.routineId,
          run_id: run.id,
          error,
        });
      }
    }
    if (page.length < options.limit) break;
    page = await store.openRuns(options.limit, page.at(-1)?.run);
  }
  return result;
}
