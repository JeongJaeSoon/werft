import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SURFACE_CEILING,
  formatSurfaceRef,
  type LookAroundSource,
  MESSAGE_MAX_BYTES,
  type RoutineRunReason,
  type RoutineSkipReason,
  SLACK_CHANNEL_THREAD_TS,
  type TurnStatus,
} from "@werft-ai/contracts";
import { type Caller, SessionServiceError } from "../access-control/index.ts";
import {
  dataBlock,
  type ReadBefore,
  SESSION_READ_TOO_MUCH,
  type StoredSourceSet,
  type ThreadOpening,
} from "../conversations/index.ts";
import type { AuthorStanding } from "../conversations/text-authors.ts";
import { InstallationConfigUnavailableError } from "../limits/index.ts";
import type { UpdateUnderWay } from "../package-security/index.ts";
import type { SessionService } from "../sessions/index.ts";
import type {
  SessionLinkRecord,
  SessionLinkReservation,
} from "../surface/ports/session-link-store.ts";
import {
  type LookAroundSourceMark,
  lookAroundRoutineMark,
} from "./look-around-rules.ts";
import type { LookAroundChannel } from "./ports/look-around-channel-store.ts";
import type {
  LookAroundRunMark,
  OpenRoutineRun,
  RoutineRecord,
  RoutineRunRecord,
} from "./ports/routine-store.ts";
import {
  LOOK_AROUND_RUN_FIRST_LINE,
  lookAroundRunInput,
  QUIET_ROUTINE_RUN_FIRST_LINE,
  ROUTINE_RUN_FIRST_LINE,
  ROUTINE_RUN_GRACE_MS,
  type RoutinePassDeps,
  type RoutineRunBlock,
  type RoutineRunNotice,
  type RoutineRunPlace,
  routineRunCaller,
  routineRunDecision,
  routineRunEnd,
  routineRunInput,
  routineRunOutcome,
  runRoutinePass,
  threadWorkStopped,
} from "./routine-pass.ts";
import {
  type RoutineRunQueueing,
  type RoutineRunTry,
  routineRunChoice,
  routineRunNext,
} from "./routine-run-queue.ts";
import {
  parseRoutineLocalDate,
  parseRoutineLocalTime,
  parseRoutineTimeZone,
} from "./routine-schedule.ts";
import type { RoutineThreadFinder } from "./routine-service.ts";
import { nextFailStreak, type RoutineRunResult } from "./routine-stop.ts";

// Daily 09:00 in Seoul is 00:00Z.
const DUE = Date.parse("2026-12-14T00:00:00Z");
const DAY = 24 * 3_600_000;

function routineOf(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  const time = parseRoutineLocalTime("09:00");
  const timeZone = parseRoutineTimeZone("Asia/Seoul");
  if (time === null || timeZone === null) throw new Error("fixture");
  return {
    id: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    createdByUserId: crypto.randomUUID(),
    name: "Monday pull requests",
    instructions: "List the pull requests that wait for review.",
    foundBySearch: null,
    schedule: { kind: "daily", time },
    timeZone,
    installationId: crypto.randomUUID(),
    channelId: "C0OPS",
    threadTs: null,
    runTokenMax: null,
    kind: "task",
    sources: null,
    updatesRepositoryId: null,
    includesDependabotAlerts: false,
    closedToGuests: false,
    state: "on",
    pausedReason: null,
    nextRunAt: DUE,
    consecutiveMisses: 0,
    makerChecked: true,
    revision: 0,
    createdAt: DUE - DAY,
    deletedAt: null,
    ...overrides,
  };
}

const BLOCKS: RoutineRunBlock[] = [
  "agent_stopped",
  "no_agent_admin",
  "place_unreachable",
  "thread_work_stopped",
  "budget_refused",
];

describe("threadWorkStopped", () => {
  const cases: [
    string,
    boolean,
    TurnStatus | null,
    boolean,
    "stopped" | "not stopped",
  ][] = [
    ["a session with no turn yet", false, null, false, "not stopped"],
    ["a last turn that completed", false, "completed", false, "not stopped"],
    ["a last turn that failed", false, "failed", false, "not stopped"],
    [
      "a last turn that was cancelled",
      false,
      "cancelled",
      false,
      "not stopped",
    ],
    ["a last turn that is queued", false, "queued", false, "not stopped"],
    ["a last turn that is running", false, "running", false, "not stopped"],
    [
      "a last turn that waits on a person",
      false,
      "needs_input",
      true,
      "stopped",
    ],
    [
      "a turn that waits on a person, with one queued behind it",
      false,
      "queued",
      true,
      "stopped",
    ],
    ["a last turn that was cut off", false, "interrupted", false, "stopped"],
    [
      "a last turn whose end is not known",
      false,
      "outcome_unknown",
      false,
      "stopped",
    ],
    [
      "a session stopped or paused, though its last turn completed",
      true,
      "completed",
      false,
      "stopped",
    ],
    ["a session stopped or paused with no turn", true, null, false, "stopped"],
  ];
  test.each(cases)(
    "%s (session stopped %s, last turn %s, a turn awaits input %s): %s",
    (_what, stopped, lastTurn, awaitsInput, expected) => {
      expect(
        threadWorkStopped({ stopped, session: { lastTurn, awaitsInput } }),
      ).toBe(expected === "stopped");
    },
  );
});

describe("routineRunDecision", () => {
  const routine = routineOf();
  const decide = (
    lateMs: number,
    block: RoutineRunBlock | null,
    previousRunOpen = false,
  ) =>
    routineRunDecision(
      { routine, nowMs: DUE + lateMs, previousRunOpen },
      block,
    );

  test("a time that came, with nothing in the way, starts its run", () => {
    expect(decide(0, null)).toEqual({
      start: DUE,
      skipped: null,
      nextRunAt: DUE + DAY,
    });
  });

  test("a run starts up to ten minutes late; a millisecond later the server was down", () => {
    expect(ROUTINE_RUN_GRACE_MS).toBe(600_000);
    expect(decide(ROUTINE_RUN_GRACE_MS, null).start).toBe(DUE);
    expect(decide(ROUTINE_RUN_GRACE_MS + 1, null)).toEqual({
      start: null,
      skipped: { at: DUE, reason: "server_down", count: 1 },
      nextRunAt: DUE + DAY,
    });
  });

  // 08:59 in Seoul is 23:59Z, and 23:59 in Seoul is 14:59Z: nine minutes on,
  // the date is another one, in UTC or in the routine's own zone.
  test.each([
    ["08:59", "2026-12-15T23:59:00Z"],
    ["23:59", "2026-12-15T14:59:00Z"],
  ])(
    "a %s run starts nine minutes late though the date changed in between, and two days late does not",
    (at, dueAt) => {
      const time = parseRoutineLocalTime(at);
      if (time === null) throw new Error("fixture");
      const due = Date.parse(dueAt);
      const late = (lateMs: number) =>
        routineRunDecision(
          {
            routine: routineOf({
              schedule: { kind: "daily", time },
              nextRunAt: due,
            }),
            nowMs: due + lateMs,
            previousRunOpen: false,
          },
          null,
        );
      expect(late(9 * 60_000)).toEqual({
        start: due,
        skipped: null,
        nextRunAt: due + DAY,
      });
      expect(late(2 * DAY + 9 * 60_000)).toEqual({
        start: null,
        skipped: { at: due, reason: "server_down", count: 3 },
        nextRunAt: due + 3 * DAY,
      });
    },
  );

  test.each(BLOCKS)(
    "%s: no run starts, and the time is skipped for it once",
    (block) => {
      expect(decide(0, block)).toEqual({
        start: null,
        skipped: { at: DUE, reason: block, count: 1 },
        nextRunAt: DUE + DAY,
      });
    },
  );

  test("a down server and an open run before it are told before what is in the way", () => {
    expect(decide(2 * DAY, "agent_stopped").skipped).toEqual({
      at: DUE,
      reason: "server_down",
      count: 3,
    });
    expect(decide(0, "budget_refused", true)).toEqual({
      start: null,
      skipped: { at: DUE, reason: "previous_run_open", count: 1 },
      nextRunAt: DUE + DAY,
    });
  });

  test("a held routine with no next run time is a bug, not a skip", () => {
    expect(() =>
      routineRunDecision(
        {
          routine: routineOf({ nextRunAt: null }),
          nowMs: DUE,
          previousRunOpen: false,
        },
        null,
      ),
    ).toThrow("no next run time");
  });
});

describe("routineRunEnd", () => {
  const cases: [TurnStatus[], "open" | "ended" | "failed"][] = [
    [[], "open"],
    [["queued"], "open"],
    [["running"], "open"],
    [["needs_input"], "open"],
    [["completed"], "ended"],
    [["failed"], "failed"],
    [["cancelled"], "failed"],
    [["interrupted"], "open"],
    [["outcome_unknown"], "open"],
    // A turn that carried a cut one on decides, not the cut one.
    [["interrupted", "completed"], "ended"],
    [["needs_input", "completed"], "open"],
    [["completed", "queued"], "open"],
    [["completed", "failed"], "failed"],
    [["failed", "completed"], "ended"],
  ];
  test.each(cases)("turns %j: the run is %s", (turns, end) => {
    expect(routineRunEnd(turns)).toBe(end);
  });
});

describe("routineRunOutcome", () => {
  test.each([
    ["ended", "completed", "ended"],
    ["failed", "cancelled", "stopped"],
    ["failed", "failed", "failed"],
    ["failed", undefined, "failed"],
    ["skipped", undefined, "skipped"],
  ] as const)(
    "a run %s after a turn %s reads as %s",
    (state, turn, outcome) => {
      expect(routineRunOutcome(state, turn)).toBe(outcome);
    },
  );
});

describe("routineRunNext", () => {
  const tried = (over: Partial<RoutineRunTry>): RoutineRunTry => ({
    turnId: "t1",
    attempt: 1,
    state: "running",
    queued: true,
    endReason: null,
    choice: null,
    decidedAt: null,
    effect: null,
    ...over,
  });
  const spawn = { kind: "spawn" } as const;
  const cases: [string, RoutineRunTry | null, boolean, unknown][] = [
    ["no try yet, in time", null, true, { do: "queue", attempt: 1 }],
    ["no try yet, past its time", null, false, { do: "server_down" }],
    ["waiting in the line", tried({}), false, { do: "run", turnId: "t1" }],
    [
      "ended untaken, in time",
      tried({ queued: false, endReason: "not_taken", attempt: 3 }),
      true,
      { do: "queue", attempt: 4 },
    ],
    [
      "too late for the line, in time",
      tried({ queued: false, endReason: "stale" }),
      true,
      { do: "queue", attempt: 2 },
    ],
    [
      "row ended with no word of why, in time",
      tried({ queued: false }),
      true,
      { do: "queue", attempt: 2 },
    ],
    [
      "ended untaken, past its time",
      tried({ queued: false, endReason: "not_taken" }),
      false,
      { do: "server_down" },
    ],
    [
      "closed untaken by a pass before",
      tried({ state: "no_decision", queued: false, endReason: "not_taken" }),
      true,
      { do: "queue", attempt: 2 },
    ],
    [
      "an emergency stop",
      tried({
        state: "no_decision",
        queued: false,
        endReason: "emergency_stopped",
      }),
      true,
      { do: "failed", reason: "emergency_stopped" },
    ],
    [
      "decided, its row ended, past its time",
      tried({ state: "decided", queued: false, choice: spawn }),
      false,
      {
        do: "effect",
        try: tried({ state: "decided", queued: false, choice: spawn }),
      },
    ],
    [
      "decided and done",
      tried({ state: "decided", choice: spawn, effect: "opened" }),
      true,
      {
        do: "effect",
        try: tried({ state: "decided", choice: spawn, effect: "opened" }),
      },
    ],
    [
      "decided and refused",
      tried({ state: "decided", choice: spawn, effect: "refused" }),
      true,
      { do: "failed", reason: "task_refused" },
    ],
  ];
  test.each(cases)("%s", (_, last, inTime, next) => {
    expect(routineRunNext(last, inTime)).toEqual(next as never);
  });
});

describe("routineRunChoice", () => {
  const link = (openedByTs: string, sessionId: string | null) =>
    ({ openedByTs, sessionId }) as SessionLinkRecord;
  test("the run's own link opens a new task, a session there or not", () => {
    expect(routineRunChoice(link("1.1", null), null, "1.1")).toEqual({
      kind: "spawn",
    });
    expect(routineRunChoice(link("1.1", "s1"), "s1", "1.1")).toEqual({
      kind: "spawn",
    });
  });
  test("another's link hands over to its session, or waits for it", () => {
    expect(routineRunChoice(link("1.2", "s1"), null, "1.1")).toEqual({
      kind: "route",
      sessionId: "s1",
    });
    expect(routineRunChoice(link("1.2", null), "s2", "1.1")).toEqual({
      kind: "route",
      sessionId: "s2",
    });
    expect(routineRunChoice(link("1.2", null), null, "1.1")).toBe("wait");
  });
});

describe("routineRunInput", () => {
  test("with nothing skipped: the fixed first line, then the routine's words", () => {
    expect(routineRunInput("Do the thing.", [])).toBe(
      `${ROUTINE_RUN_FIRST_LINE}\n\nDo the thing.`,
    );
  });

  test("with skips: one line counting them by reason, the same whatever order they are read in", () => {
    const skips = [
      { reason: "server_down", count: 3 },
      { reason: "previous_run_open", count: 1 },
    ] as const;
    const text = routineRunInput("Do the thing.", skips);
    expect(text).toBe(
      `${ROUTINE_RUN_FIRST_LINE}\nScheduled times that did not run since the last run: 4 (the run before was still open: 1, the server was down: 3).\n\nDo the thing.`,
    );
    expect(routineRunInput("Do the thing.", [...skips].reverse())).toBe(text);
  });

  test("every reason has its words", () => {
    const reasons: RoutineSkipReason[] = [
      "previous_run_open",
      "server_down",
      "failed",
      "agent_stopped",
      "no_agent_admin",
      "place_unreachable",
      "membership_unconfirmed",
      "channel_shared",
      "sharing_unconfirmed",
      "channel_guests",
      "thread_work_stopped",
      "budget_refused",
    ];
    const text = routineRunInput(
      "x",
      reasons.map((reason) => ({ reason, count: 1 })),
    );
    expect(text).toContain(`since the last run: ${reasons.length} (`);
    expect(text.match(/: 1[,)]/g)?.length).toBe(reasons.length);
  });
});

const PLACE: RoutineRunPlace = {
  bindingId: crypto.randomUUID(),
  teamId: "T0ACME",
  channelKind: "public_channel",
  ceiling: DEFAULT_SURFACE_CEILING,
  releaseId: crypto.randomUUID(),
  slackAppId: crypto.randomUUID(),
};

describe("routineRunCaller", () => {
  test("is the routine's installation, for its agent in its channel, and names no person", () => {
    const routine = routineOf();
    const requestId = crypto.randomUUID();
    expect(routineRunCaller(routine, PLACE, requestId)).toEqual({
      ownerId: routine.workspaceId,
      actor: {
        principal: { kind: "installation", id: routine.installationId },
        userId: null,
        workspaceId: routine.workspaceId,
        apiKeyId: null,
        agentId: routine.agentId,
        routineId: routine.id,
        routineInstructions: routine.instructions,
      },
      subject: {
        principal: {
          kind: "installation",
          id: routine.installationId,
          owner_id: routine.workspaceId,
          workspace_id: routine.workspaceId,
          scopes: ["sessions:read", "sessions:write"],
        },
        surface: {
          kind: "slack",
          binding_id: PLACE.bindingId,
          channel_kind: "public_channel",
          ceiling: DEFAULT_SURFACE_CEILING,
          agent_id: routine.agentId,
          channel_id: "C0OPS",
          routine_id: routine.id,
        },
      },
      requestId,
    } as Caller);
  });
});

/** A pass's world in memory: one routine, its runs, and what was asked of Slack and the sessions. */
function stage(
  options: {
    routine?: Partial<RoutineRecord>;
    block?: RoutineRunBlock | null;
    place?: Partial<RoutineRunPlace>;
    notice?: RoutineRunNotice;
    open?: (caller: Caller, link: SessionLinkRecord) => string;
  } = {},
) {
  const routine = routineOf(options.routine);
  const latestOf = (runId: string) =>
    world.tries
      .filter((t) => t.runId === runId)
      .sort((a, b) => b.attempt - a.attempt)[0];
  const tryOf = (turnId: string) => {
    const found = world.tries.find((t) => t.turnId === turnId);
    if (found === undefined) throw new Error("no such try");
    return found;
  };
  const world = {
    routine,
    conversationId: crypto.randomUUID(),
    conversationsAsked: [] as unknown[],
    nowMs: DUE,
    block: options.block ?? null,
    /** What each ask of its place finds, where one after another differ. */
    blockNow: null as (() => RoutineRunBlock | null) | null,
    notice: options.notice ?? ({ ts: "1792800000.000100" } as RoutineRunNotice),
    runs: [] as RoutineRunRecord[],
    turns: [] as TurnStatus[],
    /** A budget refused a model call of the run's turns. */
    budgetRefused: false,
    noticed: [] as string[],
    reserved: [] as SessionLinkReservation[],
    links: [] as SessionLinkRecord[],
    opened: [] as {
      caller: Caller;
      link: SessionLinkRecord;
      opening: ThreadOpening;
    }[],
    dropped: [] as string[],
    open: options.open ?? ((): string => crypto.randomUUID()),
    /** The run's tries in its thread's line, and what each was queued with. */
    tries: [] as (RoutineRunTry & { runId: string })[],
    queued: [] as RoutineRunQueueing[],
    /** A turn before the run's in the line, or a task of one still to happen. */
    ahead: false,
    topicsAsked: [] as string[],
    /** Turns handed to a session that was there: [session, key, message]. */
    appended: [] as [string, string, string][],
    /** Who asked for each of those turns, in the same order. */
    appendedBy: [] as Caller[],
    /** What a search had found for each, in the same order. */
    appendedFound: [] as unknown[],
    sessionTokens: new Map<string, number>(),
    downLines: [] as string[],
    /** What the people of a code channel are judged now, and each link asked of. */
    codeChannel: "yes" as "yes" | "no" | "unknown" | "refused" | null,
    judged: [] as string[],
    /** Each line of a run kept from its thread's work: [where, another to come]. */
    heldLines: [] as [string, boolean][],
    /** The lines of a routine that paused itself, once per run that did it. */
    pausedLines: [] as string[],
    /** The reason of each run handed to the pause line, in order. */
    pausedReasons: [] as (RoutineSkipReason | null)[],
    budgetLines: [] as string[],
    /** The cause each pause line was told, in order. */
    pausedCauses: [] as (string | undefined)[],
    // How many proposals each pass asked to post; a pass where posting fails.
    postsAsked: [] as number[],
    digestsAsked: [] as number[],
    postFails: false,
    /** The limit each pass judged runs with, in order. */
    judgesAsked: [] as number[],
    judgeFails: false,
    /** What Slack's member list answers of the routine's maker. */
    member: "member" as Awaited<
      ReturnType<RoutinePassDeps["members"]["answerMembership"]>
    >,
    /** Each membership asked of Slack, in order. */
    membersAsked: [] as unknown[],
    logged: [] as string[],
    /** What Slack says of the thread a routine was made in. */
    thread: "found" as Awaited<ReturnType<RoutineThreadFinder["find"]>>,
    /** Each thread asked of Slack, in order. */
    threadsAsked: [] as string[],
    /** Tries whose open-a-task choice became a hand-over. */
    rerouted: [] as string[],
    /** What a look-around routine's places read now. */
    watched: [] as Awaited<ReturnType<RoutinePassDeps["watched"]>>,
    /** What there is to update, as each ask of it finds; the last stays. */
    updates: ["unchanged"] as (
      | "unchanged"
      | "source_unreadable"
      | ((room: number) => string)
      | UpdateUnderWay
    )[],
    /** What each run skipped is kept with. */
    underWay: [] as (UpdateUnderWay | undefined)[],
    /** What the channels it watches came to; null while one is still read. */
    channels: [] as LookAroundChannel[] | null,
    /** What the turns that read them read, and what Slack says of the writers. */
    read: null as StoredSourceSet | null,
    standings: [] as AuthorStanding[] | null,
    /** The marks of the last run that went through; null before one. */
    lastMarks: null as LookAroundRunMark[] | null,
    /** The marks each claim was told to keep, in order. */
    keptMarks: [] as (LookAroundRunMark[] | undefined)[],
    /** Sessions a look-around run opened on its own: [caller, input]. */
    created: [] as [Caller, Parameters<SessionService["createSession"]>[1]][],
    /** Those by the key each was asked with, which the next ask answers to. */
    createdUnder: new Map<string, { sessionId: string; body: unknown }>(),
    /** What opening one is refused with; null opens it. */
    createRefusal: null as SessionServiceError | null,
    /** The run's session waits for a person's answer. */
    awaitsInput: false,
    /** A message a turn of the run's session came from was deleted. */
    sourceDeleted: false,
    /** Sessions ended for one, in order; `endFails` refuses to. */
    sessionsEnded: [] as string[],
    endFails: false,
    /** What each run was finished for, in order; null for one that ended. */
    finishedFor: [] as (RoutineRunReason | null)[],
  };
  // As the store records a result: the misses in a row, and the pause.
  const record = (result: RoutineRunResult): boolean => {
    const { streak, stop } = nextFailStreak(routine.consecutiveMisses, result);
    routine.consecutiveMisses = streak;
    if (!stop || routine.state !== "on") return false;
    Object.assign(routine, { state: "paused", pausedReason: "misses" });
    return true;
  };
  const deps: RoutinePassDeps = {
    store: {
      due: async () =>
        routine.state === "on" &&
        routine.nextRunAt !== null &&
        routine.nextRunAt <= world.nowMs
          ? [routine]
          : [],
      claim: async (decide, only) => {
        if (only?.routineId !== routine.id) throw new Error("not this routine");
        const decision = decide({
          routine: { ...routine },
          nowMs: world.nowMs,
          previousRunOpen: world.runs.some((run) => run.state === "open"),
        });
        world.keptMarks.push(decision.marks);
        const at = decision.start ?? decision.skipped?.at ?? null;
        let run: RoutineRunRecord | null = null;
        if (at !== null && !world.runs.some((r) => r.scheduledAt === at)) {
          if (decision.start === null) world.underWay.push(decision.underWay);
          run = {
            id: crypto.randomUUID(),
            routineId: routine.id,
            scheduledAt: at,
            manual: false,
            state: decision.start === null ? "skipped" : "open",
            reason: decision.skipped?.reason ?? null,
            missedCount:
              decision.skipped?.reason === "server_down"
                ? decision.skipped.count
                : 0,
            noticeTs: null,
            sessionId: null,
            turnSequence: null,
            sessionTokensAtStart: null,
            sessionTokensAtEnd: null,
            endedAt: decision.start === null ? world.nowMs : null,
          };
          world.runs.push(run);
        }
        routine.nextRunAt = decision.nextRunAt;
        if (decision.maker === "in") routine.makerChecked = true;
        let stopped =
          run?.state === "skipped" && run.reason !== null
            ? record(run.reason)
            : false;
        if (
          decision.maker === "unseen" &&
          run !== null &&
          routine.state === "on"
        ) {
          Object.assign(routine, { state: "paused", pausedReason: "misses" });
          stopped = true;
        }
        return { routine: { ...routine }, run, stopped };
      },
      openRuns: async (limit, after) => {
        const open = world.runs
          .filter((run) => run.state === "open")
          .sort((a, b) => a.scheduledAt - b.scheduledAt);
        const from =
          after === undefined
            ? 0
            : open.findIndex((run) => run.id === after.id) + 1;
        return open.slice(from, from + limit).map(
          (run): OpenRoutineRun => ({
            routine: { ...routine },
            createdByName: "Dana",
            run: { ...run },
            turns: run.sessionId === null ? [] : [...world.turns],
          }),
        );
      },
      skipsBefore: async () => [],
      openedSession: async ({ id }) =>
        world.createdUnder.get(id)?.sessionId ?? null,
      joinedSession: async (sessionId) => {
        const tokens = world.sessionTokens.get(sessionId);
        return tokens === undefined
          ? null
          : {
              lastTurn: "completed",
              awaitsInput: world.awaitsInput,
              sourceDeleted: world.sourceDeleted,
              stoppedOnDeletedSource:
                world.sourceDeleted &&
                !world.turns.some((turn) =>
                  ["running", "needs_input"].includes(turn),
                ),
              providerTokens: tokens,
            };
      },
      skipRun: async (runId, reason, underWay) => {
        world.underWay.push(underWay);
        const run = world.runs.find((r) => r.id === runId);
        if (run === undefined || run.state !== "open") throw new Error("run");
        Object.assign(run, {
          state: "skipped",
          reason,
          missedCount: reason === "server_down" ? 1 : 0,
          endedAt: world.nowMs,
        });
        return { ...run };
      },
      attachRunSession: async (runId, session) => {
        const run = world.runs.find((r) => r.id === runId);
        if (run === undefined || run.state !== "open") throw new Error("run");
        Object.assign(run, session);
        return { ...run };
      },
      finishRun: async (
        runId: string,
        state: "ended" | "failed",
        reason: RoutineRunReason | null = null,
      ) => {
        const run = world.runs.find((r) => r.id === runId);
        if (run === undefined || run.state !== "open") throw new Error("run");
        run.state = state;
        run.reason = reason === "source_deleted" ? null : reason;
        run.endedAt = world.nowMs;
        world.finishedFor.push(reason);
        const stopped = record(
          state === "ended"
            ? "succeeded"
            : reason === "source_deleted"
              ? reason
              : "failed",
        );
        return { run: { ...run }, stopped: stopped ? { ...routine } : null };
      },
      runBudgetRefused: async (run) =>
        run.sessionId !== null && world.budgetRefused,
      lastMarks: async (routineId) => {
        if (routineId !== routine.id) throw new Error("not this routine");
        return world.lastMarks;
      },
    },
    watched: async (watchedRoutine) => {
      if (watchedRoutine.agentId !== routine.agentId) throw new Error("agent");
      return world.watched;
    },
    packageUpdates: async ({ workspaceId, updatesRepositoryId }) => {
      expect(workspaceId).toBe(routine.workspaceId);
      expect(updatesRepositoryId).toBe(routine.updatesRepositoryId as string);
      const [next = "unchanged", ...later] = world.updates;
      if (later.length > 0) world.updates = later;
      if (typeof next === "string") return { block: next };
      return typeof next === "function"
        ? { block: null, say: next }
        : { block: "unchanged", underWay: next };
    },
    judgeLookAroundRuns: async (limit) => {
      world.judgesAsked.push(limit);
      if (world.judgeFails) throw new Error("the records are down");
    },
    channels: async () => world.channels,
    readFor: async (runId) => {
      if (!world.runs.some(({ id }) => id === runId)) throw new Error("run");
      return world.read;
    },
    carriedAuthors: async (agent, sources) => {
      expect(agent).toMatchObject({
        workspaceId: routine.workspaceId,
        agentId: routine.agentId,
      });
      expect(sources).toEqual(world.read);
      if (world.standings === null) throw new Error("rate limited");
      return world.standings;
    },
    sessions: {
      createSession: async (caller, input) => {
        if (world.createRefusal !== null) throw world.createRefusal;
        const before = world.createdUnder.get(input.idempotencyKey);
        if (before !== undefined) {
          if (!Bun.deepEquals(before.body, input.body)) {
            throw new SessionServiceError("IDEMPOTENCY_CONFLICT", "other body");
          }
          return { session_id: before.sessionId } as never;
        }
        const sessionId = world.open(caller, {} as SessionLinkRecord);
        world.createdUnder.set(input.idempotencyKey, {
          sessionId,
          body: input.body,
        });
        world.created.push([caller, input]);
        world.sessionTokens.set(sessionId, 0);
        return { session_id: sessionId } as never;
      },
    },
    placeOf: async () => {
      const block = world.blockNow === null ? world.block : world.blockNow();
      return block === null
        ? { block, place: { ...PLACE, ...options.place } }
        : { block };
    },
    notice: async ({ run, createdByName }, place) => {
      world.noticed.push(`${run.id} by ${createdByName} in ${place.bindingId}`);
      return world.notice;
    },
    serverDown: async ({ run }, _place, ts) => {
      const line = `${run.id} under ${ts}`;
      if (!world.downLines.includes(line)) world.downLines.push(line);
    },
    codeChannels: {
      ofLink: async (linkId) => {
        world.judged.push(linkId);
        return world.codeChannel;
      },
    },
    codeChannelHeld: async ({ run }, _place, ts, { again }) => {
      world.heldLines.push([`${run.id} under ${ts}`, again]);
    },
    members: {
      answerMembership: async (input) => {
        world.membersAsked.push(input);
        return world.member;
      },
    },
    endSourceDeletedSession: async (sessionId) => {
      if (world.endFails) throw new Error("the database is down");
      world.sessionsEnded.push(sessionId);
    },
    links: {
      closeUnlessPrivate: async ({ id }) => {
        world.links = world.links.filter((link) => link.id !== id);
        return true;
      },
    },
    postLookAroundProposals: async (limit) => {
      world.postsAsked.push(limit);
      if (world.postFails) throw new Error("the outbox is down");
    },
    postDigests: async (limit) => {
      world.digestsAsked.push(limit);
      if (world.postFails) throw new Error("the outbox is down");
    },
    pausedMissed: async (paused, run, cause) => {
      world.pausedCauses.push(cause);
      const line = `${paused.id} paused after ${paused.consecutiveMisses} at ${run.id}`;
      if (!world.pausedLines.includes(line)) world.pausedLines.push(line);
      world.pausedReasons.push(run.reason);
    },
    budgetShort: async (_routine, run) => {
      world.budgetLines.push(run.id);
    },
    threadFinder: {
      find: async (input) => {
        expect<unknown>(input).toEqual({
          workspaceId: routine.workspaceId,
          agentId: routine.agentId,
          channelId: routine.channelId,
          threadTs: routine.threadTs,
        });
        world.threadsAsked.push(input.threadTs);
        return world.thread;
      },
    },
    turns: {
      latest: async (runId) => {
        const last = latestOf(runId);
        if (last === undefined) return null;
        const { runId: _, ...read } = last;
        return { ...read };
      },
      queue: async (input) => {
        if (latestOf(input.runId)?.attempt === input.attempt) return;
        world.queued.push(input);
        world.tries.push({
          runId: input.runId,
          turnId: crypto.randomUUID(),
          attempt: input.attempt,
          state: "running",
          queued: true,
          endReason: null,
          choice: null,
          decidedAt: null,
          effect: null,
        });
      },
      atFront: async (turnId) => {
        const at = tryOf(turnId);
        return !world.ahead && at.queued && at.state === "running";
      },
      decide: async (turnId, choice) => {
        const at = tryOf(turnId);
        if (at.state !== "running") return false;
        Object.assign(at, { state: "decided", choice, decidedAt: world.nowMs });
        return true;
      },
      reroute: async (turnId, sessionId) => {
        const at = tryOf(turnId);
        if (
          at.state !== "decided" ||
          at.choice?.kind !== "spawn" ||
          at.effect !== null
        ) {
          return false;
        }
        at.choice = { kind: "route", sessionId };
        world.rerouted.push(turnId);
        return true;
      },
      settle: async (turnId, effect) => {
        const at = tryOf(turnId);
        at.effect ??= effect;
        at.queued = false;
      },
      close: async (turnId, reason) => {
        const at = tryOf(turnId);
        if (at.state === "running") {
          Object.assign(at, { state: "no_decision", endReason: reason });
        }
        at.queued = false;
      },
    },
    threads: {
      conversationOf: async (place, teamId, agent) => {
        world.conversationsAsked.push({
          place,
          teamId,
          workspaceId: agent.workspaceId,
          agentId: agent.agentId,
        });
        return { id: world.conversationId } as never;
      },
      topicOf: async (_place, _teamId, threadTs) => {
        world.topicsAsked.push(threadTs);
        return `topic of ${threadTs}` as never;
      },
      route: async (_installationId, surfaceRef) => {
        const link = world.links.find((l) => l.surfaceRef === surfaceRef);
        if (link?.revokedAt != null) return "revoked";
        return { link: link ?? null, sessionId: link?.sessionId ?? null };
      },
      append: async (caller, sessionId, input) => {
        const seen = world.appended.findIndex(
          ([id, key]) => id === sessionId && key === input.idempotencyKey,
        );
        if (seen === -1) {
          world.appended.push([
            sessionId,
            input.idempotencyKey,
            input.body.message,
          ]);
          world.appendedBy.push(caller);
          world.appendedFound.push(input.foundBySearch);
        }
        return {
          turn_id: String(7 + (seen === -1 ? world.appended.length - 1 : seen)),
        } as never;
      },
      reserveLink: async (input) => {
        world.reserved.push(input);
        const held = world.links.find(
          (link) => link.surfaceRef === input.surfaceRef,
        );
        if (held !== undefined) return held;
        const link = {
          ...input,
          id: crypto.randomUUID(),
          sessionId: null,
          revokedAt: null,
        };
        world.links.push(link);
        return link;
      },
      open: async (caller, link, opening) => {
        world.opened.push({ caller, link, opening });
        const sessionId = world.open(caller, link);
        link.sessionId = sessionId;
        return sessionId;
      },
    },
    dropUnopenedLink: async (link) => {
      world.dropped.push(link.id);
      world.links.splice(world.links.indexOf(link), 1);
    },
    logger: {
      info: (message: string) => {
        world.logged.push(message);
      },
      warn: () => {},
    },
  };
  const pass = (limit = 10) =>
    runRoutinePass(deps, {
      limit,
      deadline: Number.POSITIVE_INFINITY,
      now: () => world.nowMs,
    });
  /** The line ends the run's waiting try, as it does past its take time. */
  const lineEnds = (reason = "not_taken") => {
    const waiting = world.tries.find((t) => t.queued);
    if (waiting === undefined) throw new Error("no try waits");
    waiting.queued = false;
    if (waiting.state === "running") waiting.endReason = reason;
  };
  return { world, deps, pass, lineEnds };
}

const NOTHING = { opened: 0, skipped: 0, started: 0, ended: 0, failed: 0 };

describe("a routine that updates a repository's packages", () => {
  const updating = () =>
    stage({ routine: { updatesRepositoryId: "app", consecutiveMisses: 2 } });

  test("with nothing to update opens no session, posts nothing, and counts no miss", async () => {
    const { world, pass } = updating();
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "unchanged" },
    ]);
    expect([world.noticed, world.queued, world.opened]).toEqual([[], [], []]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 2 });
    expect(world.routine.nextRunAt).toBe(DUE + DAY);
  });

  test("tells a run what to update, on its repository", async () => {
    const { world, pass } = updating();
    world.updates = [() => "lib 1.0.6 -> 1.0.8"];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.opened.map(({ opening }) => opening)).toMatchObject([
      {
        message: `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}\n\nlib 1.0.6 -> 1.0.8`,
        repositoryId: "app",
      },
    ]);
  });

  test("is over with no session when an update was taken up as its run opened", async () => {
    const { world, pass } = updating();
    world.updates = [() => "lib 1.0.6 -> 1.0.8", "unchanged"];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "unchanged", sessionId: null },
    ]);
    expect([world.noticed, world.opened]).toEqual([[], []]);
  });

  test("keeps with the run skipped which update was open, before it opened or as it did; with nothing to update, none", async () => {
    const open: UpdateUnderWay = {
      by: "pull_request",
      sessionId: crypto.randomUUID(),
      pullRequest: { number: 7, url: "https://example.invalid/pull/7" },
    };
    for (const [updates, kept] of [
      [[open], open],
      [[() => "lib 1.0.6 -> 1.0.8", open], open],
      [["unchanged" as const], undefined],
    ] as const) {
      const { world, pass } = updating();
      world.updates = [...updates];
      await pass();
      expect(world.runs).toMatchObject([
        { state: "skipped", reason: "unchanged" },
      ]);
      expect(world.underWay).toEqual([kept]);
    }
  });

  test("says it could not tell what there is to update, and not that nothing is", async () => {
    const { world, pass } = updating();
    world.updates = ["source_unreadable"];
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "source_unreadable" },
    ]);
    expect([world.noticed, world.opened]).toEqual([[], []]);
  });

  test("with long instructions, is told as much as one message still holds", async () => {
    const { world, pass } = updating();
    world.routine.instructions = "가".repeat(9_000);
    world.updates = [(room) => "u".repeat(room)];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    const [message] = world.opened.map(({ opening }) => opening.message);
    expect(message).toContain(world.routine.instructions);
    expect(Buffer.byteLength(message ?? "")).toBe(MESSAGE_MAX_BYTES);
  });

  test("whose message no session would take fails once, with nothing posted, and is not tried again", async () => {
    const { world, pass } = updating();
    world.routine.consecutiveMisses = 0;
    world.updates = [() => "u".repeat(MESSAGE_MAX_BYTES)];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.runs).toMatchObject([{ state: "failed", reason: "failed" }]);
    expect(await pass()).toEqual(NOTHING);
    expect([world.noticed, world.opened]).toEqual([[], []]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 1 });
  });

  test("rests while a guest may be in its channel, and runs again at the next time without one", async () => {
    const { world, pass } = updating();
    world.updates = [() => "lib 1.0.6 -> 1.0.8"];
    world.block = "channel_guests";
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "channel_guests" },
    ]);
    expect([world.noticed, world.opened]).toEqual([[], []]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 2 });

    world.block = null;
    world.nowMs = DUE + DAY;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
  });

  test("a guest who came as its run opened ends the run, with nothing posted", async () => {
    const { world, pass } = updating();
    world.updates = [
      () => {
        throw new Error("told");
      },
    ];
    let asked = 0;
    world.blockNow = () => (asked++ === 0 ? null : "channel_guests");
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "channel_guests", sessionId: null },
    ]);
    expect([world.noticed, world.opened]).toEqual([[], []]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 2 });
  });

  test.each(["unchanged", "channel_guests"] as const)(
    "a run ended by %s while it waits in line leaves the line",
    async (reason) => {
      const { world, pass } = updating();
      world.updates = [() => "lib 1.0.6 -> 1.0.8"];
      world.ahead = true;
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      expect(world.tries).toMatchObject([{ state: "running", queued: true }]);
      if (reason === "unchanged") world.updates = [reason];
      else world.block = reason;
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(world.runs).toMatchObject([{ state: "skipped", reason }]);
      expect(world.tries).toMatchObject([
        { state: "no_decision", queued: false, endReason: "stale" },
      ]);
      expect(world.opened).toEqual([]);
    },
  );
});

describe("runRoutinePass", () => {
  test("at its time a routine gets one run, one line and one session under it, however often the pass runs", async () => {
    const { world, pass } = stage();
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(await pass()).toEqual(NOTHING);

    const [run] = world.runs;
    expect(world.runs.length).toBe(1);
    expect(run).toMatchObject({
      state: "open",
      scheduledAt: DUE,
      noticeTs: "1792800000.000100",
      sessionTokensAtStart: 0,
      turnSequence: 1,
    });
    expect(world.noticed).toEqual([`${run?.id} by Dana in ${PLACE.bindingId}`]);
    expect(world.opened.length).toBe(1);
    const [{ caller, link, opening } = world.opened[0] as never] = world.opened;
    expect(run?.sessionId).toBe(link.sessionId);
    expect(link).toMatchObject({
      surfaceRef: formatSurfaceRef("C0OPS", "1792800000.000100"),
      channelId: "C0OPS",
      threadId: "1792800000.000100",
      openedByTs: "1792800000.000100",
      surfaceBindingId: PLACE.bindingId,
      releaseId: PLACE.releaseId,
      agentId: world.routine.agentId,
      createdBy: null,
    });
    expect(caller.actor).toMatchObject({
      userId: null,
      routineId: world.routine.id,
      agentId: world.routine.agentId,
    });
    expect(opening).toEqual({
      message: `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}`,
      title: "Monday pull requests",
      shareScope: undefined,
      parent: { conversationId: world.conversationId },
    } as ThreadOpening);
    expect(world.conversationsAsked).toContainEqual({
      place: { dm: false, personUserId: null, channelId: "C0OPS" },
      teamId: "T0ACME",
      workspaceId: world.routine.workspaceId,
      agentId: world.routine.agentId,
    });
    expect(world.routine.nextRunAt).toBe(DUE + DAY);
    // One try in the line of the line's thread, run at once at its front.
    expect(world.topicsAsked).toEqual(["1792800000.000100"]);
    expect(world.queued).toEqual([
      {
        runId: run?.id,
        attempt: 1,
        routineId: world.routine.id,
        workspaceId: world.routine.workspaceId,
        agentId: world.routine.agentId,
        releaseId: PLACE.releaseId,
        installationId: world.routine.installationId,
        conversationId: world.conversationId,
        topicId: "topic of 1792800000.000100",
        message: `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}`,
        instructions: world.routine.instructions,
        now: DUE,
        usableUntil: DUE + ROUTINE_RUN_GRACE_MS,
      } as RoutineRunQueueing,
    ]);
    expect(world.tries).toMatchObject([
      {
        attempt: 1,
        state: "decided",
        queued: false,
        choice: { kind: "spawn" },
        effect: "opened",
      },
    ]);
  });

  test("in a private channel the run's session is the channel's members', under the channel's conversation", async () => {
    const { world, pass } = stage({
      place: { channelKind: "private_channel" },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.opened.map(({ opening }) => opening)).toEqual([
      {
        message: `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}`,
        title: "Monday pull requests",
        shareScope: "private_channel",
        parent: { conversationId: world.conversationId },
      } as ThreadOpening,
    ]);
  });

  test("the session waits for the line to be posted: a pass before it opens none, the one after opens it", async () => {
    const { world, pass } = stage({ notice: "pending" });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(world.reserved).toEqual([]);
    expect(world.opened).toEqual([]);

    world.notice = { ts: "1792800000.000200" };
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.runs[0]?.noticeTs).toBe("1792800000.000200");
    expect(world.opened.length).toBe(1);
  });

  test("a pass that stopped after the session opened, before the run noted it: the next notes that session and opens no other", async () => {
    const { world, deps, pass } = stage();
    const attach = deps.store.attachRunSession;
    deps.store.attachRunSession = async () => {
      throw new Error("the pass died here");
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.opened.length).toBe(1);
    expect(world.runs[0]?.sessionId).toBeNull();

    deps.store.attachRunSession = attach;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.opened.length).toBe(1);
    expect(world.runs[0]?.sessionId).toBe(world.links[0]?.sessionId ?? "");
    expect(world.links.length).toBe(1);
  });

  test.each(BLOCKS)(
    "%s at its time: the time is recorded skipped for it, with no line and no session",
    async (block) => {
      const { world, pass } = stage({ block });
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(world.runs.map((run) => [run.state, run.reason])).toEqual([
        ["skipped", block],
      ]);
      expect(world.noticed).toEqual([]);
      expect(world.opened).toEqual([]);
      expect(world.routine.consecutiveMisses).toBe(1);
    },
  );

  const manualRun = (
    routineId: string,
    scheduledAt: number,
  ): RoutineRunRecord => ({
    id: crypto.randomUUID(),
    routineId,
    scheduledAt,
    manual: true,
    state: "open",
    reason: null,
    missedCount: 0,
    noticeTs: null,
    sessionId: null,
    turnSequence: null,
    sessionTokensAtStart: null,
    sessionTokensAtEnd: null,
    endedAt: null,
  });

  test("a one-time routine's time that comes while a run a person started is open waits, and opens once when that one is over", async () => {
    const date = parseRoutineLocalDate("2026-12-14");
    const time = parseRoutineLocalTime("09:00");
    if (date === null || time === null) throw new Error("fixture");
    const { world, pass } = stage();
    world.routine.schedule = { kind: "once", date, time };
    world.runs.push(manualRun(world.routine.id, DUE - 60_000));
    world.turns = ["running"];
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    world.nowMs = DUE + 60 * 60_000;
    world.routine.nextRunAt = world.nowMs;
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs).toHaveLength(1);

    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    world.nowMs = world.routine.nextRunAt ?? 0;
    world.notice = { ts: "1792972800.000100" };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.runs.map((run) => [run.manual, run.state])).toEqual([
      [true, "ended"],
      [false, "open"],
    ]);
    expect(world.routine.nextRunAt).toBeNull();
  });

  test.each([
    ["paused", true, { started: 1 }],
    ["paused", false, { failed: 1 }],
    ["deleted", true, { failed: 1 }],
  ] as const)(
    "an open run of a %s routine, started by a person: %s",
    async (state, manual, came) => {
      const { world, pass } = stage();
      Object.assign(world.routine, { state, nextRunAt: DUE + DAY });
      world.runs.push({ ...manualRun(world.routine.id, DUE), manual });
      expect(await pass()).toEqual({ ...NOTHING, ...came });
    },
  );

  test("a repeating routine's time that comes while a run a person started is open is skipped, and the next one runs", async () => {
    const { world, pass } = stage();
    world.runs.push(manualRun(world.routine.id, DUE - 60_000));
    world.turns = ["running"];
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1, started: 1 });
    expect(
      world.runs.map((run) => [run.manual, run.state, run.reason]),
    ).toEqual([
      [true, "open", null],
      [false, "skipped", "previous_run_open"],
    ]);
    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    world.nowMs = DUE + DAY;
    world.notice = { ts: "1792972800.000100" };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
  });

  test("while its run is open the next time is skipped, and runs again once the run's work is over though its session stays", async () => {
    const { world, pass } = stage();
    await pass();
    world.nowMs = DUE + DAY;
    world.turns = ["running"];
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs.map((run) => [run.state, run.reason])).toEqual([
      ["open", null],
      ["skipped", "previous_run_open"],
    ]);

    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    world.nowMs = DUE + 2 * DAY;
    world.notice = { ts: "1792972800.000100" };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.runs.map((run) => run.state)).toEqual([
      "ended",
      "skipped",
      "open",
    ]);
    expect(world.opened.length).toBe(2);
  });

  test("a run whose turn failed is recorded failed, for that reason", async () => {
    const { world, pass } = stage();
    await pass();
    world.turns = ["failed"];
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.runs).toMatchObject([{ state: "failed", reason: "failed" }]);
  });

  test("a run whose session ended on a budget's refusal of its model call is failed as budget_refused, not without a reason, and counts a miss", async () => {
    const { world, pass } = stage();
    await pass();
    world.turns = ["failed"];
    world.budgetRefused = true;
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.runs).toMatchObject([
      { state: "failed", reason: "budget_refused" },
    ]);
    expect(world.routine.consecutiveMisses).toBe(1);
    // Its turn's thread says so already; a look-around has no thread.
    expect(world.budgetLines).toEqual([]);
    const looking = lookAround();
    looking.world.watched = marked("abc");
    await looking.pass();
    looking.world.turns = ["failed"];
    looking.world.budgetRefused = true;
    await looking.pass();
    expect(looking.world.budgetLines).toEqual([
      looking.world.runs[0]?.id ?? "",
    ]);
  });

  test("a budget that refuses at three times in a row: after two the routine is on with no pause line; the third pauses it for misses and leaves one line, and nothing runs after", async () => {
    const { world, pass } = stage({ block: "budget_refused" });
    await pass();
    world.nowMs = DUE + DAY;
    await pass();
    expect(world.routine).toMatchObject({
      state: "on",
      pausedReason: null,
      consecutiveMisses: 2,
    });
    expect(world.pausedLines).toEqual([]);

    world.nowMs = DUE + 2 * DAY;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.routine).toMatchObject({
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    expect(world.pausedLines).toEqual([
      `${world.routine.id} paused after 3 at ${world.runs[2]?.id}`,
    ]);
    expect(world.budgetLines).toEqual(world.runs.map(({ id }) => id));

    world.nowMs = DUE + 3 * DAY;
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs.length).toBe(3);
    expect(world.pausedLines.length).toBe(1);
  });

  test("a run that fails with two misses before it pauses the routine for misses, and its line goes once however often the pass runs", async () => {
    const { world, pass } = stage({ routine: { consecutiveMisses: 2 } });
    await pass();
    world.turns = ["failed"];
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.routine).toMatchObject({
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    await pass();
    expect(world.pausedLines).toEqual([
      `${world.routine.id} paused after 3 at ${world.runs[0]?.id}`,
    ]);
  });

  test("a run refused before its session, with two misses before it, pauses the routine and leaves its line", async () => {
    const { world, pass } = stage({
      routine: { consecutiveMisses: 2 },
      open: () => {
        throw new SessionServiceError("FORBIDDEN", "no");
      },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.routine.state).toBe("paused");
    expect(world.pausedLines).toEqual([
      `${world.routine.id} paused after 3 at ${world.runs[0]?.id}`,
    ]);
  });

  test("with two or three misses before it, a time the server let pass keeps the routine on with no line, and a run that ends clears the misses", async () => {
    for (const before of [2, 3]) {
      const { world, pass } = stage({ routine: { consecutiveMisses: before } });
      world.nowMs = DUE + DAY + 1;
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(world.routine).toMatchObject({
        state: "on",
        consecutiveMisses: before,
      });
      expect(world.pausedLines).toEqual([]);

      world.nowMs = DUE + 2 * DAY;
      await pass();
      world.turns = ["completed"];
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      expect(world.routine).toMatchObject({
        state: "on",
        consecutiveMisses: 0,
      });
      expect(world.pausedLines).toEqual([]);
    }
  });

  test("after the server was down no run starts: one record, no line, no session", async () => {
    const { world, pass } = stage();
    world.nowMs = DUE + 2 * DAY + 1;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "server_down", missedCount: 3 },
    ]);
    expect(world.noticed).toEqual([]);
    expect(world.opened).toEqual([]);
    expect(world.routine.consecutiveMisses).toBe(0);
  });

  test("a session the service refuses: the run is failed, its link taken back, and it is not tried again", async () => {
    const { world, pass } = stage({
      open: () => {
        throw new SessionServiceError("FORBIDDEN", "no");
      },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.runs).toMatchObject([{ state: "failed", reason: "failed" }]);
    expect(world.dropped.length).toBe(1);
    expect(world.links).toEqual([]);
    expect(await pass()).toEqual(NOTHING);
    expect(world.opened.length).toBe(1);
  });

  test("a session the service refuses for its budget: the run is failed as budget_refused", async () => {
    const { world, pass } = stage({
      open: () => {
        throw new SessionServiceError("BUDGET_EXCEEDED", "spent");
      },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.runs).toMatchObject([
      { state: "failed", reason: "budget_refused" },
    ]);
    expect(world.budgetLines).toEqual([world.runs[0]?.id ?? ""]);
  });

  test("a refusal that waiting may clear leaves the run open for the next pass", async () => {
    let down = true;
    const { world, pass } = stage({
      open: () => {
        if (down) throw new SessionServiceError("BACKEND_UNAVAILABLE", "wait");
        return crypto.randomUUID();
      },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.runs[0]?.state).toBe("open");
    expect(world.dropped).toEqual([]);
    down = false;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.links.length).toBe(1);
  });

  test("instructions saved while a run starts: the next pass runs the new ones, said as such to every write", async () => {
    const saved = "List what was merged.";
    const { world, deps, pass } = stage({
      open: (caller) => {
        if (caller.actor?.routineInstructions !== world.routine.instructions) {
          throw new SessionServiceError("BACKEND_UNAVAILABLE", "saved");
        }
        return crypto.randomUUID();
      },
    });
    const { queue } = deps.turns;
    // Each write reads the routine again, as its store does.
    deps.turns.queue = async (input) => {
      if (input.instructions === world.routine.instructions) {
        await queue(input);
      }
    };
    const { conversationOf } = deps.threads;
    deps.threads.conversationOf = async (...asked) => {
      Object.assign(world.routine, { instructions: saved });
      return conversationOf(...asked);
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.queued).toEqual([]);
    expect(world.opened).toEqual([]);
    expect(world.runs[0]?.state).toBe("open");

    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    const message = `${ROUTINE_RUN_FIRST_LINE}\n\n${saved}`;
    expect(world.queued).toMatchObject([{ message, instructions: saved }]);
    expect(world.opened).toMatchObject([
      {
        caller: { actor: { routineInstructions: saved } },
        opening: { message },
      },
    ]);
  });

  test("a line that never arrives fails the run, and queues no try", async () => {
    const lost = stage({ notice: "lost" });
    expect(await lost.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(lost.world.runs).toMatchObject([{ reason: "failed" }]);
    expect(lost.world.opened).toEqual([]);
    expect(lost.world.tries).toEqual([]);
  });

  /** A person's message under the run's line that took its thread first. */
  const personsLink = (
    world: ReturnType<typeof stage>["world"],
    sessionId: string | null,
  ): SessionLinkRecord => {
    const link = {
      id: crypto.randomUUID(),
      workspaceId: world.routine.workspaceId,
      installationId: world.routine.installationId,
      surfaceBindingId: PLACE.bindingId,
      surfaceRef: formatSurfaceRef("C0OPS", "1792800000.000100"),
      channelId: "C0OPS",
      threadId: "1792800000.000100",
      openedByTs: "1792800000.000300",
      agentId: world.routine.agentId,
      releaseId: PLACE.releaseId,
      sessionId,
      createdBy: crypto.randomUUID(),
      revokedAt: null,
    };
    world.links.push(link);
    return link;
  };

  test("a routine written from posts a search found says so to the session it opens, and to the one it joins", async () => {
    const foundBySearch = {
      history: [],
      search: [{ id: "C0PRODUCT", name: "product" }],
      found_at: "2026-12-03T04:12:00.000Z",
    };
    const opens = stage({ routine: { foundBySearch } });
    await opens.pass();
    expect(opens.world.opened[0]?.opening).toMatchObject({ foundBySearch });

    const joins = stage({ routine: { foundBySearch } });
    const theirs = crypto.randomUUID();
    joins.world.sessionTokens.set(theirs, 0);
    personsLink(joins.world, theirs);
    await joins.pass();
    expect(joins.world.appendedFound).toEqual([foundBySearch]);

    const looks = stage({
      routine: {
        kind: "look_around",
        sources: [{ id: "s-past", kind: "past_tasks" }],
        foundBySearch,
      },
    });
    looks.world.watched = [
      { sourceId: "s-past", kind: "past_tasks", mark: "2026-12-20" },
    ];
    await looks.pass();
    expect(looks.world.created[0]?.[1]).toMatchObject({ foundBySearch });
  });

  test("C2: a person who opened a task in the run's thread before the run reached the front: the run hands its input to that task as the routine's turn, opens none, and does not fail", async () => {
    const { world, pass } = stage();
    const theirs = crypto.randomUUID();
    world.sessionTokens.set(theirs, 120);
    personsLink(world, theirs);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.opened).toEqual([]);
    expect(world.reserved).toEqual([]);
    const [run] = world.runs;
    expect(world.appended).toEqual([
      [
        theirs,
        run?.id ?? "",
        `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}`,
      ],
    ]);
    expect(run).toMatchObject({
      state: "open",
      sessionId: theirs,
      sessionTokensAtStart: 120,
      turnSequence: 7,
      noticeTs: "1792800000.000100",
    });
    expect(world.tries).toMatchObject([
      {
        state: "decided",
        choice: { kind: "route", sessionId: theirs },
        effect: "routed",
        queued: false,
      },
    ]);
    // Again: the same turn, keyed by the run.
    expect(await pass()).toEqual(NOTHING);
    expect(world.appended.length).toBe(1);
    // Its turn done, the run ends as any run does: not failed.
    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(world.runs.map((r) => r.state)).toEqual(["ended"]);
  });

  /**
   * The pass's decision to open the run's task, then, before the session
   * opens, a person's message on the path with no line (the conversation
   * switch off) takes the run's link for its own opening.
   */
  const takenAfterDecision = (
    world: ReturnType<typeof stage>["world"],
    deps: RoutinePassDeps,
    sessionId: string | null,
  ) => {
    const decide = deps.turns.decide;
    deps.turns.decide = async (turnId, choice) => {
      const decided = await decide(turnId, choice);
      const link = world.links[0];
      if (link === undefined) throw new Error("the run reserved no link");
      Object.assign(link, { openedByTs: "1792800000.000300", sessionId });
      return decided;
    };
  };

  test("C9: a person's message that took the run's link after it chose to open its task, its session open: the run hands its input to that task instead, opens none, and ends as any run, not failed", async () => {
    const { world, deps, pass } = stage();
    const theirs = crypto.randomUUID();
    world.sessionTokens.set(theirs, 40);
    takenAfterDecision(world, deps, theirs);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.opened).toEqual([]);
    const [run] = world.runs;
    expect(world.appended).toEqual([
      [
        theirs,
        run?.id ?? "",
        `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}`,
      ],
    ]);
    expect(world.rerouted).toEqual([world.tries[0]?.turnId ?? ""]);
    expect(world.tries).toMatchObject([
      {
        state: "decided",
        choice: { kind: "route", sessionId: theirs },
        effect: "routed",
        queued: false,
      },
    ]);
    expect(run).toMatchObject({
      state: "open",
      sessionId: theirs,
      sessionTokensAtStart: 40,
      turnSequence: 7,
    });
    expect(world.dropped).toEqual([]);

    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(world.runs.map((r) => r.state)).toEqual(["ended"]);
  });

  test("C9: a person's message that took the run's link after it chose to open its task, no session yet: the run waits, and hands its input over once that session is there", async () => {
    const { world, deps, pass } = stage();
    takenAfterDecision(world, deps, null);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.opened).toEqual([]);
    expect(world.appended).toEqual([]);
    expect(world.tries).toMatchObject([
      { state: "decided", choice: { kind: "spawn" }, effect: null },
    ]);
    expect(world.runs[0]?.state).toBe("open");

    const theirs = crypto.randomUUID();
    world.sessionTokens.set(theirs, 0);
    Object.assign(world.links[0] ?? {}, { sessionId: theirs });
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.appended.map(([id]) => id)).toEqual([theirs]);
    expect(world.tries).toMatchObject([
      { choice: { kind: "route", sessionId: theirs }, effect: "routed" },
    ]);
  });

  test("N2: a person's message that took the run's link and opened its session after the run last read the thread, before the run's own opening: the service answers IDEMPOTENCY_CONFLICT, the run stays open with its turn unsettled and its link kept, and the next pass hands its words to that session as the routine's turn; the run ends, not failed, and the misses start over", async () => {
    const theirs = crypto.randomUUID();
    const { world, pass } = stage({
      routine: { consecutiveMisses: 2 },
      open: (_caller, link) => {
        Object.assign(link, {
          openedByTs: "1792800000.000300",
          sessionId: theirs,
        });
        throw new SessionServiceError("IDEMPOTENCY_CONFLICT", "taken");
      },
    });
    world.sessionTokens.set(theirs, 40);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.runs.map((r) => [r.state, r.sessionId])).toEqual([
      ["open", null],
    ]);
    expect(world.tries).toMatchObject([
      { state: "decided", choice: { kind: "spawn" }, effect: null },
    ]);
    expect(world.dropped).toEqual([]);
    expect(world.links.map((l) => [l.openedByTs, l.sessionId])).toEqual([
      ["1792800000.000300", theirs],
    ]);

    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.opened.length).toBe(1);
    const [run] = world.runs;
    expect(world.appended).toEqual([
      [
        theirs,
        run?.id ?? "",
        `${ROUTINE_RUN_FIRST_LINE}\n\n${world.routine.instructions}`,
      ],
    ]);
    expect(world.tries).toMatchObject([
      {
        state: "decided",
        choice: { kind: "route", sessionId: theirs },
        effect: "routed",
      },
    ]);
    expect(run).toMatchObject({ state: "open", sessionId: theirs });

    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(world.runs.map((r) => r.state)).toEqual(["ended"]);
    expect(world.routine.consecutiveMisses).toBe(0);
  });

  test("N2: only the run's own opening waits out that conflict: another refusal of it, or the conflict on a turn handed to a session, still fails the run", async () => {
    const own = stage({
      open: () => {
        throw new SessionServiceError("REVISION_CONFLICT", "no");
      },
    });
    expect(await own.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(own.world.tries).toMatchObject([{ effect: "refused" }]);

    const handed = stage();
    const theirs = crypto.randomUUID();
    handed.world.sessionTokens.set(theirs, 0);
    personsLink(handed.world, theirs);
    handed.deps.threads.append = async () => {
      throw new SessionServiceError("IDEMPOTENCY_CONFLICT", "taken");
    };
    expect(await handed.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(handed.world.tries).toMatchObject([
      { choice: { kind: "route", sessionId: theirs }, effect: "refused" },
    ]);
  });

  test("C9: a person's message that took the run's link after it chose to open its task, whose session never came: the run waits ten minutes from its decision at the front, then is the server's down time, once, with one grey line under its first line, its turn settled, no session and no miss counted", async () => {
    const { world, deps, pass } = stage({
      routine: { consecutiveMisses: 2 },
    });
    takenAfterDecision(world, deps, null);
    world.ahead = true;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    // At the front five minutes late: the wait is counted from there.
    const decided = DUE + 5 * 60_000;
    world.ahead = false;
    world.nowMs = decided;
    expect(await pass()).toEqual(NOTHING);
    expect(world.tries).toMatchObject([
      { state: "decided", decidedAt: decided },
    ]);

    world.nowMs = decided + ROUTINE_RUN_GRACE_MS - 1;
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs.map((r) => r.state)).toEqual(["open"]);
    expect(world.downLines).toEqual([]);

    world.nowMs = decided + ROUTINE_RUN_GRACE_MS;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await pass()).toEqual(NOTHING);
    const [run] = world.runs;
    expect(run).toMatchObject({
      state: "skipped",
      reason: "server_down",
      missedCount: 1,
      sessionId: null,
    });
    expect(world.routine.consecutiveMisses).toBe(2);
    expect(world.downLines).toEqual([`${run?.id} under 1792800000.000100`]);
    expect(world.tries).toMatchObject([
      { state: "decided", effect: "failed", queued: false },
    ]);
    expect(world.opened).toEqual([]);
    expect(world.appended).toEqual([]);
  });

  test("C9: while a run waits on a person's opening that never came, its routine's next time an hour on still opens its own run", async () => {
    const time = parseRoutineLocalTime("09:00");
    const date = parseRoutineLocalDate("2026-12-14");
    if (time === null || date === null) throw new Error("fixture");
    const { world, deps, pass } = stage({
      routine: { schedule: { kind: "every_hours", hours: 1, date, time } },
    });
    takenAfterDecision(world, deps, null);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    world.nowMs = DUE + ROUTINE_RUN_GRACE_MS;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });

    world.nowMs = DUE + 3_600_000;
    world.notice = { ts: "1792803600.000100" };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.runs.map((r) => [r.state, r.reason])).toEqual([
      ["skipped", "server_down"],
      ["open", null],
    ]);
    expect(world.routine.consecutiveMisses).toBe(0);
  });

  test("a setting a run's session could not read leaves that run open and the other runs go on; then the pass fails on it", async () => {
    const unread = new InstallationConfigUnavailableError(
      "session_cost_limit_usd",
    );
    let readable = false;
    const { world, pass } = stage({
      notice: "pending",
      open: () => {
        if (!readable) throw unread;
        return crypto.randomUUID();
      },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    // A run of the routine before, its session's work over.
    world.runs.push({
      ...(world.runs[0] as RoutineRunRecord),
      id: crypto.randomUUID(),
      scheduledAt: DUE + 1,
      sessionId: crypto.randomUUID(),
    });
    world.turns = ["completed"];
    world.notice = { ts: "1792800000.000100" };

    expect(
      await pass().then(
        () => "ended",
        (error) => error,
      ),
    ).toBe(unread);
    expect(world.runs.map((r) => r.state)).toEqual(["open", "ended"]);
    expect(world.opened.length).toBe(1);
    expect(world.dropped).toEqual([]);

    readable = true;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.runs.map((r) => r.state)).toEqual(["open", "ended"]);
  });

  test("V6c: a pass that reaches its deadline after a run's session could not read a setting fails on it", async () => {
    const unread = new InstallationConfigUnavailableError(
      "session_cost_limit_usd",
    );
    const deadline = DUE + 1;
    const staged = stage({
      notice: "pending",
      open: () => {
        staged.world.nowMs = deadline;
        throw unread;
      },
    });
    const { world, deps, pass } = staged;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    // A run behind it the deadline leaves for the next pass.
    world.runs.push({
      ...(world.runs[0] as RoutineRunRecord),
      id: crypto.randomUUID(),
      scheduledAt: DUE + 1,
      sessionId: crypto.randomUUID(),
    });
    world.turns = ["completed"];
    world.notice = { ts: "1792800000.000100" };

    expect(
      await runRoutinePass(deps, {
        limit: 10,
        deadline,
        now: () => world.nowMs,
      }).then(
        () => "ended",
        (error) => error,
      ),
    ).toBe(unread);
    expect(world.opened.length).toBe(1);
    expect(world.runs.map((r) => r.state)).toEqual(["open", "open"]);
  });

  test("N1: the session a run opens and the turn it hands over are asked as one routine: the recorded actor's routineId and the surface's routine_id are both the run's routine", async () => {
    const opens = stage();
    await opens.pass();
    const theirs = crypto.randomUUID();
    const hands = stage();
    hands.world.sessionTokens.set(theirs, 0);
    personsLink(hands.world, theirs);
    await hands.pass();
    const asked = [
      [opens.world.routine.id, opens.world.opened[0]?.caller],
      [hands.world.routine.id, hands.world.appendedBy[0]],
    ] as const;
    for (const [routineId, caller] of asked) {
      expect([
        caller?.actor?.routineId,
        caller?.subject.surface?.routine_id,
      ]).toEqual([routineId, routineId]);
    }
  });

  test("C2: a person's message that holds the thread with no session yet: the run waits at the front, and hands its input over once the session is there", async () => {
    const { world, pass } = stage();
    const link = personsLink(world, null);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.tries).toMatchObject([
      { state: "running", queued: true, choice: null },
    ]);
    expect(world.runs[0]?.state).toBe("open");

    link.sessionId = crypto.randomUUID();
    world.sessionTokens.set(link.sessionId, 0);
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.appended.map(([id]) => id)).toEqual([link.sessionId]);
    expect(world.opened).toEqual([]);
  });

  test("C3: a turn before the run's in its thread's line, or a task one decided that is not done yet, holds the run back; it runs once nothing is before it", async () => {
    const { world, pass } = stage();
    world.ahead = true;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(world.tries).toMatchObject([{ state: "running", queued: true }]);
    expect(world.reserved).toEqual([]);
    expect(world.opened).toEqual([]);

    world.ahead = false;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.opened.length).toBe(1);
    expect(world.tries.length).toBe(1);
  });

  test("C7: a try the line ended untaken while the run is in time is closed as not_taken and queued again at the back as attempt 2, which opens the one session", async () => {
    const { world, pass, lineEnds } = stage();
    world.ahead = true;
    await pass();
    lineEnds();
    world.ahead = false;
    world.nowMs = DUE + 60_000;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.tries).toMatchObject([
      { attempt: 1, state: "no_decision", endReason: "not_taken" },
      { attempt: 2, state: "decided", effect: "opened" },
    ]);
    expect(world.queued.map((q) => [q.attempt, q.now, q.usableUntil])).toEqual([
      [1, DUE, DUE + ROUTINE_RUN_GRACE_MS],
      [2, DUE + 60_000, DUE + ROUTINE_RUN_GRACE_MS],
    ]);
    expect(world.opened.length).toBe(1);
    expect(world.routine.consecutiveMisses).toBe(0);
  });

  test("C7: ten minutes after its scheduled time the run is in time no more: a try the line ended then is the server's down time, once, with one grey line under its first line, no session, and no miss counted", async () => {
    // A millisecond before: queued again.
    const before = stage({ routine: { consecutiveMisses: 2 } });
    before.world.ahead = true;
    await before.pass();
    before.lineEnds();
    before.world.nowMs = DUE + ROUTINE_RUN_GRACE_MS - 1;
    await before.pass();
    expect(before.world.tries.map((t) => t.attempt)).toEqual([1, 2]);
    expect(before.world.downLines).toEqual([]);

    const { world, pass, lineEnds } = stage({
      routine: { consecutiveMisses: 2 },
    });
    world.ahead = true;
    await pass();
    lineEnds();
    world.nowMs = DUE + ROUTINE_RUN_GRACE_MS;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await pass()).toEqual(NOTHING);
    const [run] = world.runs;
    expect(run).toMatchObject({
      state: "skipped",
      reason: "server_down",
      missedCount: 1,
      sessionId: null,
    });
    expect(world.routine.consecutiveMisses).toBe(2);
    expect(world.downLines).toEqual([`${run?.id} under 1792800000.000100`]);
    expect(world.tries).toMatchObject([
      { attempt: 1, state: "no_decision", endReason: "not_taken" },
    ]);
    expect(world.opened).toEqual([]);
  });

  test("C7: a run held while the server was down past its time, with no try yet, is skipped as the server's down time and queues none", async () => {
    const { world, pass } = stage({ notice: "pending" });
    await pass();
    world.notice = { ts: "1792800000.000100" };
    world.nowMs = DUE + ROUTINE_RUN_GRACE_MS + 1;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.tries).toEqual([]);
    expect(world.runs[0]).toMatchObject({
      state: "skipped",
      reason: "server_down",
    });
    expect(world.downLines.length).toBe(1);
  });

  test("the effect wins: a try decided before the line ended its row goes on to its session, past the run's time too, and is not queued again", async () => {
    let down = true;
    const { world, pass, lineEnds } = stage({
      open: () => {
        if (down) throw new SessionServiceError("BACKEND_UNAVAILABLE", "wait");
        return crypto.randomUUID();
      },
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.tries).toMatchObject([
      { state: "decided", effect: null, queued: true },
    ]);
    lineEnds();
    down = false;
    world.nowMs = DUE + ROUTINE_RUN_GRACE_MS + 1;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.tries.length).toBe(1);
    expect(world.tries[0]?.effect).toBe("opened");
    expect(world.downLines).toEqual([]);
  });

  test("C10: a try an emergency stop ended fails the run", async () => {
    const { world, pass, lineEnds } = stage();
    world.ahead = true;
    await pass();
    lineEnds("emergency_stopped");
    const [first] = world.tries;
    if (first !== undefined) first.state = "no_decision";
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.runs).toMatchObject([{ state: "failed", reason: "failed" }]);
    expect(world.opened).toEqual([]);
  });

  test("a routine stopped, or in the way, after its run opened and before its session: the run is failed with no session, as failed or for what is in the way", async () => {
    const stopped = stage({ notice: "pending" });
    await stopped.pass();
    stopped.world.routine.state = "paused";
    stopped.world.notice = { ts: "1792800000.000100" };
    expect(await stopped.pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(stopped.world.runs).toMatchObject([{ reason: "failed" }]);
    expect(stopped.world.opened).toEqual([]);

    const blocked = stage({ notice: "pending" });
    await blocked.pass();
    blocked.world.block = "agent_stopped";
    blocked.world.notice = { ts: "1792800000.000100" };
    expect(await blocked.pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(blocked.world.runs).toMatchObject([{ reason: "agent_stopped" }]);
    expect(blocked.world.opened).toEqual([]);
    expect(blocked.world.noticed.length).toBe(1);
  });

  test("a pass past its deadline takes nothing", async () => {
    const { world, deps } = stage();
    expect(
      await runRoutinePass(deps, { limit: 10, deadline: Date.now() - 1 }),
    ).toEqual(NOTHING);
    expect(world.runs).toEqual([]);
  });

  test("every open run is read, past the first page of them", async () => {
    const { world, deps } = stage();
    // Three runs still open with a session each, read two at a time.
    for (let index = 0; index < 3; index += 1) {
      world.runs.push({
        id: crypto.randomUUID(),
        routineId: world.routine.id,
        scheduledAt: DUE - (3 - index) * DAY,
        manual: false,
        state: "open",
        reason: null,
        missedCount: 0,
        noticeTs: "1792800000.000100",
        sessionId: crypto.randomUUID(),
        turnSequence: 1,
        sessionTokensAtStart: 0,
        sessionTokensAtEnd: null,
        endedAt: null,
      });
    }
    world.routine.nextRunAt = DUE + DAY;
    world.turns = ["completed"];
    expect(
      await runRoutinePass(deps, { limit: 2, deadline: Date.now() + 60_000 }),
    ).toEqual({ ...NOTHING, ended: 3 });
  });
});

const LINE = "1792800000.000100";
const THREAD = "1792700000.000900";

describe("runRoutinePass for a routine not asked for its maker", () => {
  const unasked = (
    options: {
      routine?: Partial<RoutineRecord>;
      block?: RoutineRunBlock;
      channelKind?: RoutineRunPlace["channelKind"];
    } = {},
  ) =>
    stage({
      routine: { makerChecked: false, ...options.routine },
      block: options.block ?? null,
      place: { channelKind: options.channelKind ?? "private_channel" },
    });

  test.each(["not_member", "unconfirmed", "unknowable"] as const)(
    "in a private channel, a maker Slack answers %s for: no run, the routine paused with one line that says so",
    async (answer) => {
      const { world, pass } = unasked();
      world.member = answer;
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(world.routine).toMatchObject({
        state: "paused",
        pausedReason: "misses",
        makerChecked: false,
        consecutiveMisses: 1,
      });
      expect(world.runs).toMatchObject([
        { state: "skipped", reason: "place_unreachable" },
      ]);
      expect(world.membersAsked).toEqual([
        {
          workspaceId: world.routine.workspaceId,
          agentId: world.routine.agentId,
          channelId: world.routine.channelId,
          userId: world.routine.createdByUserId,
        },
      ]);
      expect(world.pausedCauses).toEqual(["maker_unseen"]);
      expect(world.logged).toContain(
        "Routine paused: its maker is not seen in the private channel",
      );
      expect([...world.noticed, ...world.opened]).toEqual([]);
    },
  );

  test("in a private channel, one with no maker left is paused with no one asked about", async () => {
    const { world, pass } = unasked({ routine: { createdByUserId: null } });
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.routine.state).toBe("paused");
    expect(world.membersAsked).toEqual([]);
  });

  test("a maker who is there: the run goes, and no later time asks again", async () => {
    const { world, pass } = unasked();
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.routine.makerChecked).toBe(true);
    world.member = "not_member";
    world.turns.push("completed");
    world.nowMs = DUE + DAY;
    await pass();
    await pass();
    expect(world.routine.state).toBe("on");
    expect(world.membersAsked.length).toBe(1);
  });

  test("in a public channel the run goes and the routine counts as asked", async () => {
    const { world, pass } = unasked({ channelKind: "public_channel" });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.routine.makerChecked).toBe(true);
    expect(world.membersAsked).toEqual([]);
  });

  test("a time held for something else asks no one and leaves the asking to a later time", async () => {
    const { world, pass } = unasked({ block: "agent_stopped" });
    await pass();
    expect(world.routine).toMatchObject({ state: "on", makerChecked: false });
    expect(world.membersAsked).toEqual([]);
  });
});

describe("runRoutinePass for a routine made in a thread", () => {
  const inThread = (options: Parameters<typeof stage>[0] = {}) =>
    stage({ ...options, routine: { threadTs: THREAD, ...options.routine } });
  const INPUT = (routine: RoutineRecord) =>
    `${ROUTINE_RUN_FIRST_LINE}\n\n${routine.instructions}`;
  /** An open link of the routine's thread, as the message at `openedByTs` took it. */
  const threadLink = (
    world: ReturnType<typeof stage>["world"],
    openedByTs: string,
    sessionId: string | null,
  ): SessionLinkRecord => {
    const link = {
      id: crypto.randomUUID(),
      workspaceId: world.routine.workspaceId,
      installationId: world.routine.installationId,
      surfaceBindingId: PLACE.bindingId,
      surfaceRef: formatSurfaceRef("C0OPS", THREAD),
      channelId: "C0OPS",
      threadId: THREAD,
      openedByTs,
      agentId: world.routine.agentId,
      releaseId: PLACE.releaseId,
      sessionId,
      createdBy: crypto.randomUUID(),
      revokedAt: null,
    };
    world.links.push(link);
    return link;
  };
  /** A session the thread holds, taken by a person's message. */
  const held = (world: ReturnType<typeof stage>["world"], tokens = 4_200) => {
    const sessionId = crypto.randomUUID();
    threadLink(world, THREAD, sessionId);
    world.sessionTokens.set(sessionId, tokens);
    return sessionId;
  };

  test("a thread Slack no longer has: each time is skipped as place_unreachable with no line and counts one miss, and the third in a row pauses the routine and hands its run to the pause line once", async () => {
    const { world, pass } = inThread();
    world.thread = "not_found";
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "place_unreachable" },
    ]);
    expect(world.routine.consecutiveMisses).toBe(1);
    expect(world.noticed).toEqual([]);
    expect(world.opened).toEqual([]);
    expect(world.appended).toEqual([]);

    world.nowMs = DUE + DAY;
    await pass();
    world.nowMs = DUE + 2 * DAY;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.routine).toMatchObject({
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    expect(world.pausedLines).toEqual([
      `${world.routine.id} paused after 3 at ${world.runs[2]?.id}`,
    ]);
    expect(world.pausedReasons).toEqual(["place_unreachable"]);
    expect(world.pausedCauses).toEqual(["thread_gone"]);
    expect(world.threadsAsked).toEqual([THREAD, THREAD, THREAD]);
  });

  test("a Slack that cannot say whether the thread is there, or asks to wait, lets the run go as if it were, and counts no miss", async () => {
    for (const unsure of ["unavailable", { retryAfterSeconds: 30 }] as const) {
      const { world, pass } = inThread({ routine: { consecutiveMisses: 2 } });
      world.thread = unsure;
      expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
      expect(world.runs).toMatchObject([{ state: "open", reason: null }]);
      expect(world.noticed.length).toBe(1);
      expect(world.opened.length).toBe(1);
      expect(world.routine).toMatchObject({
        state: "on",
        consecutiveMisses: 2,
      });
      expect(world.pausedLines).toEqual([]);
    }
  });

  test("a thread gone while the run before it is still open: the time is skipped as previous_run_open, counts, and the pause line is told the thread is gone", async () => {
    const { world, pass } = inThread({
      routine: { consecutiveMisses: 2 },
      notice: "pending",
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    world.thread = "not_found";
    world.nowMs = DUE + DAY;
    await pass();
    expect(world.routine).toMatchObject({
      state: "paused",
      pausedReason: "misses",
    });
    expect(world.pausedReasons).toEqual(["previous_run_open"]);
    expect(world.pausedCauses).toEqual(["thread_gone"]);
  });

  test("a Slack that asked to wait is not asked again by the same pass", async () => {
    const { world, deps, pass } = inThread();
    world.thread = { retryAfterSeconds: 30 };
    deps.store.due = async () => [world.routine, world.routine];
    await pass();
    expect(world.threadsAsked).toEqual([THREAD]);
  });

  test("the thread there: the run goes, and Slack is asked once for its scheduled time however often the pass runs; a routine made in a channel asks nothing", async () => {
    const { world, pass } = inThread();
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    await pass();
    await pass();
    expect(world.threadsAsked).toEqual([THREAD]);
    expect(world.runs).toMatchObject([{ state: "open", reason: null }]);

    const inChannel = stage();
    await inChannel.pass();
    await inChannel.pass();
    expect(inChannel.world.threadsAsked).toEqual([]);
  });

  test("a time already held for another reason does not ask Slack", async () => {
    const { world, pass } = inThread({ block: "budget_refused" });
    world.thread = "not_found";
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "budget_refused" },
    ]);
    expect(world.threadsAsked).toEqual([]);
  });

  test("a run that fails as place_unreachable after it opened hands the pause line the ended run, reason and all", async () => {
    const { world, pass } = inThread({
      routine: { consecutiveMisses: 2 },
      notice: "pending",
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    world.block = "place_unreachable";
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.routine.state).toBe("paused");
    expect(world.pausedReasons).toEqual(["place_unreachable"]);
    expect(world.pausedCauses).toEqual([undefined]);
  });

  test("the thread holds a session: the run adds one turn to it, keyed by the run and asked as the routine, and opens no session and no thread, however often the pass runs", async () => {
    const { world, pass } = inThread();
    const sessionId = held(world);

    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(await pass()).toEqual(NOTHING);

    const [run] = world.runs;
    expect(world.runs.length).toBe(1);
    expect(world.appended).toEqual([
      [sessionId, run?.id ?? "", INPUT(world.routine)],
    ]);
    expect(world.appendedBy[0]?.actor).toMatchObject({
      userId: null,
      routineId: world.routine.id,
      agentId: world.routine.agentId,
    });
    // What the session had spent before the run, and the turn the run made.
    expect(run).toMatchObject({
      state: "open",
      sessionId,
      sessionTokensAtStart: 4_200,
      turnSequence: 7,
      noticeTs: LINE,
    });
    expect(world.noticed).toEqual([`${run?.id} by Dana in ${PLACE.bindingId}`]);
    expect(world.topicsAsked).toEqual([THREAD]);
    expect(world.queued.map((queued) => queued.topicId)).toEqual([
      `topic of ${THREAD}`,
    ]);
    expect(world.tries).toMatchObject([
      { choice: { kind: "route", sessionId }, effect: "routed" },
    ]);
    expect(world.opened).toEqual([]);
    expect(world.reserved).toEqual([]);
    expect(world.links.length).toBe(1);
  });

  describe("the thread's work moved to a code channel", () => {
    const moved = (options: Parameters<typeof stage>[0] = {}) => {
      const s = inThread(options);
      const sessionId = held(s.world);
      Object.assign(s.world.links[0] as SessionLinkRecord, {
        channelId: "C0CODE",
        threadId: SLACK_CHANNEL_THREAD_TS,
      });
      return { ...s, sessionId };
    };

    test("the run goes to it with no one from outside there", async () => {
      const { world, pass, sessionId } = moved();
      expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
      expect(world.appended.map(([id]) => id)).toEqual([sessionId]);
      expect(world.judged).toEqual([world.links[0]?.id ?? ""]);
      expect(world.heldLines).toEqual([]);
    });

    test("a Slack that does not say who is there skips the run, and neither counts nor clears a miss", async () => {
      const { world, pass } = moved();
      const answers = [
        ["no", 1],
        ["unknown", 1],
        ["unknown", 1],
        ["unknown", 1],
        ["refused", 2],
      ] as const;
      for (const [index, [answer, misses]] of answers.entries()) {
        world.codeChannel = answer;
        world.nowMs = DUE + index * DAY;
        await pass();
        expect(world.routine).toMatchObject({
          state: "on",
          consecutiveMisses: misses,
        });
      }
      expect(world.runs.map(({ state, reason }) => [state, reason])).toEqual(
        answers.map(([answer]) =>
          answer === "unknown"
            ? ["skipped", "membership_unconfirmed"]
            : ["failed", "failed"],
        ),
      );
      expect(world.appended).toEqual([]);
      expect(world.heldLines.map(([, again]) => again)).toEqual(
        answers.map(() => true),
      );
    });

    test.each([["no"], ["refused"], [null]] as const)(
      "judged %p the run fails with one line in the thread, the routine stays on, and its next time asks anew",
      async (codeChannel) => {
        const { world, pass, sessionId } = moved();
        world.codeChannel = codeChannel;
        expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
        expect(await pass()).toEqual(NOTHING);
        const [run] = world.runs;
        expect(world.appended).toEqual([]);
        expect(run).toMatchObject({ state: "failed", reason: "failed" });
        expect(world.tries).toMatchObject([
          { effect: "refused", queued: false },
        ]);
        expect(world.heldLines).toEqual([[`${run?.id} under ${THREAD}`, true]]);
        expect(world.routine).toMatchObject({
          state: "on",
          consecutiveMisses: 1,
        });

        world.codeChannel = "yes";
        world.nowMs = DUE + DAY;
        expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
        expect(world.appended.map(([id]) => id)).toEqual([sessionId]);
        expect(world.routine.consecutiveMisses).toBe(1);
      },
    );

    test("the third miss in a row stops the routine as any does, and its line promises no other time", async () => {
      const { world, pass } = moved({ routine: { consecutiveMisses: 2 } });
      world.codeChannel = "no";
      await pass();
      expect(world.routine.state).toBe("paused");
      expect(world.heldLines.map(([, again]) => again)).toEqual([false]);
      expect(world.pausedLines).toHaveLength(1);
    });

    test("a routine with no time left promises no other", async () => {
      const { world, deps, pass } = moved();
      world.codeChannel = "no";
      const { claim } = deps.store;
      deps.store.claim = async (decide, only) => {
        const claimed = await claim(decide, only);
        world.routine.nextRunAt = null;
        return claimed;
      };
      await pass();
      expect(world.heldLines.map(([, again]) => again)).toEqual([false]);
    });
  });

  test("behind a person's turn in the routine's thread the run's try waits, and once a task that turn opened holds the thread the run hands its input to it", async () => {
    const { world, pass } = inThread();
    world.ahead = true;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.topicsAsked).toEqual([THREAD]);
    expect(world.tries).toMatchObject([{ state: "running", queued: true }]);
    expect(world.reserved).toEqual([]);

    const sessionId = held(world);
    world.ahead = false;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.tries).toMatchObject([
      {
        state: "decided",
        choice: { kind: "route", sessionId },
        effect: "routed",
      },
    ]);
    expect(world.appended.map(([id]) => id)).toEqual([sessionId]);
    expect(world.opened).toEqual([]);
  });

  test("the thread holds no session: the run takes the routine's thread's link, opened by its own line, and opens a session there as its first turn with nothing spent", async () => {
    const { world, pass } = inThread();
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(await pass()).toEqual(NOTHING);

    expect(world.reserved).toMatchObject([
      {
        surfaceRef: formatSurfaceRef("C0OPS", THREAD),
        channelId: "C0OPS",
        threadId: THREAD,
        openedByTs: LINE,
        surfaceBindingId: PLACE.bindingId,
        releaseId: PLACE.releaseId,
        createdBy: null,
      },
    ]);
    expect(world.opened.map(({ opening }) => opening)).toEqual([
      {
        message: INPUT(world.routine),
        title: "Monday pull requests",
        shareScope: undefined,
        parent: { conversationId: world.conversationId },
      } as ThreadOpening,
    ]);
    expect(world.appended).toEqual([]);
    expect(world.runs).toMatchObject([
      {
        state: "open",
        sessionId: world.links[0]?.sessionId ?? "",
        sessionTokensAtStart: 0,
        turnSequence: 1,
        noticeTs: LINE,
      },
    ]);
  });

  test("its next run adds a turn to the session its first run opened: one link, one session, a turn a run", async () => {
    const { world, pass } = inThread();
    await pass();
    const sessionId = world.links[0]?.sessionId ?? "";
    world.sessionTokens.set(sessionId, 900);
    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });

    world.nowMs = DUE + DAY;
    world.notice = { ts: "1792886400.000100" };
    world.turns = [];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.opened.length).toBe(1);
    expect(world.links.length).toBe(1);
    expect(world.reserved.length).toBe(1);
    expect(world.topicsAsked).toEqual([THREAD, THREAD]);
    expect(world.appended.map(([id, key]) => [id, key])).toEqual([
      [sessionId, world.runs[1]?.id ?? ""],
    ]);
    expect(world.runs[1]).toMatchObject({
      state: "open",
      sessionId,
      sessionTokensAtStart: 900,
      turnSequence: 7,
      noticeTs: "1792886400.000100",
    });
  });

  test("a pass that stopped after the turn was added, before the run noted it: the next adds it again with the same key, which makes no second turn", async () => {
    const { world, deps, pass } = inThread();
    const sessionId = held(world);
    const attach = deps.store.attachRunSession;
    const append = deps.threads.append;
    const keys: string[] = [];
    deps.threads.append = (caller, id, input) => {
      keys.push(input.idempotencyKey);
      return append(caller, id, input);
    };
    deps.store.attachRunSession = async () => {
      throw new Error("the pass died here");
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.runs[0]?.sessionId).toBeNull();

    deps.store.attachRunSession = attach;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    const runId = world.runs[0]?.id ?? "";
    expect(keys).toEqual([runId, runId]);
    expect(world.appended).toEqual([[sessionId, runId, INPUT(world.routine)]]);
    expect(world.runs[0]).toMatchObject({ sessionId, turnSequence: 7 });
  });

  test("the turn waits for the run's line to be posted in the thread", async () => {
    const { world, pass } = inThread({ notice: "pending" });
    held(world);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.tries).toEqual([]);
    expect(world.appended).toEqual([]);
    world.notice = { ts: LINE };
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.appended.length).toBe(1);
  });

  test("a message holds the thread and its session is not made yet: the run waits, then joins that session", async () => {
    const { world, pass } = inThread();
    const link = threadLink(world, "1792799999.000500", null);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs[0]?.state).toBe("open");
    expect(world.opened).toEqual([]);
    expect(world.appended).toEqual([]);

    link.sessionId = crypto.randomUUID();
    world.sessionTokens.set(link.sessionId, 55);
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.appended.map(([id]) => id)).toEqual([link.sessionId]);
    expect(world.runs[0]).toMatchObject({
      sessionId: link.sessionId,
      sessionTokensAtStart: 55,
    });
    expect(world.opened).toEqual([]);
    expect(world.dropped).toEqual([]);
  });

  test("a thread whose link was revoked after the run opened: the run is failed, with no turn and no session", async () => {
    const { world, pass } = inThread({ notice: "pending" });
    held(world);
    await pass();
    const [link] = world.links;
    if (link === undefined) throw new Error("fixture");
    link.revokedAt = new Date(world.nowMs);
    world.notice = { ts: LINE };
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.appended).toEqual([]);
    expect(world.opened).toEqual([]);
    expect(world.reserved).toEqual([]);
  });

  test("a turn the service refuses: the run is failed, the thread's link stays as it was, and it is not tried again", async () => {
    const { world, deps, pass } = inThread();
    held(world);
    let asked = 0;
    deps.threads.append = async () => {
      asked += 1;
      throw new SessionServiceError("NOT_FOUND", "no");
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.runs[0]?.state).toBe("failed");
    expect(world.dropped).toEqual([]);
    expect(world.links.length).toBe(1);
    expect(await pass()).toEqual(NOTHING);
    expect(asked).toBe(1);
  });

  test("a refusal of the turn that waiting may clear leaves the run open for the next pass", async () => {
    const { world, deps, pass } = inThread();
    const sessionId = held(world);
    const append = deps.threads.append;
    deps.threads.append = async () => {
      throw new SessionServiceError("BACKEND_UNAVAILABLE", "wait");
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.runs[0]?.state).toBe("open");
    deps.threads.append = append;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.appended.map(([id]) => id)).toEqual([sessionId]);
  });

  test("a thread whose session was stopped on a deleted message: the run opens another there", async () => {
    const { world, pass } = inThread();
    const stopped = held(world);
    world.sourceDeleted = true;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.appended).toEqual([]);
    expect(world.opened.map(({ link }) => link.threadId)).toEqual([THREAD]);
    expect(world.runs[0]?.sessionId).not.toBe(stopped);
  });

  test("a thread another session took while the stopped one was looked at: that session keeps it, and the run joins it", async () => {
    const { world, deps, pass } = inThread();
    const stopped = held(world);
    world.sourceDeleted = true;
    const joined = deps.store.joinedSession;
    let other = "";
    deps.store.joinedSession = async (sessionId) => {
      const found = await joined(sessionId);
      if (other === "") {
        world.links = [];
        other = held(world);
      }
      return found;
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(other).not.toBe(stopped);
    expect(world.links.map(({ sessionId }) => sessionId)).toEqual([other]);
    expect(world.appended.map(([id]) => id)).toEqual([other]);
  });

  test.each(["interrupted", "cancelled"] as const)(
    "a run whose turn is %s since a message it rests on was deleted is closed for that: it counts no miss, and its session is left",
    async (turn) => {
      const { world, pass } = inThread({ routine: { consecutiveMisses: 2 } });
      held(world);
      await pass();
      world.turns = [turn];
      world.sourceDeleted = true;
      expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
      expect(world.finishedFor).toEqual(["source_deleted"]);
      expect(world.sessionsEnded).toEqual([]);
      expect(world.routine).toMatchObject({
        state: "on",
        consecutiveMisses: 2,
      });
    },
  );

  test("a turn refused because a message its session rests on was deleted meanwhile counts no miss", async () => {
    const { world, deps, pass } = inThread();
    held(world);
    deps.threads.append = async () => {
      throw new SessionServiceError("SOURCE_DELETED", "gone");
    };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.finishedFor).toEqual(["source_deleted"]);
    expect(world.routine.consecutiveMisses).toBe(0);
  });

  test("a session that is gone when the run would join it fails the run", async () => {
    const { world, pass } = inThread();
    world.sessionTokens.delete(held(world));
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(world.appended).toEqual([]);
  });

  test("T7: the work in the thread stopped at its time: the time is recorded skipped for it, with no line, no try in the thread's line and no turn, and counts as a miss", async () => {
    const { world, pass } = inThread({ block: "thread_work_stopped" });
    held(world);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs.map((run) => [run.state, run.reason])).toEqual([
      ["skipped", "thread_work_stopped"],
    ]);
    expect(world.noticed).toEqual([]);
    expect(world.tries).toEqual([]);
    expect(world.topicsAsked).toEqual([]);
    expect(world.appended).toEqual([]);
    expect(world.routine.consecutiveMisses).toBe(1);
  });

  test("C7 in a thread: past its time a try the line ended leaves its grey line in the routine's thread, where its first line is", async () => {
    const { world, pass, lineEnds } = inThread();
    world.ahead = true;
    await pass();
    lineEnds();
    world.nowMs = DUE + ROUTINE_RUN_GRACE_MS;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.downLines).toEqual([`${world.runs[0]?.id} under ${THREAD}`]);
  });

  test("while its run's turn is not over the next time is skipped as previous_run_open, and once it is over the run ends though a person keeps the session", async () => {
    const { world, pass } = inThread();
    held(world);
    await pass();
    world.nowMs = DUE + DAY;
    world.turns = ["needs_input"];
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs.map((run) => [run.state, run.reason])).toEqual([
      ["open", null],
      ["skipped", "previous_run_open"],
    ]);
    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(world.appended.length).toBe(1);
  });

  test("a routine made in a channel still works under its own line, whatever thread another routine of the channel was made in", async () => {
    const { world, pass } = stage();
    held(world);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.topicsAsked).toEqual([LINE]);
    expect(world.appended).toEqual([]);
    expect(world.opened.map(({ link }) => link.threadId)).toEqual([LINE]);
    expect(world.links.map((link) => link.threadId)).toEqual([THREAD, LINE]);
  });
});

const SOURCES: NonNullable<RoutineRecord["sources"]> = [
  { id: "s-code", kind: "code", repositoryId: "werft" },
  { id: "s-past", kind: "past_tasks" },
];
const marked = (code: string | null): LookAroundSourceMark[] => [
  { sourceId: "s-code", kind: "code", mark: code },
  { sourceId: "s-past", kind: "past_tasks", mark: "2026-12-20" },
];
const lookAround = (open?: () => string) =>
  stage({
    routine: { kind: "look_around", sources: SOURCES },
    ...(open === undefined ? {} : { open }),
  });

describe("lookAroundRunInput", () => {
  test("the fixed first line, each place it watches, then the routine's words", () => {
    expect(
      lookAroundRunInput(
        {
          instructions: "Find what is worth a fix.",
          sources: [
            ...SOURCES,
            { id: "s-ci", kind: "ci", repositoryId: "werft" },
            { id: "s-issues", kind: "issues", repositoryId: "werft" },
            { id: "s-linear", kind: "connector", serverId: "linear" },
          ],
        },
        [{ reason: "unchanged", count: 2 }],
      ),
    ).toBe(
      [
        LOOK_AROUND_RUN_FIRST_LINE,
        "",
        "Places:",
        "- s-code: the code of repository werft",
        "- s-past: your own past tasks: read them with the find_work tool of the werft server, and propose nothing again that it says was not taken up",
        "- s-ci: the CI runs of repository werft",
        "- s-issues: the issues and pull requests of repository werft",
        "- s-linear: the workspace MCP server linear",
        "Read GitHub with `gh api repos/OWNER/REPO/...`, such as `gh api repos/OWNER/REPO/issues`: the `gh issue` and `gh pr` commands do not work in this turn. Run each `gh api` as a command of its own, with no `cd`, `echo` or pipe joined to it, and keep `--jq` simple: it may pick fields or build an array, but a command with an `@` in it, such as `@tsv`, is refused.",
        "Scheduled times that did not run since the last run: 2 (nothing it watches had changed: 2).",
        "",
        "Find what is worth a fix.",
      ].join("\n"),
    );
  });

  test("says how to read GitHub only when a repository is one of its places", () => {
    const input = (sources: LookAroundSource[]) =>
      lookAroundRunInput({ instructions: "look", sources }, []);
    for (const kind of ["code", "issues", "ci"] as const) {
      expect(input([{ id: "s", kind, repositoryId: "werft" }])).toContain(
        "gh api repos/",
      );
    }
    expect(
      input([
        { id: "s-past", kind: "past_tasks" },
        { id: "s-linear", kind: "connector", serverId: "linear" },
      ]),
    ).not.toContain("gh ");
  });
});

const channelRead = (
  over: Partial<LookAroundChannel> = {},
): LookAroundChannel => ({
  runId: "run",
  sourceId: "s-support",
  channelId: "C0SUPPORT",
  name: "support",
  state: "read",
  reason: null,
  attempt: 1,
  turnId: null,
  posts: 12,
  findings: [{ text: "The login page fails.", posts: ["1766000000.000100"] }],
  createdAt: DUE,
  changedAt: DUE,
  ...over,
});
const CHANNEL_SOURCE = {
  id: "s-support",
  kind: "channel",
  channelId: "C0SUPPORT",
} as const;

describe("runRoutinePass, a look-around routine that watches a channel", () => {
  const watching = (sources: RoutineRecord["sources"]) =>
    stage({ routine: { kind: "look_around", sources } });

  test("[보안] its session waits until the channel was read, and is given what was found with its posts' links, as material", async () => {
    const { world, pass } = watching([...SOURCES, CHANNEL_SOURCE]);
    world.watched = marked("abc");
    world.channels = null;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.created).toEqual([]);
    world.channels = [channelRead()];
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    const message = world.created[0]?.[1].body.message ?? "";
    expect(message).toContain(
      "- s-support: the Slack channel <#C0SUPPORT>, read for you",
    );
    expect(message).not.toContain("#support");
    expect(message).toContain(
      dataBlock(
        "The login page fails. (ts 1766000000.000100: https://slack.com/archives/C0SUPPORT/p1766000000000100)",
      ),
    );
  });

  test("[보안] its session is told who wrote what the channels' turns read, asked of Slack just before, and waits while Slack holds back", async () => {
    const { world, pass } = watching([...SOURCES, CHANNEL_SOURCE]);
    world.watched = marked("abc");
    world.channels = [channelRead()];
    world.read = {
      direct: [{ team_id: "T1", channel_id: "C0SUPPORT", ts: "1.000100" }],
      inherited: [],
    };
    world.standings = null;
    await pass();
    expect(world.created).toEqual([]);
    world.standings = [
      { kind: "slack_user", teamId: "T1", id: "U1", standing: "member" },
    ];
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.created[0]?.[1].readBefore).toEqual({
      sources: world.read,
      standings: world.standings,
      restsOn: {
        direct: [
          {
            team_id: PLACE.teamId,
            channel_id: "C0SUPPORT",
            ts: "1766000000.000100",
          },
        ],
        // Read there, and not what asked for the run.
        inherited: [
          {
            team_id: PLACE.teamId,
            channel_id: "C0SUPPORT",
            ts: "1766000000.000100",
          },
        ],
      },
    });
    expect(world.created[0]?.[1].body.message).not.toContain(
      SESSION_READ_TOO_MUCH,
    );
  });

  test("its session is told why its tools are off when more was read than a source set holds", async () => {
    const { world, pass } = watching([...SOURCES, CHANNEL_SOURCE]);
    world.watched = marked("abc");
    world.channels = [channelRead()];
    world.read = { direct: [], inherited: [], overflow: true };
    world.standings = [];
    await pass();
    expect(world.created[0]?.[1].body.message).toEndWith(
      `\n\n${SESSION_READ_TOO_MUCH}`,
    );
  });

  test("[보안] its session is given no finding past 255 posts, which leaves room for the reply that starts a task of it, and is told how many were left out", async () => {
    const { world, pass } = watching([
      ...SOURCES,
      CHANNEL_SOURCE,
      { ...CHANNEL_SOURCE, id: "s-news", channelId: "C0NEWS" },
    ]);
    world.watched = marked("abc");
    const found = (seconds: number, posts: number) => ({
      text: `finding ${seconds} of ${posts}.`,
      posts: Array.from(
        { length: posts },
        (_, at) => `${seconds}.${String(at).padStart(6, "0")}`,
      ),
    });
    world.channels = [
      channelRead({
        findings: [found(1766000001, 200), found(1766000002, 100)],
      }),
      channelRead({
        sourceId: "s-news",
        channelId: "C0NEWS",
        findings: [
          found(1766000003, 100),
          found(1766000004, 55),
          found(1766000005, 1),
        ],
      }),
    ];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    const input = world.created[0]?.[1];
    const lines = (input?.body.message ?? "").split("\n");
    const leftOut = (count: number) =>
      `Left out of what was found there, as a run rests on no more than 255 posts: ${count}.`;
    expect(
      lines.flatMap((line) => /finding (\d+) of/.exec(line)?.[1] ?? []),
    ).toEqual(["1766000001", "1766000004"]);
    expect(lines.filter((line) => line.startsWith("Left out"))).toEqual([
      leftOut(1),
      leftOut(2),
    ]);
    const { restsOn } = input?.readBefore as ReadBefore;
    expect(restsOn?.direct).toHaveLength(255);
    expect(world.logged).toContain(
      "Look-around findings left out: too many posts",
    );
  });

  test("[보안] when a post it was to rest on is deleted as it opens, the next pass opens it on what is left", async () => {
    const { world, pass } = watching([...SOURCES, CHANNEL_SOURCE]);
    world.watched = marked("abc");
    world.channels = [channelRead()];
    world.createRefusal = new SessionServiceError("SOURCE_DELETED", "gone");
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.runs).toMatchObject([{ state: "open" }]);
    world.createRefusal = null;
    world.channels = [channelRead({ findings: [] })];
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.created[0]?.[1].readBefore).toBeUndefined();
  });

  test("[보안] its session is closed to guests once it watches a channel other than its own, read or skipped, and not for its own alone", async () => {
    const closed = async (channels: LookAroundChannel[]) => {
      const { world, pass } = watching([...SOURCES, CHANNEL_SOURCE]);
      world.watched = marked("abc");
      world.channels = channels;
      await pass();
      return world.created[0]?.[1].closedToGuests;
    };
    const own = channelRead({ channelId: "C0OPS" });
    expect(await closed([])).toBeUndefined();
    expect(await closed([own])).toBeUndefined();
    // With the channels it is told of: those that were read.
    expect(await closed([own, channelRead()])).toEqual({
      channels: ["C0OPS", "C0SUPPORT"],
    });
    expect(
      await closed([channelRead({ state: "skipped", findings: [] })]),
    ).toEqual({ channels: [] });
  });

  test("a channel skipped is told by its id with why, and keeps the rest from nothing", async () => {
    const { world, pass } = watching([...SOURCES, CHANNEL_SOURCE]);
    world.watched = marked("abc");
    world.channels = [
      channelRead({
        state: "skipped",
        reason: "external_shared",
        findings: [],
      }),
    ];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.created[0]?.[1].body.message).toContain(
      "the Slack channel <#C0SUPPORT>, not read this time: another organization shares it",
    );
  });

  test("with channels alone to look at: one that found nothing ends with no session, and one that read none fails as unreadable", async () => {
    const quiet = watching([CHANNEL_SOURCE]);
    quiet.world.watched = [];
    quiet.world.channels = [channelRead({ findings: [] })];
    expect(await quiet.pass()).toEqual({ ...NOTHING, opened: 1, ended: 1 });
    expect(quiet.world.runs).toMatchObject([{ state: "ended", reason: null }]);
    expect(quiet.world.created).toEqual([]);

    const shut = watching([CHANNEL_SOURCE]);
    shut.world.watched = [];
    shut.world.channels = [
      channelRead({ state: "skipped", reason: "channel_off", findings: [] }),
    ];
    expect(await shut.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(shut.world.runs).toMatchObject([
      { state: "failed", reason: "source_unreadable" },
    ]);
    expect(shut.world.created).toEqual([]);
  });

  test("with channels alone to look at, one that found something opens its session", async () => {
    const { world, pass } = watching([CHANNEL_SOURCE]);
    world.watched = [];
    world.channels = [channelRead()];
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
  });
});

describe("[보안] runRoutinePass, a run that says nothing in its channel", () => {
  const quiet = (threadTs: string | null = null) =>
    stage({
      routine: { threadTs, closedToGuests: true },
      place: { quiet: true },
    });

  test.each([null, THREAD])(
    "opens a session of its own keyed by the run, with no line and no thread: made in %p",
    async (threadTs) => {
      const { world, pass } = quiet(threadTs);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
      const said = [world.noticed, world.queued, world.reserved, world.opened];
      expect(said).toEqual([[], [], [], []]);
      const [caller, input] = world.created[0] ?? [];
      expect({ ...caller, requestId: "" }).toEqual({
        ...routineRunCaller(world.routine, PLACE, ""),
      });
      expect(input).toEqual({
        idempotencyKey: world.runs[0]?.id as string,
        body: {
          agent_release_id: PLACE.releaseId,
          message: routineRunInput(world.routine.instructions, [], true),
          title: world.routine.name,
        },
        parentConversationId: world.conversationId as never,
      });
      expect(input?.body.message).toStartWith(QUIET_ROUTINE_RUN_FIRST_LINE);
      expect(world.runs).toMatchObject([{ noticeTs: null, turnSequence: 1 }]);
      world.turns = ["completed"];
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    },
  );

  test("whose pass stopped before the run noted its session has that one alone, whatever was saved since", async () => {
    const { world, deps, pass } = quiet();
    const attach = deps.store.attachRunSession;
    deps.store.attachRunSession = async () => {
      throw new Error("the pass died here");
    };
    await pass();
    const [made] = [...world.createdUnder.values()];
    deps.store.attachRunSession = attach;
    world.routine.instructions = "Look at the failing builds instead.";
    world.routine.revision += 1;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.created.length).toBe(1);
    expect(world.runs).toMatchObject([
      { state: "open", sessionId: made?.sessionId, turnSequence: 1 },
    ]);
  });

  test("too late to start is skipped as the server's down time, with no line", async () => {
    const { world, pass } = quiet();
    world.createRefusal = new SessionServiceError("BACKEND_UNAVAILABLE", "x");
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    world.nowMs += ROUTINE_RUN_GRACE_MS;
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([{ reason: "server_down" }]);
    expect(world.downLines).toEqual([]);
  });

  test("leaves the line of a thread its run waited in", async () => {
    const { world, deps, pass } = stage({ routine: { closedToGuests: true } });
    world.ahead = true;
    await pass();
    expect(world.tries).toMatchObject([{ state: "running" }]);
    const { placeOf } = deps;
    deps.placeOf = async (routine) => {
      const at = await placeOf(routine);
      return at.block === null
        ? { block: null, place: { ...at.place, quiet: true } }
        : at;
    };
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.tries).toMatchObject([
      { state: "no_decision", endReason: "stale" },
    ]);
  });
});

describe("runRoutinePass, a look-around routine", () => {
  test.each([
    ["nothing changed", () => {}],
    [
      "its instructions were saved",
      ({ routine }) => {
        routine.instructions = "Look at the failing builds instead.";
        routine.revision += 1;
      },
    ],
    [
      "it was paused",
      ({ routine }) => {
        routine.state = "paused";
      },
    ],
    [
      "its place was lost",
      (world) => {
        world.block = "place_unreachable";
      },
    ],
  ] as [string, (world: ReturnType<typeof stage>["world"]) => void][])(
    "a pass that stopped after its session opened, before the run noted it, and then %s: the next notes that session and opens no other",
    async (_, meanwhile) => {
      const { world, deps, pass } = lookAround();
      world.watched = marked("abc");
      const attach = deps.store.attachRunSession;
      deps.store.attachRunSession = async () => {
        throw new Error("the pass died here");
      };
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      expect(world.runs[0]?.sessionId).toBeNull();
      const [made] = [...world.createdUnder.values()];

      deps.store.attachRunSession = attach;
      meanwhile(world);
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect(world.created.length).toBe(1);
      expect(world.runs).toMatchObject([
        { state: "open", sessionId: made?.sessionId, turnSequence: 1 },
      ]);
    },
  );

  test("each pass first asks for what look-around runs proposed and the overnight digests to be posted, as many as its limit; one that fails to post leaves the runs to go on", async () => {
    const { world, pass } = lookAround();
    world.watched = marked(null);
    world.postFails = true;
    world.judgeFails = true;
    expect(await pass(7)).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.postsAsked).toEqual([7]);
    expect(world.judgesAsked).toEqual([7]);
    world.postFails = false;
    await pass(3);
    expect(world.postsAsked).toEqual([7, 3]);
    expect(world.digestsAsked).toEqual([7, 3]);
  });

  test("in a private channel its run's session is the channel's members'", async () => {
    const { world, pass } = stage({
      routine: { kind: "look_around", sources: SOURCES },
      place: { channelKind: "private_channel" },
    });
    world.watched = marked(null);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.created[0]?.[1]).toMatchObject({
      shareScope: "private_channel",
    });
  });

  test("its run opens a session of its own keyed by the run, as its routine and under the channel's conversation, posts no line, and keeps the marks it read", async () => {
    const { world, pass } = lookAround();
    world.watched = marked("abc");
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    const [run] = world.runs;
    expect(world.noticed).toEqual([]);
    expect(world.reserved).toEqual([]);
    expect(world.queued).toEqual([]);
    expect(world.keptMarks).toEqual([
      [
        { sourceId: "s-code", mark: "abc" },
        { sourceId: "s-past", mark: "2026-12-20" },
        { sourceId: "routine", mark: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ],
    ]);
    expect(world.created.length).toBe(1);
    const [caller, input] = world.created[0] ?? [];
    expect({ ...caller, requestId: "" }).toEqual({
      ...routineRunCaller(world.routine, PLACE, ""),
    });
    expect(input).toMatchObject({
      idempotencyKey: run?.id,
      body: { agent_release_id: PLACE.releaseId, title: world.routine.name },
      parentConversationId: world.conversationId,
    });
    expect(input?.body.message).toStartWith(LOOK_AROUND_RUN_FIRST_LINE);
    expect(world.runs).toMatchObject([
      { state: "open", noticeTs: null, turnSequence: 1 },
    ]);
    expect(world.runs[0]?.sessionId).not.toBeNull();

    expect(await pass()).toEqual(NOTHING);
    world.turns = ["completed"];
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(world.created.length).toBe(1);
  });

  test("the first time after its instructions or its places were saved as others opens a run though no place changed; its name or its times saved as others opens none", async () => {
    const { world, pass } = lookAround();
    world.watched = marked("abc");
    await pass();
    world.turns = ["completed"];
    await pass();
    let day = 0;
    const next = () => {
      world.lastMarks = world.keptMarks.filter((marks) => marks).at(-1) ?? null;
      day += 1;
      world.nowMs = DUE + day * DAY;
      return pass();
    };
    const skips = { ...NOTHING, skipped: 1 };
    expect(await next()).toEqual(skips);
    Object.assign(world.routine, {
      name: "another name",
      schedule: { kind: "daily", time: parseRoutineLocalTime("08:59") },
    });
    expect(await next()).toEqual(skips);
    for (const saved of [
      { instructions: "Look for flaky tests alone" },
      { sources: [...(world.routine.sources ?? [])].slice(0, 1) },
    ]) {
      Object.assign(world.routine, saved);
      expect(await next()).toMatchObject({ opened: 1, skipped: 0 });
      await pass();
      expect(await next()).toEqual(skips);
    }
  });

  test("when every place shows the marks of its last run that went through, no run opens and no miss is counted; a changed mark opens one", async () => {
    const { world, pass } = lookAround();
    world.lastMarks = [
      { sourceId: "s-code", mark: "abc" },
      { sourceId: "s-past", mark: "2026-12-20" },
      lookAroundRoutineMark(world.routine),
    ];
    world.watched = marked("abc");
    for (const day of [0, 1, 2, 3]) {
      world.nowMs = DUE + day * DAY;
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    }
    expect(world.runs.map((run) => run.reason)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
      "unchanged",
    ]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 0 });
    expect(world.keptMarks).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(world.created).toEqual([]);

    world.watched = marked("def");
    world.nowMs = DUE + 4 * DAY;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
  });

  test("with no place chosen yet, a time passes with no session, no miss and no place asked about; the first time after one is chosen opens a run", async () => {
    const { world, pass } = lookAround();
    Object.assign(world.routine, { sources: [] });
    world.watched = { unreadable: ["never asked"] };
    for (const day of [0, 1, 2, 3]) {
      world.nowMs = DUE + day * DAY;
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    }
    expect(world.keptMarks).toEqual([[], [], [], []]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 0 });
    expect(world.created).toEqual([]);

    Object.assign(world.routine, { sources: [CHANNEL_SOURCE] });
    world.watched = [];
    world.channels = [channelRead()];
    world.nowMs = DUE + 4 * DAY;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.created[0]?.[1].body.message).toContain(
      "the Slack channel <#C0SUPPORT>, read for you",
    );
  });

  test("a place with no mark now opens the run whatever the last run read", async () => {
    const { world, pass } = lookAround();
    world.lastMarks = [
      { sourceId: "s-code", mark: "abc" },
      { sourceId: "s-past", mark: "2026-12-20" },
    ];
    world.watched = marked(null);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
  });

  test("a run that opened, then at its start cannot be told who shares its channel, is skipped for it, not failed: no session, no miss, and the next time opens one", async () => {
    let down = true;
    const { world, pass } = lookAround(() => {
      if (down) throw new SessionServiceError("BACKEND_UNAVAILABLE", "wait");
      return crypto.randomUUID();
    });
    world.watched = marked("abc");
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    down = false;
    world.block = "sharing_unconfirmed";
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(world.runs).toMatchObject([
      { state: "skipped", reason: "sharing_unconfirmed", missedCount: 0 },
    ]);
    expect(world.created).toEqual([]);
    expect(world.routine).toMatchObject({ state: "on", consecutiveMisses: 0 });

    world.block = null;
    world.nowMs = DUE + DAY;
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
  });

  test("a place it may no longer read skips the time as source_unreadable, a miss: three in a row pause it", async () => {
    const { world, pass } = lookAround();
    world.watched = { unreadable: ["s1"] };
    for (const day of [0, 1, 2]) {
      world.nowMs = DUE + day * DAY;
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    }
    expect(world.runs.map((run) => run.reason)).toEqual([
      "source_unreadable",
      "source_unreadable",
      "source_unreadable",
    ]);
    expect(world.routine).toMatchObject({
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    expect(world.pausedReasons).toEqual(["source_unreadable"]);
    expect(world.created).toEqual([]);
  });

  test("a run whose session waits for a person's answer is closed as awaited_input and counts a miss", async () => {
    const { world, pass } = lookAround();
    world.watched = marked("abc");
    await pass();
    world.turns = ["needs_input"];
    expect(await pass()).toEqual(NOTHING);
    world.awaitsInput = true;
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.runs).toMatchObject([
      { state: "failed", reason: "awaited_input" },
    ]);
    expect(world.routine.consecutiveMisses).toBe(1);
    expect(await pass()).toEqual(NOTHING);
  });

  test.each([
    ["is queued", ["queued"]],
    ["ended with an outcome not known", ["outcome_unknown"]],
    ["was cut off", ["interrupted"]],
  ] as const)(
    "a run whose turn %s when a message it rests on is deleted is closed for that, counts no miss, and the next time opens",
    async (_what, turns) => {
      const { world, pass } = lookAround();
      world.routine.consecutiveMisses = 2;
      world.watched = marked("abc");
      await pass();
      const sessionId = world.runs[0]?.sessionId as string;
      world.turns = [...turns];
      world.sourceDeleted = true;
      expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
      expect(world.finishedFor).toEqual(["source_deleted"]);
      expect(world.sessionsEnded).toEqual([sessionId]);
      expect(world.routine).toMatchObject({
        state: "on",
        consecutiveMisses: 2,
      });
      world.sourceDeleted = false;
      world.watched = marked("def");
      world.nowMs = DUE + DAY;
      expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    },
  );

  test.each([["running"], ["needs_input"]] as const)(
    "a run whose turn is %s when a message it rests on is deleted is closed for that once the turn is over, and counts no miss",
    async (turn) => {
      const { world, pass } = lookAround();
      world.watched = marked("abc");
      await pass();
      world.turns = [turn];
      world.awaitsInput = turn === "needs_input";
      world.sourceDeleted = true;
      expect(await pass()).toEqual(NOTHING);
      expect(world.runs).toMatchObject([{ state: "open" }]);
      world.turns = ["interrupted"];
      world.awaitsInput = false;
      expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
      expect(world.finishedFor).toEqual(["source_deleted"]);
      expect(world.sessionsEnded).toEqual([world.runs[0]?.sessionId ?? ""]);
      expect(world.routine.consecutiveMisses).toBe(0);
    },
  );

  test("a run whose turn came through before a message it rests on was deleted ended, as any run", async () => {
    const { world, pass } = lookAround();
    world.watched = marked("abc");
    await pass();
    world.turns = ["completed"];
    world.sourceDeleted = true;
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(world.sessionsEnded).toEqual([]);
  });

  test("a run closed for a deleted message whose session could not be ended stays open, and the next pass does both", async () => {
    const { world, pass } = lookAround();
    world.watched = marked("abc");
    await pass();
    world.turns = ["queued"];
    world.sourceDeleted = true;
    world.endFails = true;
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs).toMatchObject([{ state: "open" }]);
    world.endFails = false;
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.sessionsEnded).toEqual([world.runs[0]?.sessionId ?? ""]);
  });

  test("a task routine's run reads no marks and its session waiting on a person stays open", async () => {
    const { world, pass } = stage();
    world.watched = { unreadable: ["s1"] };
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(world.keptMarks).toEqual([undefined]);
    expect(world.created).toEqual([]);
    world.turns = ["needs_input"];
    world.awaitsInput = true;
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs[0]?.state).toBe("open");
  });

  test("a session the service refuses fails the run, for its budget as budget_refused; one waiting may clear is opened by the next pass under the same key", async () => {
    const refused = lookAround(() => {
      throw new SessionServiceError("BUDGET_EXCEEDED", "spent");
    });
    refused.world.watched = marked("abc");
    expect(await refused.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(refused.world.runs).toMatchObject([
      { state: "failed", reason: "budget_refused" },
    ]);
    expect(refused.world.budgetLines).toHaveLength(1);

    let down = true;
    const { world, pass } = lookAround(() => {
      if (down) throw new SessionServiceError("BACKEND_UNAVAILABLE", "wait");
      return crypto.randomUUID();
    });
    world.watched = marked("abc");
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(world.runs[0]?.state).toBe("open");
    down = false;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.created.map(([, input]) => input.idempotencyKey)).toEqual([
      world.runs[0]?.id ?? "",
    ]);
  });
});
