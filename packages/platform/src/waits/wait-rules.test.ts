import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  WAIT_TARGET_KIND_VALUES,
  type WaitTargetKind,
} from "@werft-ai/contracts/waits";
import {
  checksFailureShape,
  nextFailureShapes,
  type ShapeChange,
  turnFailureShape,
  type WakeFacts,
  type WakeVerdict,
  waitAskerOf,
  waitContinuationOf,
  waitExpiresAt,
  waitLengthOf,
  waitSetRefusal,
  waitTellsAsker,
  waitToldKey,
  wakeVerdict,
} from "./wait-rules.ts";

const NOW = new Date("2026-12-18T09:00:00.000Z");
const DAY_MS = 86_400_000;

const facts = (over: Partial<WakeFacts> = {}): WakeFacts => ({
  now: NOW,
  expiresAt: new Date(NOW.getTime() + 7 * DAY_MS),
  place: "open",
  budgetTakesAgentWork: true,
  failureShapes: [],
  personWroteSince: false,
  change: null,
  ...over,
});

/**
 * Runs one wait through what comes, in order: checks that failed by these
 * names ([] for checks that passed), or a person writing. Each wake is a
 * turn; the run stops at the first verdict that does not wake.
 */
function chain(events: readonly (readonly string[] | "person")[]) {
  let shapes: string[] = [];
  let turns = 0;
  let personSince = false;
  for (const event of events) {
    if (event === "person") {
      personSince = true;
      continue;
    }
    const shape = checksFailureShape(event);
    const change: ShapeChange = shape === null ? "cleared" : { failed: shape };
    const verdict = wakeVerdict(
      facts({ failureShapes: shapes, personWroteSince: personSince, change }),
    );
    personSince = false;
    if (verdict.outcome !== "wake") return { turns, verdict };
    turns += 1;
    shapes = verdict.failureShapes;
  }
  return { turns, verdict: null };
}

describe("① the same failure three times holds the wait and tells its asker", () => {
  test("checks lint and unit fail the same way three times: two turns, held for same_failure, one notice", () => {
    const failed = ["lint", "unit"];
    const run = chain([failed, failed, failed]);
    expect(run.turns).toBe(2);
    expect(run.verdict).toMatchObject({
      outcome: "hold",
      reason: "same_failure",
    });
    expect(run.verdict && waitTellsAsker(run.verdict)).toBe(true);
  });

  test("lint, unit, lint, unit, lint going back and forth is held at the fifth", () => {
    const run = chain([["lint"], ["unit"], ["lint"], ["unit"], ["lint"]]);
    expect(run.turns).toBe(4);
    expect(run.verdict).toMatchObject({
      outcome: "hold",
      reason: "same_failure",
    });
  });

  test("two failures, a person writes, the same failure again: it wakes", () => {
    const run = chain([["lint"], ["lint"], "person", ["lint"]]);
    expect(run).toEqual({ turns: 3, verdict: null });
  });

  test("checks that pass start the count over", () => {
    const run = chain([["lint"], ["lint"], [], ["lint"], ["lint"]]);
    expect(run).toEqual({ turns: 5, verdict: null });
  });

  test("a failure of another shape each time is not held here", () => {
    const run = chain([["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]);
    expect(run).toEqual({ turns: 6, verdict: null });
  });

  test("a woken turn that itself failed the same way counts as well, through a review or an answer that brings no shape", () => {
    const shape = turnFailureShape("engine_crashed");
    const kept = [shape, shape];
    expect(wakeVerdict(facts({ failureShapes: [shape] }))).toEqual({
      outcome: "wake",
      failureShapes: [shape],
    });
    expect(
      wakeVerdict(facts({ failureShapes: kept, change: { failed: shape } })),
    ).toMatchObject({ outcome: "hold", reason: "same_failure" });
  });

  test("a shape is the failed checks' names in order, the commit left out, as a hash", () => {
    const shape = checksFailureShape(["unit", "lint", "unit"]);
    expect(shape).toBe(checksFailureShape(["lint", "unit"]));
    expect(shape).not.toBe(checksFailureShape(["lint"]));
    expect(shape).toMatch(/^[0-9a-f]{64}$/);
    expect(shape).not.toContain("lint");
    expect(checksFailureShape([])).toBeNull();
    expect(turnFailureShape("a")).not.toBe(turnFailureShape("b"));
  });

  test("only the last five shapes are kept", () => {
    const shapes = ["1", "2", "3", "4", "5"];
    expect(nextFailureShapes(shapes, { failed: "6" })).toEqual([
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
    expect(nextFailureShapes(shapes, null)).toEqual(shapes);
    expect(nextFailureShapes(shapes, "cleared")).toEqual([]);
  });
});

describe("② the agent's budget", () => {
  test("a budget that no longer takes the agent's own work: no turn, held for budget, one notice", () => {
    const verdict = wakeVerdict(facts({ budgetTakesAgentWork: false }));
    expect(verdict).toEqual({
      outcome: "hold",
      reason: "budget",
      failureShapes: [],
    });
    expect(waitTellsAsker(verdict)).toBe(true);
  });

  test("an agent with no budget limit is refused the wait when it sets it", () => {
    expect(waitSetRefusal({ agentBudgetLimited: false })).toBe(
      "budget_refused",
    );
    expect(waitSetRefusal({ agentBudgetLimited: true })).toBeNull();
  });
});

describe("③ its asker hears of it", () => {
  test("a woken turn that sets it again leaves its asker as the first person", () => {
    const first = { kind: "user" as const, id: randomUUID() };
    const later = { kind: "api_key" as const, id: randomUUID() };
    expect(waitAskerOf({ existing: first, turnAsker: later })).toEqual(first);
    expect(waitAskerOf({ existing: null, turnAsker: later })).toEqual(later);
  });

  test("told when the chain ends or holds, not at every wake", () => {
    const verdicts: (WakeVerdict | { outcome: "done" })[] = [
      { outcome: "wake", failureShapes: [] },
      { outcome: "done" },
      { outcome: "end", reason: "expired" },
      { outcome: "hold", reason: "work_stopped", failureShapes: [] },
    ];
    expect(verdicts.map(waitTellsAsker)).toEqual([false, true, true, true]);
  });

  test("told once for each wake count: the same pass run twice writes the same key", () => {
    const id = randomUUID();
    expect(waitToldKey(id, 2)).toBe(waitToldKey(id, 2));
    expect(waitToldKey(id, 2)).toBe(`wait-told:${id}:2`);
    expect(waitToldKey(id, 3)).not.toBe(waitToldKey(id, 2));
  });
});

describe("④ a wait ends", () => {
  test("set with no end: seven days on, 604,800 seconds", () => {
    const at = waitExpiresAt({ now: NOW, days: null, setAgain: null });
    expect(at.getTime() - NOW.getTime()).toBe(604_800_000);
  });

  test("two weeks when a person says so; no value is refused", () => {
    expect(
      waitExpiresAt({ now: NOW, days: 14, setAgain: null }).getTime(),
    ).toBe(NOW.getTime() + 14 * DAY_MS);
    for (const days of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(waitExpiresAt({ now: NOW, days, setAgain: null }).getTime()).toBe(
        NOW.getTime() + 7 * DAY_MS,
      );
    }
  });

  test("the turn it woke sets it again on the fifth day: the end stays; a person's turn moves it", () => {
    const expiresAt = new Date(NOW.getTime() + 7 * DAY_MS);
    const fifth = new Date(NOW.getTime() + 5 * DAY_MS);
    expect(
      waitExpiresAt({
        now: fifth,
        days: null,
        setAgain: { expiresAt, byPerson: false },
      }),
    ).toEqual(expiresAt);
    expect(
      waitExpiresAt({
        now: fifth,
        days: null,
        setAgain: { expiresAt, byPerson: true },
      }).getTime(),
    ).toBe(fifth.getTime() + 7 * DAY_MS);
  });

  test("checks that end a second after its end: no turn, ended expired, told", () => {
    const expiresAt = new Date(NOW.getTime() - 1_000);
    const verdict = wakeVerdict(facts({ expiresAt }));
    expect(verdict).toEqual({ outcome: "end", reason: "expired" });
    expect(waitTellsAsker(verdict)).toBe(true);
  });
});

describe("the order a wake is judged in", () => {
  test("its end, then where the work stands, then the budget, then the same failure", () => {
    const shape = checksFailureShape(["lint"]) ?? "";
    const all = {
      budgetTakesAgentWork: false,
      failureShapes: [shape, shape],
      change: { failed: shape },
    };
    expect(
      wakeVerdict(facts({ ...all, expiresAt: NOW, place: "gone" })),
    ).toEqual({ outcome: "end", reason: "expired" });
    expect(wakeVerdict(facts({ ...all, place: "gone" }))).toEqual({
      outcome: "end",
      reason: "place_gone",
    });
    expect(wakeVerdict(facts({ ...all, place: "asker_left" }))).toEqual({
      outcome: "end",
      reason: "asker_left",
    });
    expect(wakeVerdict(facts({ ...all, place: "work_stopped" }))).toEqual({
      outcome: "hold",
      reason: "work_stopped",
      failureShapes: [shape, shape],
    });
    expect(wakeVerdict(facts(all))).toEqual({
      outcome: "hold",
      reason: "budget",
      failureShapes: [shape, shape],
    });
    expect(
      wakeVerdict(facts({ ...all, budgetTakesAgentWork: true })),
    ).toMatchObject({ outcome: "hold", reason: "same_failure" });
  });
});

describe("short and long waits", () => {
  test("only a pull request's checks keep the worker by the work", () => {
    const lengths = Object.fromEntries(
      WAIT_TARGET_KIND_VALUES.map((target: WaitTargetKind) => [
        target,
        waitLengthOf(target),
      ]),
    );
    expect(lengths).toEqual({
      pr_checks: "short",
      pr_review: "long",
      pr_merged: "long",
      slack_reply: "long",
    });
  });
});

describe("the session a wait carries its work on", () => {
  const thread = randomUUID();
  const pr = randomUUID();

  test("the thread's open task first, then the session that opened the pull request, then a new one", () => {
    expect(
      waitContinuationOf({
        threadSessionId: thread,
        prSession: { sessionId: pr, askerMayInstruct: true },
      }),
    ).toEqual({ place: "thread_session", sessionId: thread });
    expect(
      waitContinuationOf({
        threadSessionId: null,
        prSession: { sessionId: pr, askerMayInstruct: true },
      }),
    ).toEqual({ place: "pr_session", sessionId: pr });
    expect(
      waitContinuationOf({ threadSessionId: null, prSession: null }),
    ).toEqual({ place: "new_session" });
  });

  test("not the pull request's session when the asker may not instruct it", () => {
    expect(
      waitContinuationOf({
        threadSessionId: null,
        prSession: { sessionId: pr, askerMayInstruct: false },
      }),
    ).toEqual({ place: "new_session" });
  });
});
