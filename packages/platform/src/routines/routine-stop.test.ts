import { describe, expect, test } from "bun:test";
import type { RoutineRunReason } from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  countsTowardStop,
  nextFailStreak,
  type RoutineRunResult,
  runTokenPauseDue,
  runTokensUsed,
} from "./routine-stop.ts";

function streakOf(results: readonly RoutineRunResult[], from = 0) {
  let state = { streak: from, stop: false };
  for (const result of results) state = nextFailStreak(state.streak, result);
  return state;
}

describe("countsTowardStop", () => {
  test("a server that was down, a Slack that could not say who is in the channel, an agent whose budget is used up or never set, a provider that refuses the connection, instructions that wait to be saved and a look-around run with nothing changed are not counted; every other reason is", () => {
    const table: Record<RoutineRunReason, boolean> = {
      previous_run_open: true,
      failed: true,
      server_down: false,
      agent_stopped: true,
      no_agent_admin: true,
      place_unreachable: true,
      thread_work_stopped: true,
      budget_refused: false,
      budget_zero: false,
      provider_refused: false,
      membership_unconfirmed: false,
      guest_instructions: false,
      writer_unconfirmed: false,
      channel_shared: true,
      sharing_unconfirmed: false,
      channel_guests: false,
      unchanged: false,
      source_unreadable: true,
      awaited_input: true,
      source_deleted: false,
    };
    for (const [reason, counts] of Object.entries(table)) {
      expect([reason, countsTowardStop(reason as RoutineRunReason)]).toEqual([
        reason,
        counts,
      ]);
    }
  });
});

describe("nextFailStreak", () => {
  test("three failures in a row stop the routine, two do not", () => {
    expect(streakOf(["failed", "failed"])).toEqual({ streak: 2, stop: false });
    expect(streakOf(["failed", "failed", "failed"])).toEqual({
      streak: 3,
      stop: true,
    });
  });

  test("three open previous runs in a row stop the routine", () => {
    expect(
      streakOf(["previous_run_open", "previous_run_open", "previous_run_open"]),
    ).toEqual({ streak: 3, stop: true });
  });

  test("server_down three times in a row does not stop and leaves the streak as it was", () => {
    expect(streakOf(["server_down", "server_down", "server_down"])).toEqual({
      streak: 0,
      stop: false,
    });
    expect(nextFailStreak(2, "server_down")).toEqual({
      streak: 2,
      stop: false,
    });
  });

  test("server_down between failures neither counts nor clears them", () => {
    expect(streakOf(["failed", "failed", "server_down", "failed"])).toEqual({
      streak: 3,
      stop: true,
    });
  });

  test("a Slack that could not say who is in the channel, three times in a row, does not stop the routine, and between failures neither counts nor clears them", () => {
    expect(
      streakOf([
        "membership_unconfirmed",
        "membership_unconfirmed",
        "membership_unconfirmed",
      ]),
    ).toEqual({ streak: 0, stop: false });
    expect(nextFailStreak(2, "membership_unconfirmed")).toEqual({
      streak: 2,
      stop: false,
    });
    expect(
      streakOf(["failed", "failed", "membership_unconfirmed", "failed"]),
    ).toEqual({ streak: 3, stop: true });
  });

  test("a streak already at three stops on the next counted result, not on a server that was down, and a success clears it", () => {
    expect(nextFailStreak(3, "server_down")).toEqual({
      streak: 3,
      stop: false,
    });
    expect(nextFailStreak(3, "thread_work_stopped")).toEqual({
      streak: 4,
      stop: true,
    });
    expect(nextFailStreak(3, "succeeded")).toEqual({ streak: 0, stop: false });
  });

  test("one success in between clears the streak", () => {
    expect(streakOf(["failed", "failed", "succeeded", "failed"])).toEqual({
      streak: 1,
      stop: false,
    });
    expect(nextFailStreak(2, "succeeded")).toEqual({ streak: 0, stop: false });
  });

  test("the streak is the counted results since the last success", () => {
    const notCounted: readonly (RoutineRunResult | undefined)[] = [
      "succeeded",
      "server_down",
      "membership_unconfirmed",
      "budget_refused",
    ];
    const resultArb = fc.constantFrom<RoutineRunResult>(
      "succeeded",
      "previous_run_open",
      "server_down",
      "failed",
      "agent_stopped",
      "no_agent_admin",
      "place_unreachable",
      "thread_work_stopped",
      "budget_refused",
      "membership_unconfirmed",
    );
    assertProperty(
      fc.property(fc.array(resultArb, { maxLength: 30 }), (results) => {
        const lastSuccess = results.lastIndexOf("succeeded");
        const counted = results
          .slice(lastSuccess + 1)
          .filter((r) => !notCounted.includes(r)).length;
        const last = results.at(-1);
        const state = streakOf(results);
        expect(state.streak).toBe(counted);
        expect(state.stop).toBe(counted >= 3 && !notCounted.includes(last));
      }),
    );
  });
});

describe("runTokenPauseDue", () => {
  const use = (over: Partial<Parameters<typeof runTokenPauseDue>[0]>) => ({
    maxTokens: 1_000,
    providerTokens: 0,
    tokenPauseBase: 0,
    runStartTokens: 0,
    ...over,
  });

  test("no allowance never pauses, however many tokens were used", () => {
    for (const providerTokens of [0, 1, 1_000, 50_000_000]) {
      expect(runTokenPauseDue(use({ maxTokens: null, providerTokens }))).toBe(
        false,
      );
    }
  });

  test("pauses once the run has used exactly its allowance, not one token before", () => {
    const at = (used: number) =>
      runTokenPauseDue(
        use({ runStartTokens: 5_000, providerTokens: 5_000 + used }),
      );
    expect([at(999), at(1_000), at(1_001)]).toEqual([false, true, true]);
  });

  test("counts from the later of the run's start and the session's last pause", () => {
    // Run started at 5,000; a pause resumed at 7,000. 7,999 is 2,999 past the
    // start but 999 past the pause.
    const later = { runStartTokens: 5_000, tokenPauseBase: 7_000 };
    expect(runTokenPauseDue(use({ ...later, providerTokens: 7_999 }))).toBe(
      false,
    );
    expect(runTokenPauseDue(use({ ...later, providerTokens: 8_000 }))).toBe(
      true,
    );
    const swapped = { runStartTokens: 7_000, tokenPauseBase: 5_000 };
    expect(runTokenPauseDue(use({ ...swapped, providerTokens: 7_999 }))).toBe(
      false,
    );
    expect(runTokenPauseDue(use({ ...swapped, providerTokens: 8_000 }))).toBe(
      true,
    );
  });

  test("an allowance that is not a whole number above zero throws", () => {
    for (const maxTokens of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(() => runTokenPauseDue(use({ maxTokens }))).toThrow(
        "maxTokens must be a whole number above zero",
      );
    }
  });
});

describe("runTokensUsed", () => {
  const used = (run: Parameters<typeof runTokensUsed>[0]) => runTokensUsed(run);

  test("an open run counts its session's tokens now", () => {
    expect(
      used({
        state: "open",
        startTokens: 100,
        endTokens: null,
        nowTokens: 250,
      }),
    ).toBe(150);
  });

  test("an ended run counts to its end, not to its session now", () => {
    expect(
      used({
        state: "ended",
        startTokens: 100,
        endTokens: 400,
        nowTokens: 900,
      }),
    ).toBe(300);
  });

  test("a failed run counts to its end", () => {
    expect(
      used({
        state: "failed",
        startTokens: 100,
        endTokens: 130,
        nowTokens: null,
      }),
    ).toBe(30);
  });

  test("a skipped run used none to count", () => {
    expect(
      used({
        state: "skipped",
        startTokens: 100,
        endTokens: 400,
        nowTokens: 900,
      }),
    ).toBeNull();
  });

  test("a run with no session has none to count", () => {
    expect(
      used({
        state: "ended",
        startTokens: null,
        endTokens: null,
        nowTokens: null,
      }),
    ).toBeNull();
  });

  test("a run ended before its end was kept reads null, not its session now", () => {
    expect(
      used({
        state: "ended",
        startTokens: 100,
        endTokens: null,
        nowTokens: 900,
      }),
    ).toBeNull();
  });
});
