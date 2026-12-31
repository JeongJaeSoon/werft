import { describe, expect, test } from "bun:test";
import type { LookAroundProposalStanding } from "./look-around-rules.ts";
import { stopIgnoredLookArounds } from "./look-around-stop.ts";
import type { LookAroundStandings } from "./ports/look-around-stop-store.ts";
import type { RoutineRecord, RoutineRunRecord } from "./ports/routine-store.ts";
import {
  parseRoutineLocalTime,
  parseRoutineTimeZone,
} from "./routine-schedule.ts";

const AT = Date.parse("2026-12-14T00:00:00Z");

function routineOf(): RoutineRecord {
  const time = parseRoutineLocalTime("09:00");
  const timeZone = parseRoutineTimeZone("Asia/Seoul");
  if (time === null || timeZone === null) throw new Error("fixture");
  return {
    id: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    createdByUserId: crypto.randomUUID(),
    name: "Look around",
    instructions: "Look around the repository.",
    writtenByUserId: null,
    hiddenFromWriter: false,
    namedByUserId: null,
    nameHiddenFromWriter: false,
    foundBySearch: null,
    schedule: { kind: "daily", time },
    timeZone,
    installationId: crypto.randomUUID(),
    channelId: "C0OPS",
    threadTs: null,
    runTokenMax: null,
    kind: "look_around",
    sources: null,
    updatesRepositoryId: null,
    includesDependabotAlerts: false,
    closedToGuests: false,
    state: "on",
    pausedReason: null,
    nextRunAt: AT,
    consecutiveMisses: 0,
    makerChecked: true,
    revision: 0,
    createdAt: AT,
    deletedAt: null,
  };
}

const runOf = (routineId: string, i: number): RoutineRunRecord => ({
  id: crypto.randomUUID(),
  routineId,
  scheduledAt: AT + i,
  manual: false,
  state: "ended",
  reason: null,
  missedCount: 0,
  noticeTs: null,
  sessionId: null,
  turnSequence: null,
  sessionTokensAtStart: null,
  sessionTokensAtEnd: null,
  endedAt: null,
});

function fixture(
  runs: LookAroundProposalStanding[][],
  options: { resumedAt?: number | null; moved?: boolean } = {},
) {
  const routine = routineOf();
  const standing: LookAroundStandings = {
    routine,
    resumedAt: options.resumedAt ?? null,
    runs: runs.map((standings, i) => ({
      run: runOf(routine.id, i),
      standings,
    })),
  };
  const asked: string[] = [];
  const pauses: [string, number | null][] = [];
  const told: [string, string, string][] = [];
  const logged: unknown[] = [];
  const deps = {
    store: {
      standingsOfRun: async (runId: string) => {
        asked.push(runId);
        return standing.runs.some((r) => r.run.id === runId) ? standing : null;
      },
      pauseIgnored: async (routineId: string, resumedAt: number | null) => {
        pauses.push([routineId, resumedAt]);
        return options.moved === true
          ? null
          : {
              ...routine,
              state: "paused" as const,
              pausedReason: "ignored" as const,
            };
      },
    },
    paused: async (r: RoutineRecord, run: RoutineRunRecord, cause: string) => {
      told.push([r.id, run.id, cause]);
    },
    logger: { info: (_m: string, f?: unknown) => logged.push(f) },
  };
  const runIds = standing.runs.map((r) => r.run.id);
  return { routine, runIds, deps, asked, pauses, told, logged };
}

describe("stopIgnoredLookArounds", () => {
  test("three ignored runs in a row pause the routine as ignored, guarded by when it last came on, and tell once under the latest run", async () => {
    const f = fixture([["ignored"], ["ignored", "withdrawn"], ["ignored"]], {
      resumedAt: AT - 1,
    });
    await stopIgnoredLookArounds(f.deps, [f.runIds[2] as string]);
    expect(f.pauses).toEqual([[f.routine.id, AT - 1]]);
    expect(f.told).toEqual([[f.routine.id, f.runIds[2] as string, "ignored"]]);
    expect(f.logged).toEqual([
      { routine_id: f.routine.id, run_id: f.runIds[2] },
    ]);
  });

  test.each([
    ["two ignored", [["ignored"], ["ignored"]]],
    ["an answer between", [["ignored"], ["started"], ["ignored"], ["ignored"]]],
    [
      "the oldest still open",
      [["open"], ["ignored"], ["ignored"], ["ignored"]],
    ],
    [
      "one started among them",
      [["ignored"], ["ignored"], ["ignored", "started"]],
    ],
  ] as [string, LookAroundProposalStanding[][]][])(
    "%s: nothing is paused or told",
    async (_name, runs) => {
      const f = fixture(runs);
      await stopIgnoredLookArounds(f.deps, f.runIds);
      expect(f.pauses).toEqual([]);
      expect(f.told).toEqual([]);
    },
  );

  test("runs with nothing to count neither count nor clear the streak", async () => {
    const f = fixture([
      ["ignored"],
      [],
      ["ignored"],
      ["withdrawn"],
      ["ignored"],
    ]);
    await stopIgnoredLookArounds(f.deps, [f.runIds[4] as string]);
    expect(f.pauses).toHaveLength(1);
  });

  test("one routine named by several runs is judged once", async () => {
    const f = fixture([["ignored"], ["ignored"], ["ignored"]]);
    await stopIgnoredLookArounds(f.deps, [...f.runIds, f.runIds[0] as string]);
    expect(f.asked).toEqual(f.runIds);
    expect(f.pauses).toHaveLength(1);
    expect(f.told).toHaveLength(1);
  });

  test("a routine that moved before the pause (turned back on, paused, gone) is told nothing", async () => {
    const f = fixture([["ignored"], ["ignored"], ["ignored"]], { moved: true });
    await stopIgnoredLookArounds(f.deps, f.runIds);
    expect(f.pauses).toHaveLength(1);
    expect(f.told).toEqual([]);
    expect(f.logged).toEqual([]);
  });

  test("a run whose routine is not an on look-around is passed over", async () => {
    const f = fixture([["ignored"], ["ignored"], ["ignored"]]);
    await stopIgnoredLookArounds(f.deps, [crypto.randomUUID()]);
    expect(f.pauses).toEqual([]);
  });
});
