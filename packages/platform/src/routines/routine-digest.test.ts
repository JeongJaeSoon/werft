import { describe, expect, test } from "bun:test";
import {
  firstSentence,
  type RoutineDigestRun,
  routineDigestDue,
  routineDigestOf,
  workLeftUndone,
} from "./routine-digest.ts";

const NEVER = new Date(0);
const night = { startsAt: "20:00", endsAt: "09:00", timeZone: "Asia/Seoul" };
/** The clock in Seoul on 2026-12-28, or a day after it. */
const seoul = (time: string, day = 28) =>
  new Date(`2026-12-${day}T${time}:00+09:00`);

describe("routineDigestDue", () => {
  test("the hours are owed a digest from their end until noon, once", () => {
    const owed = { start: seoul("20:00", 27), end: seoul("09:00") };
    const due = (now: Date, handledAt = NEVER) =>
      routineDigestDue(night, handledAt, now);
    expect(due(seoul("09:00"))).toEqual({ ...owed, day: "2026-12-28" });
    expect(due(seoul("12:00"))).toEqual({ ...owed, day: "2026-12-28" });
    expect(due(seoul("08:59"))).toBeNull();
    expect(due(seoul("12:01"))).toBeNull();
    expect(due(seoul("23:00"))).toBeNull();
    // Dealt with, or the setting saved after they ended.
    expect(due(seoul("10:00"), seoul("09:00"))).toBeNull();
    expect(due(seoul("10:00"), seoul("08:59"))).not.toBeNull();
  });

  test("hours that end past noon are owed one for three hours, past midnight too", () => {
    const due = (endsAt: string, now: Date) =>
      routineDigestDue({ ...night, startsAt: "10:00", endsAt }, NEVER, now);
    expect(due("18:00", seoul("21:00"))).toEqual({
      start: seoul("10:00"),
      end: seoul("18:00"),
      day: "2026-12-28",
    });
    expect(due("18:00", seoul("21:01"))).toBeNull();
    expect(due("23:00", seoul("01:00", 29))).toEqual({
      start: seoul("10:00"),
      end: seoul("23:00"),
      day: "2026-12-28",
    });
    expect(due("23:00", seoul("02:01", 29))).toBeNull();
  });

  test("the clocks are the setting's own, on a day they change too", () => {
    const hours = { ...night, timeZone: "America/New_York" };
    // They went back an hour at 2 a.m. on 2026-11-01.
    expect(
      routineDigestDue(hours, NEVER, new Date("2026-11-01T14:30:00Z")),
    ).toEqual({
      start: new Date("2026-11-01T00:00:00Z"),
      end: new Date("2026-11-01T14:00:00Z"),
      day: "2026-11-01",
    });
  });
});

const NOW = seoul("09:00");
const run = (over: Partial<RoutineDigestRun> = {}): RoutineDigestRun => {
  const scheduledAt = over.scheduledAt ?? seoul("02:00");
  return {
    runId: crypto.randomUUID(),
    routineId: crypto.randomUUID(),
    name: "routine",
    kind: "task",
    schedule: { kind: "daily", time: "02:00" as never },
    scheduledAt,
    state: "ended",
    reason: null,
    pausedReason: null,
    startedAt: scheduledAt,
    endedAt: new Date(scheduledAt.getTime() + 10 * 60_000),
    post: { ts: "1766854800.000100" },
    tokens: 1_000,
    costUsd: 0.5,
    answer: "All good.",
    refused: false,
    continued: false,
    pullRequests: [],
    proposals: 0,
    ...over,
  };
};
const NOT_DONE = "Summed it up.\n\nNot done: post it to the wiki";

describe("routineDigestOf", () => {
  test("no digest when nothing ran, one routine ran and finished, or look-arounds alone found nothing", () => {
    const looked = { kind: "look_around" } as const;
    const of = (...runs: RoutineDigestRun[]) => routineDigestOf(runs, NOW);
    expect(of()).toBeNull();
    expect(of(run())).toBeNull();
    expect(of(run(looked), run(looked), run(looked))).toBeNull();
    // Not opened, as nothing had changed: no run, and nothing to check.
    expect(
      of(run(), run({ state: "skipped", reason: "unchanged" })),
    ).toBeNull();

    expect(of(run(), run())?.routines).toBe(2);
    expect(of(run(looked), run({ ...looked, proposals: 1 }))).not.toBeNull();
    // One alone that is not simply done is told of.
    expect(of(run({ state: "failed", reason: "failed" }))?.check).toHaveLength(
      1,
    );
    expect(of(run({ state: "open", endedAt: null }))?.running).toHaveLength(1);
  });

  test("what to check: work left undone first, then a routine that stopped, then a run that failed or was skipped", () => {
    const over = {
      state: "failed",
      reason: "awaited_input",
      pausedReason: "paused.misses",
    } as const;
    const checked = (run: RoutineDigestRun) => {
      const row = routineDigestOf([run], NOW)?.check[0];
      return row && [row.check, row.detail];
    };
    const undone = { answer: NOT_DONE, refused: true };
    expect(checked(run({ ...over, ...undone }))).toEqual([
      "not_done",
      { work: "post it to the wiki" },
    ]);
    expect(checked(run({ ...over, ...undone, continued: true }))).toEqual([
      "stopped",
      { reason: "paused.misses" },
    ]);
    expect(checked(run({ ...over, pausedReason: null }))).toEqual([
      "failed",
      { reason: "awaited_input" },
    ]);
    expect(checked(run({ state: "failed" }))).toEqual([
      "failed",
      { reason: "failed" },
    ]);
    expect(
      checked(run({ state: "skipped", reason: "budget_zero", tokens: null })),
    ).toEqual(["skipped", { reason: "budget_zero" }]);
  });

  test("a routine that ran often is one row: its last run says how it is, and its times, tokens and dollars are added up", () => {
    const often = { routineId: crypto.randomUUID() };
    const digest = routineDigestOf(
      [
        run({ ...often, scheduledAt: seoul("03:00"), answer: "Third." }),
        run({
          ...often,
          scheduledAt: seoul("01:00"),
          state: "failed",
          reason: "failed",
          pullRequests: [{ number: 7, url: "https://github.com/o/r/pull/7" }],
        }),
        run({
          ...often,
          scheduledAt: seoul("02:00"),
          state: "skipped",
          reason: "previous_run_open",
          tokens: null,
          costUsd: null,
          post: null,
        }),
        run(),
      ],
      NOW,
    );
    expect(digest?.routines).toBe(2);
    expect(digest?.check).toEqual([]);
    expect(
      digest?.done.find((row) => row.routineId === often.routineId),
    ).toMatchObject({
      ran: 2,
      minutes: 20,
      answer: "Third.",
      notRun: 2,
      pullRequests: [{ number: 7 }],
      usage: { tokens: 2_000, costUsd: 1 },
    });
  });

  test("the total holds every routine; one with a part of no known price is of unknown amount, and one that called no model has no cost", () => {
    const partly = { routineId: crypto.randomUUID() };
    const digest = routineDigestOf(
      [
        run({ costUsd: 0.25 }),
        run({ ...partly, costUsd: 0.75 }),
        run({ ...partly, costUsd: null }),
        run({ tokens: null, costUsd: null }),
      ],
      NOW,
    );
    expect(digest?.total).toEqual({ tokens: 3_000, costUsd: 0.25, unknown: 1 });
    expect(digest?.done.map(({ usage }) => usage)).toEqual([
      { tokens: 1_000, costUsd: 0.25 },
      { tokens: 2_000, costUsd: null },
      null,
    ]);
  });

  test("those that made something come first", () => {
    const names = routineDigestOf(
      [
        run({ name: "plain" }),
        run({ name: "proposed", proposals: 2 }),
        run({
          name: "opened",
          pullRequests: [{ number: 1, url: "https://github.com/o/r/pull/1" }],
        }),
      ],
      NOW,
    )?.done.map(({ name }) => name);
    expect(names).toEqual(["proposed", "opened", "plain"]);
  });
});

describe("workLeftUndone", () => {
  test("the last line of a run that was refused a call, in each language", () => {
    for (const [answer, work] of [
      [NOT_DONE, "post it to the wiki"],
      ["됐습니다.\n**실행하지 않은 작업:** 위키에 올리기\n", "위키에 올리기"],
      ["完了。\n実行していない作業: ウィキへの投稿", "ウィキへの投稿"],
      ["Not done: this\nThe end.", null],
      ["Not done:", null],
    ] as const) {
      expect(workLeftUndone({ answer, refused: true })).toBe(work);
    }
    expect(workLeftUndone({ answer: null, refused: true })).toBeNull();
  });

  test("a run that was refused nothing left nothing undone, whatever its answer ends with", () => {
    expect(workLeftUndone({ answer: NOT_DONE, refused: false })).toBeNull();
    const digest = routineDigestOf([run({ answer: NOT_DONE }), run()], NOW);
    expect(digest?.check).toEqual([]);
  });
});

test("firstSentence: the answer's own words up to the first stop, with no Markdown", () => {
  for (const [answer, sentence] of [
    ["## Weekly report\n\nThree things.", "Weekly report"],
    ["**v1.2** is out. More below.", "v1.2 is out."],
    [
      "- [Deploys](https://example.com) 3건 실패했습니다. 다음",
      "Deploys 3건 실패했습니다.",
    ],
    ["昨日は3件です。次は", "昨日は3件です。"],
    ["---\n\n끝", "끝"],
    ["***", null],
  ] as const) {
    expect(firstSentence(answer)).toBe(sentence);
  }
});
