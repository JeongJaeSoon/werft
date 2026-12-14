import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SURFACE_CEILING,
  formatSurfaceRef,
  type RoutineSkipReason,
  type TurnStatus,
} from "@werft-ai/contracts";
import { type Caller, SessionServiceError } from "../access-control/index.ts";
import type { ThreadOpening } from "../conversations/index.ts";
import type {
  SessionLinkRecord,
  SessionLinkReservation,
} from "../surface/ports/session-link-store.ts";
import type {
  OpenRoutineRun,
  RoutineRecord,
  RoutineRunRecord,
} from "./ports/routine-store.ts";
import {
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
  runRoutinePass,
} from "./routine-pass.ts";
import {
  parseRoutineLocalTime,
  parseRoutineTimeZone,
} from "./routine-schedule.ts";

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
    schedule: { kind: "daily", time },
    timeZone,
    installationId: crypto.randomUUID(),
    channelId: "C0OPS",
    threadTs: null,
    runTokenMax: null,
    state: "on",
    pausedReason: null,
    nextRunAt: DUE,
    consecutiveMisses: 0,
    createdAt: DUE - DAY,
    deletedAt: null,
    ...overrides,
  };
}

const BLOCKS: RoutineRunBlock[] = [
  "agent_stopped",
  "no_agent_admin",
  "place_unreachable",
  "budget_refused",
];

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

  test("a time that came, with nothing in the way, starts its run and counts no miss", () => {
    expect(decide(0, null)).toEqual({
      start: DUE,
      skipped: null,
      nextRunAt: DUE + DAY,
      countsAsMiss: false,
    });
  });

  test("a run starts up to ten minutes late; a millisecond later the server was down", () => {
    expect(ROUTINE_RUN_GRACE_MS).toBe(600_000);
    expect(decide(ROUTINE_RUN_GRACE_MS, null).start).toBe(DUE);
    expect(decide(ROUTINE_RUN_GRACE_MS + 1, null)).toEqual({
      start: null,
      skipped: { at: DUE, reason: "server_down", count: 1 },
      nextRunAt: DUE + DAY,
      countsAsMiss: false,
    });
  });

  test.each(BLOCKS)(
    "%s: no run starts, the time is skipped for it once, and it counts as a miss",
    (block) => {
      expect(decide(0, block)).toEqual({
        start: null,
        skipped: { at: DUE, reason: block, count: 1 },
        nextRunAt: DUE + DAY,
        countsAsMiss: true,
      });
    },
  );

  test("a Slack that could not say who is in the channel: no run starts, the time is skipped for it once, and it does not count as a miss", () => {
    expect(decide(0, "membership_unconfirmed")).toEqual({
      start: null,
      skipped: { at: DUE, reason: "membership_unconfirmed", count: 1 },
      nextRunAt: DUE + DAY,
      countsAsMiss: false,
    });
  });

  test("a down server and an open run before it are told before what is in the way", () => {
    expect(decide(2 * DAY, "agent_stopped").skipped).toEqual({
      at: DUE,
      reason: "server_down",
      count: 3,
    });
    expect(decide(2 * DAY, "agent_stopped").countsAsMiss).toBe(false);
    expect(decide(0, "budget_refused", true)).toEqual({
      start: null,
      skipped: { at: DUE, reason: "previous_run_open", count: 1 },
      nextRunAt: DUE + DAY,
      countsAsMiss: true,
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
      "thread_work_stopped",
      "budget_refused",
    ];
    const text = routineRunInput(
      "x",
      reasons.map((reason) => ({ reason, count: 1 })),
    );
    expect(text).toContain(`since the last run: ${reasons.length} (`);
    expect(text.split(": 1").length - 1).toBe(reasons.length);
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
  const world = {
    routine,
    conversationId: crypto.randomUUID(),
    conversationsAsked: [] as unknown[],
    nowMs: DUE,
    block: options.block ?? null,
    notice: options.notice ?? ({ ts: "1792800000.000100" } as RoutineRunNotice),
    runs: [] as RoutineRunRecord[],
    turns: [] as TurnStatus[],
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
        const at = decision.start ?? decision.skipped?.at ?? null;
        let run: RoutineRunRecord | null = null;
        if (at !== null && !world.runs.some((r) => r.scheduledAt === at)) {
          run = {
            id: crypto.randomUUID(),
            routineId: routine.id,
            scheduledAt: at,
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
        if (run?.state === "skipped" && decision.countsAsMiss) {
          routine.consecutiveMisses += 1;
        }
        return { routine: { ...routine }, run };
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
      attachRunSession: async (runId, session) => {
        const run = world.runs.find((r) => r.id === runId);
        if (run === undefined || run.state !== "open") throw new Error("run");
        Object.assign(run, session);
        return { ...run };
      },
      finishRun: async (runId, state) => {
        const run = world.runs.find((r) => r.id === runId);
        if (run === undefined || run.state !== "open") throw new Error("run");
        run.state = state;
        run.endedAt = world.nowMs;
        return { ...run };
      },
    },
    placeOf: async () =>
      world.block === null
        ? { block: null, place: { ...PLACE, ...options.place } }
        : { block: world.block },
    notice: async ({ run, createdByName }, place) => {
      world.noticed.push(`${run.id} by ${createdByName} in ${place.bindingId}`);
      return world.notice;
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
    logger: { info: () => {}, warn: () => {} },
  };
  const pass = (limit = 10) =>
    runRoutinePass(deps, { limit, deadline: Date.now() + 60_000 });
  return { world, deps, pass };
}

const NOTHING = { opened: 0, skipped: 0, started: 0, ended: 0, failed: 0 };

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
    expect(world.conversationsAsked).toEqual([
      {
        place: { dm: false, personUserId: null, channelId: "C0OPS" },
        teamId: "T0ACME",
        workspaceId: world.routine.workspaceId,
        agentId: world.routine.agentId,
      },
    ]);
    expect(world.routine.nextRunAt).toBe(DUE + DAY);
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

  test("a Slack that could not say who is in the channel, at its time: the time is recorded skipped for it, with no line and no session, and the misses before it stay as they were", async () => {
    for (const before of [0, 2]) {
      const { world, pass } = stage({
        block: "membership_unconfirmed",
        routine: { consecutiveMisses: before },
      });
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(world.runs.map((run) => [run.state, run.reason])).toEqual([
        ["skipped", "membership_unconfirmed"],
      ]);
      expect(world.noticed).toEqual([]);
      expect(world.opened).toEqual([]);
      expect(world.routine.consecutiveMisses).toBe(before);
    }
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

  test("a run whose turn failed is recorded failed", async () => {
    const { world, pass } = stage();
    await pass();
    world.turns = ["failed"];
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(world.runs[0]?.state).toBe("failed");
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
    expect(world.runs[0]?.state).toBe("failed");
    expect(world.dropped.length).toBe(1);
    expect(world.links).toEqual([]);
    expect(await pass()).toEqual(NOTHING);
    expect(world.opened.length).toBe(1);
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

  test("a line that never arrives, or a thread a message took first, fails the run", async () => {
    const lost = stage({ notice: "lost" });
    expect(await lost.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(lost.world.opened).toEqual([]);

    const taken = stage();
    taken.world.links.push({
      id: crypto.randomUUID(),
      workspaceId: taken.world.routine.workspaceId,
      installationId: taken.world.routine.installationId,
      surfaceBindingId: PLACE.bindingId,
      surfaceRef: formatSurfaceRef("C0OPS", "1792800000.000100"),
      channelId: "C0OPS",
      threadId: "1792800000.000100",
      openedByTs: "1792800000.000300",
      agentId: taken.world.routine.agentId,
      releaseId: PLACE.releaseId,
      sessionId: null,
      createdBy: crypto.randomUUID(),
      revokedAt: null,
    });
    expect(await taken.pass()).toEqual({ ...NOTHING, opened: 1, failed: 1 });
    expect(taken.world.opened).toEqual([]);
    expect(taken.world.dropped).toEqual([]);
  });

  test("a routine stopped, or in the way, after its run opened and before its session: the run is failed with no session", async () => {
    const stopped = stage({ notice: "pending" });
    await stopped.pass();
    stopped.world.routine.state = "paused";
    stopped.world.notice = { ts: "1792800000.000100" };
    expect(await stopped.pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(stopped.world.opened).toEqual([]);

    const blocked = stage({ notice: "pending" });
    await blocked.pass();
    blocked.world.block = "agent_stopped";
    blocked.world.notice = { ts: "1792800000.000100" };
    expect(await blocked.pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(blocked.world.opened).toEqual([]);
    expect(blocked.world.noticed.length).toBe(1);
  });

  test("a run opened before Slack stopped saying who is in the channel waits open, not failed, and starts once Slack answers", async () => {
    const { world, pass } = stage({ notice: "pending" });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    world.block = "membership_unconfirmed";
    world.notice = { ts: "1792800000.000100" };
    expect(await pass()).toEqual(NOTHING);
    expect(world.runs.map((run) => run.state)).toEqual(["open"]);
    expect(world.opened).toEqual([]);

    world.block = null;
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(world.opened.length).toBe(1);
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
