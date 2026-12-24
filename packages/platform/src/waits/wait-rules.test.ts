import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  INBOUND_KIND_VALUES,
  INBOUND_STATE_VALUES,
  type InboundState,
  parseSessionId,
  WAIT_STATE_VALUES,
  WAIT_TARGET_KIND_VALUES,
  type WaitState,
} from "@werft-ai/contracts";
import {
  admitsBudgetReserve,
  budgetRootOfTurn,
} from "../limits/budget-accounts.ts";
import {
  budgetHeldNextCheckAt,
  budgetHeldVerdict,
  carryOnPlace,
  ciFailureShape,
  expiresAtOnArm,
  type InboundSeen,
  inboundDedupeKey,
  inboundMoveAllowed,
  mentionsAskedBy,
  nextFailureShapes,
  outcomeSeenIn,
  pushFailureShape,
  pushStands,
  WAIT_NOTICE_VALUES,
  type WaitNotice,
  type WaitOutcomeSeen,
  type WaitRefusal,
  type WaitVerdict,
  waitLength,
  waitMoveAllowed,
  wakeVerdict,
  wokenTurnsFailed,
} from "./wait-rules.ts";

const DAY_MS = 86_400_000;
const ARMED = new Date("2026-10-03T00:00:00Z");
const EXPIRES = new Date(ARMED.getTime() + 7 * DAY_MS);

const open = {
  now: new Date(ARMED.getTime() + DAY_MS),
  expiresAt: EXPIRES,
  place: "open" as const,
  budgetTakesAgentWork: true,
  refusedBy: null as WaitRefusal | null,
  failureShapes: [] as readonly string[],
  turnsFailed: 0,
};

const LINT_UNIT = ciFailureShape(["lint", "unit"]);
const LINT = ciFailureShape(["lint"]);
const UNIT = ciFailureShape(["unit"]);

/**
 * A wait's chain as the wait pass would run it, from the pure rules alone:
 * each thing that happens is judged, a wake queues one turn and tells the
 * thread unmentioned, and a hold or an end stops the chain with one notice.
 */
function chain(
  seen: readonly WaitOutcomeSeen[],
  facts: Partial<typeof open> = {},
) {
  let shapes: readonly string[] = [];
  let turns = 0;
  const notices: WaitNotice[] = [];
  let last: WaitVerdict = { outcome: "wake" };
  for (const outcome of seen) {
    shapes = nextFailureShapes(shapes, outcome);
    // A person's message is no thing the wait waits for.
    if (outcome.kind === "person_wrote") continue;
    last = wakeVerdict({ ...open, ...facts, failureShapes: shapes });
    if (last.outcome === "wake") {
      turns += 1;
      notices.push("woke");
      continue;
    }
    notices.push(last.outcome === "hold" ? "held" : "ended");
    break;
  }
  return {
    turns,
    last,
    mentions: notices.filter(mentionsAskedBy).length,
  };
}

const failed = (shape: string): WaitOutcomeSeen => ({ kind: "failed", shape });

describe("the same failure three times", () => {
  test("lint and unit failing the same way three times: two turns, held for same_failure, one mention", () => {
    expect(
      chain([failed(LINT_UNIT), failed(LINT_UNIT), failed(LINT_UNIT)]),
    ).toEqual({
      turns: 2,
      last: { outcome: "hold", reason: "same_failure" },
      mentions: 1,
    });
  });

  test("swinging between two failures stops at the fifth: lint, unit, lint, unit, lint", () => {
    expect(
      chain([
        failed(LINT),
        failed(UNIT),
        failed(LINT),
        failed(UNIT),
        failed(LINT),
      ]),
    ).toEqual({
      turns: 4,
      last: { outcome: "hold", reason: "same_failure" },
      mentions: 1,
    });
  });

  test("a person writing starts the count over: two failures, a person, the same failure still runs", () => {
    const result = chain([
      failed(LINT_UNIT),
      failed(LINT_UNIT),
      { kind: "person_wrote" },
      failed(LINT_UNIT),
    ]);
    expect(result).toEqual({
      turns: 3,
      last: { outcome: "wake" },
      mentions: 0,
    });
  });

  test("woken turns that did nothing are counted by themselves: passing checks and other failures between them clear none", () => {
    const { shapes, failures } = [
      { kind: "passed" as const },
      failed(LINT),
      failed(UNIT),
    ].reduce(
      ({ shapes, failures }, between) => {
        const counted = nextFailureShapes(shapes, { kind: "turn_failed" });
        return {
          shapes: nextFailureShapes(counted, between),
          failures: [...failures, wokenTurnsFailed(counted)],
        };
      },
      { shapes: [] as readonly string[], failures: [] as number[] },
    );
    expect(failures).toEqual([1, 2, 3]);
    expect(wakeVerdict({ ...open, turnsFailed: 2 })).toEqual({
      outcome: "wake",
    });
    expect(wakeVerdict({ ...open, turnsFailed: 3 })).toEqual({
      outcome: "hold",
      reason: "same_failure",
    });
    // Cleared by a turn that did its work, and by a person, alone.
    expect(nextFailureShapes(shapes, { kind: "turn_done" })).toEqual([
      LINT,
      UNIT,
    ]);
    expect(nextFailureShapes(shapes, { kind: "person_wrote" })).toEqual([]);
  });

  test("five shapes are kept however many turns fail", () => {
    let shapes: readonly string[] = [];
    for (let n = 0; n < 7; n += 1) {
      shapes = nextFailureShapes(shapes, { kind: "turn_failed" });
    }
    expect(shapes).toHaveLength(5);
  });

  test("passing checks start it over too; a review or a reply does not", () => {
    expect(nextFailureShapes([LINT, LINT], { kind: "passed" })).toEqual([]);
    expect(nextFailureShapes([LINT, LINT], { kind: "happened" })).toEqual([
      LINT,
      LINT,
    ]);
  });

  test("an event says of failures what its facts do: failed checks and a failed push carry a shape", () => {
    expect(outcomeSeenIn("pr_checks", { failed_count: 0 })).toEqual({
      kind: "passed",
    });
    for (const kind of ["pr_review", "pr_merged"] as const) {
      expect(outcomeSeenIn(kind, {})).toEqual({ kind: "happened" });
    }
    // Whatever is waited for on the pull request the push was to open.
    for (const kind of ["pr_checks", "pr_review", "pr_merged"] as const) {
      expect(outcomeSeenIn(kind, { failure_shape: LINT })).toEqual(
        failed(LINT),
      );
    }
  });

  test("a failed push's shape is its reason's alone, and no check's of the same name", () => {
    expect(pushFailureShape("lint")).toBe(pushFailureShape("lint"));
    expect(pushFailureShape("lint")).not.toBe(pushFailureShape("unit"));
    expect(pushFailureShape("lint")).not.toBe(LINT);
  });

  test("only the last five shapes are kept, so a run of three is still told", () => {
    let shapes: readonly string[] = [];
    for (const shape of [UNIT, UNIT, LINT, UNIT, LINT, LINT, LINT]) {
      shapes = nextFailureShapes(shapes, failed(shape));
    }
    expect(shapes).toEqual([LINT, UNIT, LINT, LINT, LINT]);
  });

  test("a check run's shape leaves out order and repeats, and is a hash, not the names", () => {
    expect(ciFailureShape(["unit", "lint"])).toBe(LINT_UNIT);
    expect(ciFailureShape(["lint", "unit", "lint"])).toBe(LINT_UNIT);
    expect(LINT_UNIT).not.toBe(LINT);
    expect(LINT_UNIT).toMatch(/^[0-9a-f]{64}$/);
    expect(nextFailureShapes([], { kind: "turn_failed" })).toEqual([
      expect.stringMatching(/^[0-9a-f]{64}$/),
    ]);
  });
});

describe("a wait that hangs on its session's push", () => {
  const push = {
    repositoryId: "acme/api",
    branch: "agent/x",
    pullRequestNumber: null,
    pullRequestAsked: true,
    failure: null,
    pullRequestFailure: null,
    turnCut: false,
    pushed: false,
  };
  const read = (pullRequestNumber: number) => ({
    next: "read" as const,
    pullRequestNumber,
  });

  test("with no number yet: on until the pull request is open, then read", () => {
    expect(pushStands(null, push)).toEqual({ next: "later" });
    expect(pushStands(null, { ...push, pushed: true })).toEqual({
      next: "later",
    });
    expect(
      pushStands(null, { ...push, pushed: true, pullRequestNumber: 9 }),
    ).toEqual(read(9));
  });

  test("with a number: on until the commit is there, whatever its own pull request came to", () => {
    expect(pushStands(7, push)).toEqual({ next: "later" });
    expect(
      pushStands(7, {
        ...push,
        pushed: true,
        pullRequestNumber: 9,
        pullRequestFailure: "failed",
      }),
    ).toEqual(read(7));
  });

  test("the push failing is told either way, the pull request failing only while it is waited for", () => {
    const failing = { ...push, failure: "head_moved" };
    for (const number of [null, 7]) {
      expect(pushStands(number, failing)).toEqual({
        next: "failed",
        code: "head_moved",
      });
    }
    expect(
      pushStands(null, { ...push, pushed: true, pullRequestFailure: "failed" }),
    ).toEqual({ next: "failed", code: "failed" });
  });

  test("its turn stopped or broken off: the wait ends, and no failure is told", () => {
    const cut = { ...push, failure: "session_closed", turnCut: true };
    expect(pushStands(null, cut)).toEqual({ next: "end" });
    expect(pushStands(7, cut)).toEqual({ next: "end" });
  });
});

describe("the agent's budget for its own work", () => {
  test("closed when the thing happens: no turn, held for budget, one mention", () => {
    expect(chain([failed(LINT)], { budgetTakesAgentWork: false })).toEqual({
      turns: 0,
      last: { outcome: "hold", reason: "budget" },
      mentions: 1,
    });
  });

  test("a woken turn's call that takes the month to 80% is refused; a person's turn's call at the same time is not", () => {
    const person = {
      requester_kind: "user",
      requester_id: randomUUID(),
      requester_auth: { method: "web_session", web_session_id: randomUUID() },
      via: [],
    };
    const woken = budgetRootOfTurn({
      requesterKind: "agent",
      requesterId: randomUUID(),
      requesterAuth: { method: "wait", wait_id: randomUUID(), root: person },
    });
    const persons = budgetRootOfTurn({
      requesterKind: person.requester_kind,
      requesterId: person.requester_id,
      requesterAuth: person.requester_auth,
    });
    const at79 = {
      limit: { costUsd: 100, tokens: null },
      held: {
        spent: { costUsd: 79, tokens: 0 },
        reserved: { costUsd: 0, tokens: 0 },
      },
      reserve: { costUsd: 1, tokens: 0 },
    };
    expect(woken?.kind).toBe("none");
    expect(persons?.kind).toBe("user");
    expect(admitsBudgetReserve({ ...at79, rootKind: "none" })).toBe(false);
    expect(admitsBudgetReserve({ ...at79, rootKind: "user" })).toBe(true);
  });

  test("held for the budget, it is looked at next on the budget month's first moment, not before", () => {
    const nextMonth = new Date("2026-11-01T00:00:00Z");
    const late = new Date("2026-10-28T00:00:00Z");
    const lateExpires = new Date(late.getTime() + 7 * DAY_MS);
    const at = budgetHeldNextCheckAt({
      nextBudgetMonthAt: nextMonth,
      expiresAt: lateExpires,
    });
    expect(at).toEqual(nextMonth);
    // A pass a minute for the day before: none of them finds it due.
    let looks = 0;
    for (let minute = 0; minute < 24 * 60; minute += 1) {
      const pass = new Date(nextMonth.getTime() - DAY_MS + minute * 60_000);
      if (pass.getTime() >= at.getTime()) looks += 1;
    }
    expect(looks).toBe(0);
  });

  test("an end date before the next month is when it is looked at instead", () => {
    expect(
      budgetHeldNextCheckAt({
        nextBudgetMonthAt: new Date("2026-11-01T00:00:00Z"),
        expiresAt: EXPIRES,
      }),
    ).toEqual(EXPIRES);
  });

  test("the month turns within the end date and the checks failed meanwhile: back to waiting, one turn, the notice mentions no one", () => {
    const now = new Date(EXPIRES.getTime() - DAY_MS);
    expect(
      budgetHeldVerdict({
        now,
        expiresAt: EXPIRES,
        budgetTakesAgentWork: true,
      }),
    ).toEqual({ outcome: "resume" });
    expect(mentionsAskedBy("resumed")).toBe(false);
    expect(chain([failed(LINT)], { now })).toEqual({
      turns: 1,
      last: { outcome: "wake" },
      mentions: 0,
    });
  });

  test("raised but still at 80%: stays held and tells no one again", () => {
    expect(
      budgetHeldVerdict({
        now: open.now,
        expiresAt: EXPIRES,
        budgetTakesAgentWork: false,
      }),
    ).toEqual({ outcome: "stay_held" });
  });

  test("past its end date the budget opening wakes nothing: it ends as expired, no turn", () => {
    for (const now of [EXPIRES, new Date(EXPIRES.getTime() + DAY_MS)]) {
      expect(
        budgetHeldVerdict({
          now,
          expiresAt: EXPIRES,
          budgetTakesAgentWork: true,
        }),
      ).toEqual({ outcome: "end", reason: "expired" });
    }
    expect(mentionsAskedBy("ended")).toBe(true);
  });
});

describe("whom a notice mentions", () => {
  test("only the end and a stop mention the person who asked", () => {
    expect(
      WAIT_NOTICE_VALUES.filter((notice) => mentionsAskedBy(notice)),
    ).toEqual(["held", "ended"]);
  });

  test("a check fixed twice, then passing: one mention, at the end", () => {
    const notices: WaitNotice[] = ["armed", "woke", "woke", "ended"];
    expect(notices.filter(mentionsAskedBy)).toEqual(["ended"]);
  });

  test("going on after the budget opened mentions no one", () => {
    expect(mentionsAskedBy("resumed")).toBe(false);
  });
});

describe("the end date", () => {
  test("armed with no date: seven days, 604,800 seconds", () => {
    const at = expiresAtOnArm({
      now: ARMED,
      asked: null,
      current: null,
      byWokenTurn: false,
    });
    expect((at.getTime() - ARMED.getTime()) / 1_000).toBe(604_800);
  });

  test("a date a person asks for is taken as it is", () => {
    const asked = new Date(ARMED.getTime() + 14 * DAY_MS);
    expect(
      expiresAtOnArm({ now: ARMED, asked, current: null, byWokenTurn: false }),
    ).toEqual(asked);
  });

  test("a woken turn arming again on day five keeps the end date, whatever it asks", () => {
    const now = new Date(ARMED.getTime() + 5 * DAY_MS);
    for (const asked of [null, new Date(now.getTime() + 7 * DAY_MS)]) {
      expect(
        expiresAtOnArm({ now, asked, current: EXPIRES, byWokenTurn: true }),
      ).toEqual(EXPIRES);
    }
  });

  test("a turn a person's message started arming again moves it", () => {
    const now = new Date(ARMED.getTime() + 5 * DAY_MS);
    expect(
      expiresAtOnArm({
        now,
        asked: null,
        current: EXPIRES,
        byWokenTurn: false,
      }),
    ).toEqual(new Date(now.getTime() + 7 * DAY_MS));
  });

  test("the checks finishing one second after the end date: no turn, expired", () => {
    expect(
      chain([failed(LINT)], { now: new Date(EXPIRES.getTime() + 1_000) }),
    ).toEqual({
      turns: 0,
      last: { outcome: "end", reason: "expired" },
      mentions: 1,
    });
    expect(
      chain([failed(LINT)], { now: new Date(EXPIRES.getTime() - 1) }).turns,
    ).toBe(1);
  });
});

describe("the order a wake is judged in", () => {
  test("end date, then place, then budget, then what refused the turn, then the same failure", () => {
    const three = [LINT, LINT, LINT];
    const all = {
      ...open,
      now: new Date(EXPIRES.getTime() + 1),
      place: "closed" as const,
      budgetTakesAgentWork: false,
      refusedBy: "session_limit" as const,
      failureShapes: three,
    };
    expect(wakeVerdict(all)).toEqual({ outcome: "end", reason: "expired" });
    expect(wakeVerdict({ ...all, now: open.now })).toEqual({
      outcome: "end",
      reason: "place_gone",
    });
    expect(
      wakeVerdict({ ...all, now: open.now, place: "needs_person" }),
    ).toEqual({ outcome: "end", reason: "needs_person" });
    expect(wakeVerdict({ ...all, now: open.now, place: "asker_gone" })).toEqual(
      { outcome: "end", reason: "asker_gone" },
    );
    expect(
      wakeVerdict({ ...all, now: open.now, place: "work_stopped" }),
    ).toEqual({ outcome: "hold", reason: "work_stopped" });
    expect(wakeVerdict({ ...all, now: open.now, place: "open" })).toEqual({
      outcome: "hold",
      reason: "budget",
    });
    const paid = {
      ...all,
      now: open.now,
      place: "open",
      budgetTakesAgentWork: true,
    } as const;
    expect(wakeVerdict(paid)).toEqual({
      outcome: "hold",
      reason: "session_limit",
    });
    expect(wakeVerdict({ ...paid, refusedBy: null })).toEqual({
      outcome: "hold",
      reason: "same_failure",
    });
  });
});

describe("short and long waits", () => {
  test("only a pull request's checks are short", () => {
    expect(
      WAIT_TARGET_KIND_VALUES.map((kind) => [kind, waitLength(kind)]),
    ).toEqual([
      ["pr_checks", "short"],
      ["pr_review", "long"],
      ["pr_merged", "long"],
      ["slack_reply", "long"],
    ]);
  });
});

describe("the session a wait armed in a conversation carries on in", () => {
  const thread = parseSessionId(randomUUID());
  const opened = parseSessionId(randomUUID());
  const theirs = { sessionId: opened, sameAgent: true, askerMayTask: true };

  test("the thread's open session first", () => {
    expect(
      carryOnPlace({ threadSession: thread, pullRequestSession: theirs }),
    ).toEqual({ kind: "thread_session", sessionId: thread });
  });

  test("else the agent's session that opened the pull request, when the person who asked may give it work", () => {
    expect(
      carryOnPlace({ threadSession: null, pullRequestSession: theirs }),
    ).toEqual({ kind: "pr_session", sessionId: opened });
  });

  test("else a new session: no such session, another agent's, or one the person may not give work", () => {
    for (const pullRequestSession of [
      null,
      { ...theirs, sameAgent: false },
      { ...theirs, askerMayTask: false },
    ]) {
      expect(carryOnPlace({ threadSession: null, pullRequestSession })).toEqual(
        { kind: "new_session" },
      );
    }
  });
});

describe("the moves a wait's state makes", () => {
  // From the design's picture: waiting wakes, holds or ends; a woken turn
  // arms again, is cut off by the budget, or ends; held goes back to
  // waiting or ends; ended is final.
  const allowed: readonly (readonly [WaitState, WaitState])[] = [
    ["waiting", "waking"],
    ["waiting", "held"],
    ["waiting", "ended"],
    ["waking", "waiting"],
    ["waking", "held"],
    ["waking", "ended"],
    ["held", "waiting"],
    ["held", "ended"],
  ];
  const pairs = WAIT_STATE_VALUES.flatMap((from) =>
    WAIT_STATE_VALUES.map((to) => [from, to] as const),
  );

  for (const [from, to] of allowed) {
    test(`${from} → ${to} is allowed`, () => {
      expect(waitMoveAllowed(from, to)).toBe(true);
    });
  }

  for (const [from, to] of pairs.filter(
    ([from, to]) => !allowed.some(([a, b]) => a === from && b === to),
  )) {
    test(`${from} → ${to} is refused`, () => {
      expect(waitMoveAllowed(from, to)).toBe(false);
    });
  }

  test("a held wait is never woken straight, and an ended one never moves", () => {
    expect(waitMoveAllowed("held", "waking")).toBe(false);
    for (const to of WAIT_STATE_VALUES) {
      expect(waitMoveAllowed("ended", to)).toBe(false);
    }
  });
});

describe("the moves an inbound event's state makes", () => {
  const allowed: readonly (readonly [InboundState, InboundState])[] = [
    ["received", "delivered"],
    ["received", "dropped"],
    ["received", "failed"],
  ];
  const pairs = INBOUND_STATE_VALUES.flatMap((from) =>
    INBOUND_STATE_VALUES.map((to) => [from, to] as const),
  );

  for (const [from, to] of allowed) {
    test(`${from} → ${to} is allowed`, () => {
      expect(inboundMoveAllowed(from, to)).toBe(true);
    });
  }

  for (const [from, to] of pairs.filter(
    ([from, to]) => !allowed.some(([a, b]) => a === from && b === to),
  )) {
    test(`${from} → ${to} is refused`, () => {
      expect(inboundMoveAllowed(from, to)).toBe(false);
    });
  }

  test("an event that reached its end never moves again: a failed one is only shown", () => {
    for (const end of ["delivered", "dropped", "failed"] as const) {
      for (const to of INBOUND_STATE_VALUES) {
        expect(inboundMoveAllowed(end, to)).toBe(false);
      }
    }
  });
});

describe("the key that tells an inbound event from the same one seen again", () => {
  const sha = randomUUID();
  const checks = (armNumber: number): InboundSeen => ({
    source: "github_read",
    armNumber,
    seen: { kind: "pr_checks", headSha: sha },
  });

  test("the same thing seen for the same arming is the same key", () => {
    expect(inboundDedupeKey(checks(2))).toBe(inboundDedupeKey(checks(2)));
    const slack = { source: "slack", appId: "A1", eventId: "Ev1" } as const;
    expect(inboundDedupeKey(slack)).toBe(inboundDedupeKey({ ...slack }));
  });

  test("checks run again on the same commit after the wait was armed again are a new event", () => {
    expect(inboundDedupeKey(checks(1))).not.toBe(inboundDedupeKey(checks(2)));
  });

  test("the same number from another source, or of another kind, is another key", () => {
    expect(
      inboundDedupeKey({
        source: "github_read",
        armNumber: 1,
        seen: { kind: "pr_review", reviewId: "Ev1" },
      }),
    ).not.toBe(
      inboundDedupeKey({ source: "slack", appId: "1", eventId: "Ev1" }),
    );
    const merged = inboundDedupeKey({
      source: "github_read",
      armNumber: 1,
      seen: { kind: "pr_merged", pullRequestNumber: 412 },
    });
    const reviewed = inboundDedupeKey({
      source: "github_read",
      armNumber: 1,
      seen: { kind: "pr_review", reviewId: "412" },
    });
    expect(merged).not.toBe(reviewed);
  });

  test("a Slack event is told by its app and its id", () => {
    expect(
      inboundDedupeKey({ source: "slack", appId: "A1", eventId: "Ev1" }),
    ).not.toBe(
      inboundDedupeKey({ source: "slack", appId: "A2", eventId: "Ev1" }),
    );
  });

  const read = (
    seen: Extract<InboundSeen, { source: "github_read" }>["seen"],
  ) => inboundDedupeKey({ source: "github_read", armNumber: 1, seen });

  test.each([
    [
      "another review",
      { kind: "pr_review", reviewId: "r1" },
      { kind: "pr_review", reviewId: "r2" },
    ],
    [
      "another head commit",
      { kind: "pr_checks", headSha: "head-a" },
      { kind: "pr_checks", headSha: "head-b" },
    ],
    [
      "another pull request",
      { kind: "pr_merged", pullRequestNumber: 412 },
      { kind: "pr_merged", pullRequestNumber: 413 },
    ],
  ] as const)(
    "of one arming and one kind, %s is another key",
    (_what, first, second) => {
      expect(read(first)).not.toBe(read(second));
    },
  );

  test("a delimiter inside an id never makes two different pairs one key", () => {
    const slack = (appId: string, eventId: string) =>
      inboundDedupeKey({ source: "slack", appId, eventId });
    expect(slack('A","E', "x")).not.toBe(slack("A", 'E","x'));
    expect(slack("A:E", "x")).not.toBe(slack("A", "E:x"));
    expect(slack('A","E', "x")).toBe('["slack","A\\",\\"E","x"]');
    expect(slack("A", 'E","x')).toBe('["slack","A","E\\",\\"x"]');
    expect(read({ kind: "pr_review", reviewId: '5"]' })).toBe(
      '["github_read",1,"pr_review","5\\"]"]',
    );
  });

  test("a key names its source, so the keys of two sources are told apart in the key itself", () => {
    expect(
      inboundDedupeKey({ source: "slack", appId: "A1", eventId: "Ev1" }),
    ).toBe('["slack","A1","Ev1"]');
    expect(read({ kind: "pr_merged", pullRequestNumber: 412 })).toBe(
      '["github_read",1,"pr_merged","412"]',
    );
    expect(
      inboundDedupeKey({
        source: "werft_push",
        armNumber: 1,
        pushIntentId: "p1",
      }),
    ).toBe('["werft_push",1,"p1"]');
  });

  test("an inbound event's kinds are the words a wait waits for", () => {
    expect(INBOUND_KIND_VALUES).toEqual(WAIT_TARGET_KIND_VALUES);
  });
});
