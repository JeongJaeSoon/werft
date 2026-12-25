import { describe, expect, test } from "bun:test";
import {
  HANDOFF_STATE_VALUES,
  type HandoffEndReason,
  type HandoffState,
  handoffIdSchema,
} from "@werft-ai/contracts";
import {
  type HandingTurn,
  type HandoffReturn,
  handOffRefusal,
  handoffMoveAllowed,
  handoffTalkVerdict,
  returnsDue,
} from "./handoff-rules.ts";

const allowed: HandingTurn = {
  handed: false,
  begunByPerson: true,
  wokenBy: "person",
  place: "other",
  readers: "company",
  readsOpen: true,
};

describe("handOffRefusal", () => {
  test("a person's turn, and one an answer woke, hand work on", () => {
    expect(handOffRefusal(allowed)).toBeNull();
    expect(handOffRefusal({ ...allowed, wokenBy: "handoff" })).toBeNull();
  });

  test.each([
    ["handed_work", { handed: true }],
    ["not_asked_by_person", { begunByPerson: false }],
    ["not_asked_by_person", { begunByPerson: false, wokenBy: "handoff" }],
    ["not_a_person_turn", { wokenBy: "other" }],
    ["web_conversation", { place: "web_conversation" }],
    ["shared_channel", { readers: "shared" }],
    ["shared_channel", { readers: "unknown" }],
    ["read_elsewhere", { readsOpen: false }],
  ] as const)("%s", (reason, turn) => {
    expect(handOffRefusal({ ...allowed, ...turn })).toBe(reason);
  });
});

test("a handoff makes only the moves listed", () => {
  const moves = HANDOFF_STATE_VALUES.flatMap((from) =>
    HANDOFF_STATE_VALUES.filter((to) => handoffMoveAllowed(from, to)).map(
      (to) => `${from} -> ${to}`,
    ),
  );
  expect(moves).toEqual([
    "opening -> working",
    "opening -> ended",
    "working -> asking",
    "working -> held",
    "working -> ended",
    "asking -> working",
    "asking -> ended",
    "held -> working",
    "held -> ended",
  ]);
});

describe("returnsDue", () => {
  const back = (
    state: HandoffState,
    endReason: HandoffEndReason | null = null,
    told = false,
  ): HandoffReturn => ({
    id: handoffIdSchema.parse(crypto.randomUUID()),
    state,
    endReason,
    told,
  });

  test("results wait until every handoff of the turn has ended, then come together", () => {
    const one = back("ended", "done");
    const two = back("working");
    expect(returnsDue([one, two])).toEqual([]);
    const ended = { ...two, state: "ended", endReason: "done" } as const;
    expect(returnsDue([one, ended])).toEqual([one.id, two.id]);
  });

  test.each([
    "declined",
    "agent_unavailable",
    "agent_paused",
    "no_budget",
    "asker_gone",
    "could_not_start",
    "failed",
    "stopped",
  ] as const)("%s comes at once, and leaves the results behind", (reason) => {
    const gone = back("ended", reason);
    expect(returnsDue([back("ended", "done"), gone, back("working")])).toEqual([
      gone.id,
    ]);
  });

  test("a question comes at once, and once", () => {
    const asked = back("asking");
    expect(returnsDue([asked, back("working")])).toEqual([asked.id]);
    expect(returnsDue([{ ...asked, told: true }, back("working")])).toEqual([]);
  });

  test("what is held wakes no one and keeps the results back", () => {
    expect(returnsDue([back("held"), back("ended", "done")])).toEqual([]);
  });

  test.each(["giver_stopped", "source_deleted"] as const)(
    "%s is told to no one, and does not hold the others back",
    (reason) => {
      const done = back("ended", "done");
      expect(returnsDue([back("ended", reason)])).toEqual([]);
      expect(returnsDue([back("ended", reason), done])).toEqual([done.id]);
    },
  );
});

describe("handoffTalkVerdict", () => {
  const now = new Date();
  const minutesAgo = (minutes: number) =>
    new Date(now.getTime() - minutes * 60_000);
  const talk = {
    now,
    exchanges: [],
    askingSince: null,
    workedMs: 0,
  };
  const same = { said: "Review PR 12", back: "Which repository?" };

  test("the same words both ways three times wait for a person", () => {
    expect(handoffTalkVerdict({ ...talk, exchanges: [same, same] })).toBe(
      "run",
    );
    expect(handoffTalkVerdict({ ...talk, exchanges: [same, same, same] })).toBe(
      "wait_for_person",
    );
  });

  test("other words between do not add up", () => {
    const other = { said: "It is werft", back: "Which branch?" };
    const third = { said: "main", back: "Which commit?" };
    expect(
      handoffTalkVerdict({ ...talk, exchanges: [same, same, other, third] }),
    ).toBe("run");
  });

  test("thirty quiet minutes wait for a person; the receiver's working time is not quiet", () => {
    expect(handoffTalkVerdict({ ...talk, askingSince: minutesAgo(29) })).toBe(
      "run",
    );
    expect(handoffTalkVerdict({ ...talk, askingSince: minutesAgo(30) })).toBe(
      "wait_for_person",
    );
    expect(
      handoffTalkVerdict({
        ...talk,
        askingSince: minutesAgo(90),
        workedMs: 61 * 60_000,
      }),
    ).toBe("run");
  });
});
