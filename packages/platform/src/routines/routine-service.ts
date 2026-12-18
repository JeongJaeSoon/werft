import type {
  CreateRoutineRequest,
  DeleteRoutineResponse,
  GetRoutineQuery,
  ListRoutinesResponse,
  PreviewRoutineRequest,
  Routine,
  RoutineCounts,
  RoutineDetail,
  RoutineReceiptResponse,
  RoutineSchedule,
  RoutineScheduleInput,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import { normalizeSessionTitle } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import { payloadHash } from "../payload-hash.ts";
import type { SurfaceBindingLookup } from "../surface/ports/surface-binding-store.ts";
import type { RoutineRecord, RoutineStore } from "./ports/routine-store.ts";
import {
  nextRunAt,
  parseRoutineLocalDate,
  parseRoutineLocalTime,
  parseRoutineTimeZone,
  routineCounts,
  routineScheduleProblem,
} from "./routine-schedule.ts";
import { runTokensUsed } from "./routine-stop.ts";

const badRequest = (reason: string, message: string) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reason,
  });

/** The person behind a signed-in caller; null for a key or anyone else. */
const personOf = (caller: Caller): string | null =>
  caller.subject.principal?.kind === "user"
    ? (caller.actor?.userId ?? null)
    : null;

function scheduleOf(
  input: RoutineScheduleInput,
  rawTimeZone: string,
): { schedule: RoutineSchedule; timeZone: RoutineTimeZone } {
  const timeZone = parseRoutineTimeZone(rawTimeZone);
  if (timeZone === null) {
    throw badRequest("bad_time_zone", "The time zone is not one known here");
  }
  const time = parseRoutineLocalTime(input.time);
  const date = "date" in input ? parseRoutineLocalDate(input.date) : undefined;
  if (time === null || date === null) {
    throw badRequest("bad_date", "The date is not a day of the calendar");
  }
  const schedule = {
    ...input,
    time,
    ...(date === undefined ? {} : { date }),
  } as RoutineSchedule;
  const problem = routineScheduleProblem(schedule);
  if (problem !== null) {
    throw badRequest(problem, "The schedule can never run as written");
  }
  return { schedule, timeZone };
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Whether the thread a routine is made in starts with a message of its
 * channel, as Slack answers the agent's app now. Slack takes a reply to a
 * thread it does not have without a refusal, so a run there would end quietly.
 */
export type RoutineThreadFinder = {
  find(input: {
    workspaceId: string;
    agentId: string;
    channelId: string;
    threadTs: string;
  }): Promise<
    // `retryAfterSeconds`: Slack rate limited the ask and said how long to wait.
    "found" | "not_found" | "unavailable" | { retryAfterSeconds: number }
  >;
};

/** `readable`: the caller may read the agent; a start-only caller gets no instructions. */
function routineView(routine: RoutineRecord, readable: boolean): Routine {
  if (routine.state === "deleted") throw NOT_FOUND();
  return {
    id: routine.id,
    agent_id: routine.agentId,
    name: routine.name,
    instructions: readable ? routine.instructions : null,
    schedule: routine.schedule as Routine["schedule"],
    time_zone: routine.timeZone,
    channel_id: routine.channelId,
    thread_ts: routine.threadTs,
    run_token_max: routine.runTokenMax,
    state: routine.state,
    paused_reason: routine.pausedReason,
    // A paused routine keeps its next time for resuming, but will not run then.
    next_run_at:
      routine.state === "paused" || routine.nextRunAt === null
        ? null
        : iso(routine.nextRunAt),
    consecutive_misses: routine.consecutiveMisses,
    created_by_user_id: routine.createdByUserId,
    created_at: iso(routine.createdAt),
  };
}

/**
 * Routines from the console. Making one is judged as a start in its channel;
 * stopping one is also for those with `routine.manage` on its agent and the
 * person who made it, who need no channel; turning one on again and deleting
 * it are for those with `routine.manage` and the person who made it. Reading,
 * instructions included, is for whoever sees the agent.
 */
export function createRoutineService(deps: {
  authorization: AuthorizationPolicy;
  store: RoutineStore;
  bindings: Pick<SurfaceBindingLookup, "findBinding" | "findLiveSlackChannel">;
  threads: RoutineThreadFinder;
  now?: () => number;
}) {
  const { authorization, store, bindings } = deps;
  const now = deps.now ?? Date.now;

  const manages = (caller: Caller, agentId: string) =>
    wouldAllow(authorization, caller, "routine.manage", {
      kind: "agent",
      id: agentId,
    });

  const viewFor = async (caller: Caller, agentId: string) => {
    const readable = await wouldAllow(authorization, caller, "agent.read", {
      kind: "agent",
      id: agentId,
    });
    return (routine: RoutineRecord) => routineView(routine, readable);
  };

  const countsOf = (
    routines: readonly RoutineRecord[],
    adding?: { schedule: RoutineSchedule; timeZone: RoutineTimeZone },
  ): RoutineCounts => {
    const counted = routineCounts(
      adding === undefined
        ? routines
        : [...routines, { state: "on", ...adding }],
      now(),
    );
    return { on_count: counted.on, runs_within_day: counted.runsWithinDay };
  };

  /** The agent's live channel binding the request names, judged as a start there. */
  const channelOf = async (
    caller: Caller,
    agentId: string,
    bindingId: string,
  ) => {
    await requirePermitted(authorization, caller, "session.submit", {
      kind: "surface_binding",
      id: bindingId,
    });
    const binding = await bindings.findBinding(caller.ownerId, bindingId);
    if (
      binding === null ||
      binding.revokedAt !== null ||
      binding.agentId.toLowerCase() !== agentId
    ) {
      throw NOT_FOUND();
    }
    if (binding.installationId === null || binding.channelId === null) {
      throw badRequest(
        "binding_not_channel",
        "A routine posts in a Slack channel, not in direct messages",
      );
    }
    return {
      installationId: binding.installationId,
      channelId: binding.channelId,
    };
  };

  const liveRoutine = async (caller: Caller, routineId: string) => {
    const routine = await store.find(caller.ownerId, routineId);
    if (routine === null || routine.state === "deleted") throw NOT_FOUND();
    return routine;
  };

  /**
   * Runs a judgement; a refusal of someone who may not see the agent reads as
   * "not found", as the agent's own page answers them.
   */
  const unlessUnseen = async (
    caller: Caller,
    agentId: string,
    judge: () => Promise<void>,
  ) => {
    try {
      await judge();
    } catch (error) {
      if (
        error instanceof SessionServiceError &&
        error.code === "FORBIDDEN" &&
        !(await wouldAllow(authorization, caller, "agent.read", {
          kind: "agent",
          id: agentId,
        }))
      ) {
        throw NOT_FOUND();
      }
      throw error;
    }
  };

  const madeBy = (caller: Caller, routine: RoutineRecord) => {
    const person = personOf(caller);
    return person !== null && person === routine.createdByUserId;
  };

  /** routine.manage on its agent, or the person who made it. */
  const requireOwnerOrManager = (caller: Caller, routine: RoutineRecord) =>
    unlessUnseen(caller, routine.agentId, async () => {
      if (madeBy(caller, routine)) return;
      await requirePermitted(authorization, caller, "routine.manage", {
        kind: "agent",
        id: routine.agentId,
      });
    });

  const audit = (caller: Caller) => ({
    principal: caller,
    receiptId: crypto.randomUUID(),
  });

  return {
    async list(
      caller: Caller,
      rawAgentId: string,
    ): Promise<ListRoutinesResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: agentId,
      });
      const routines = await store.list(caller.ownerId, agentId);
      const view = await viewFor(caller, agentId);
      return { items: routines.map(view), ...countsOf(routines) };
    },

    /** The counts making this routine would show; saves nothing. */
    async preview(
      caller: Caller,
      rawAgentId: string,
      body: PreviewRoutineRequest,
    ): Promise<RoutineCounts> {
      const agentId = rawAgentId.toLowerCase();
      await channelOf(caller, agentId, body.binding_id);
      const adding = scheduleOf(body.schedule, body.time_zone);
      return countsOf(await store.list(caller.ownerId, agentId), adding);
    },

    /** Turns a routine on; however many the agent has, it is not refused. */
    async create(
      caller: Caller,
      rawAgentId: string,
      input: { idempotencyKey: string; body: CreateRoutineRequest },
    ): Promise<{ created: boolean; response: RoutineReceiptResponse }> {
      const agentId = rawAgentId.toLowerCase();
      const { body } = input;
      const place = await channelOf(caller, agentId, body.binding_id);
      if (body.thread_ts !== null) {
        const thread = await deps.threads.find({
          workspaceId: caller.ownerId,
          agentId,
          channelId: place.channelId,
          threadTs: body.thread_ts,
        });
        if (thread === "not_found") {
          throw badRequest(
            "thread_not_found",
            "The thread is not a message of the routine's channel",
          );
        }
        if (thread !== "found") {
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "Slack could not be asked for the thread, retry later",
            {
              afterSeconds:
                thread === "unavailable" ? 1 : thread.retryAfterSeconds,
            },
          );
        }
      }
      const { schedule, timeZone } = scheduleOf(body.schedule, body.time_zone);
      const first = nextRunAt(schedule, timeZone, now());
      if (first === null) {
        throw badRequest("no_run_left", "The schedule's one run is past");
      }
      const made = await store.createAudited(
        {
          id: crypto.randomUUID(),
          workspaceId: caller.ownerId,
          agentId,
          createdByUserId: caller.actor?.userId ?? null,
          name: normalizeSessionTitle(body.name),
          instructions: body.instructions,
          schedule,
          timeZone,
          installationId: place.installationId,
          channelId: place.channelId,
          threadTs: body.thread_ts,
          runTokenMax: body.run_token_max,
          nextRunAt: first,
        },
        {
          ...audit(caller),
          idempotencyKey: input.idempotencyKey,
          payloadHash: payloadHash(body),
        },
      );
      if (made.outcome === "conflict") {
        throw new SessionServiceError(
          "IDEMPOTENCY_CONFLICT",
          "This Idempotency-Key was used with a different body",
        );
      }
      const view = await viewFor(caller, agentId);
      return {
        created: made.outcome === "created",
        response: { routine: view(made.routine), receipt_id: made.receiptId },
      };
    },

    async get(
      caller: Caller,
      routineId: string,
      query: GetRoutineQuery,
    ): Promise<RoutineDetail> {
      const routine = await liveRoutine(caller, routineId);
      await requirePermitted(authorization, caller, "agent.read", {
        kind: "agent",
        id: routine.agentId,
      });
      const page = await store.runPage(routine.id, {
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        size: query.limit,
      });
      const view = await viewFor(caller, routine.agentId);
      return {
        routine: view(routine),
        runs: page.runs.map((run) => ({
          id: run.id,
          scheduled_at: iso(run.scheduledAt),
          state: run.state,
          reason: run.reason,
          missed_count: run.missedCount,
          session_id: run.sessionId,
          tokens_used: runTokensUsed({
            state: run.state,
            startTokens: run.sessionTokensAtStart,
            endTokens: run.sessionTokensAtEnd,
            nowTokens: run.sessionTokensNow,
          }),
          paused_for_tokens: run.pausedForTokens,
          ended_at: run.endedAt === null ? null : iso(run.endedAt),
          github_write_blocked_at:
            run.githubWriteBlockedAt === null
              ? null
              : iso(run.githubWriteBlockedAt),
        })),
        next_cursor: page.nextCursor,
      };
    },

    /**
     * Anyone who may start work in its channel, who manages it, or who made
     * it: a maker who lost the channel can still stop their own routine.
     */
    async pause(
      caller: Caller,
      routineId: string,
    ): Promise<RoutineReceiptResponse> {
      const routine = await liveRoutine(caller, routineId);
      if (!madeBy(caller, routine)) {
        const binding = (await manages(caller, routine.agentId))
          ? null
          : await bindings.findLiveSlackChannel(
              routine.installationId,
              routine.channelId,
            );
        await unlessUnseen(caller, routine.agentId, () =>
          requirePermitted(
            authorization,
            caller,
            binding === null ? "routine.manage" : "session.submit",
            binding === null
              ? { kind: "agent", id: routine.agentId }
              : { kind: "surface_binding", id: binding.id },
          ),
        );
      }
      return moved(caller, routine, { to: "paused" });
    },

    async resume(
      caller: Caller,
      routineId: string,
    ): Promise<RoutineReceiptResponse> {
      const routine = await liveRoutine(caller, routineId);
      await requireOwnerOrManager(caller, routine);
      const next = nextRunAt(routine.schedule, routine.timeZone, now());
      if (next === null) {
        throw badRequest("no_run_left", "The schedule's one run is past");
      }
      return moved(caller, routine, { to: "on", nextRunAt: next });
    },

    async remove(
      caller: Caller,
      routineId: string,
    ): Promise<DeleteRoutineResponse> {
      const routine = await liveRoutine(caller, routineId);
      await requireOwnerOrManager(caller, routine);
      const result = await store.moveAudited(
        caller.ownerId,
        routine.id,
        { to: "deleted" },
        audit(caller),
      );
      if (result?.receiptId == null) throw NOT_FOUND();
      return { receipt_id: result.receiptId };
    },
  };

  async function moved(
    caller: Caller,
    routine: RoutineRecord,
    move: { to: "paused" } | { to: "on"; nextRunAt: number | null },
  ): Promise<RoutineReceiptResponse> {
    const result = await store.moveAudited(
      caller.ownerId,
      routine.id,
      move,
      audit(caller),
    );
    if (result === null || result.routine.state === "deleted") {
      throw NOT_FOUND();
    }
    const view = await viewFor(caller, routine.agentId);
    return { routine: view(result.routine), receipt_id: result.receiptId };
  }
}

export type RoutineService = ReturnType<typeof createRoutineService>;
