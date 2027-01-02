import { describe, expect, test } from "bun:test";
import {
  HANDOFF_STATE_VALUES,
  type HandoffEndReason,
  type HandoffState,
  handoffIdSchema,
  type RequesterAuth,
  requesterAuthSchema,
} from "@werft-ai/contracts";
import {
  HANDOFF_WAKE_AGAIN_FOR_MS,
  type HandingTurn,
  type HandoffReturn,
  handOffRefusal,
  handoffMoveAllowed,
  handoffTalkVerdict,
  handoffWakeMove,
  returnsDue,
  toldCovers,
  turnBegunBy,
} from "./handoff-rules.ts";

const allowed: HandingTurn = {
  handed: false,
  assistantTalk: false,
  begunByPerson: true,
  personLinked: true,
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
    ["assistant", { assistantTalk: true }],
    ["handed_work", { handed: true }],
    ["not_asked_by_person", { begunByPerson: false }],
    ["not_asked_by_person", { begunByPerson: false, wokenBy: "handoff" }],
    ["not_a_person_turn", { wokenBy: "other" }],
    ["web_conversation", { place: "web_conversation" }],
    ["account_not_linked", { personLinked: false }],
    ["shared_channel", { readers: "shared" }],
    ["shared_channel", { readers: "unknown" }],
    ["read_elsewhere", { readsOpen: false }],
  ] as const)("%s", (reason, turn) => {
    expect(handOffRefusal({ ...allowed, ...turn })).toBe(reason);
  });
});

describe("[보안] turnBegunBy", () => {
  const id = () => crypto.randomUUID();
  const auth = (value: Record<string, unknown>) =>
    requesterAuthSchema.parse(value);
  const web = { method: "web_session", web_session_id: id() };
  const slack = {
    method: "slack_link",
    installation_id: id(),
    linked_account_id: id(),
    linked_account_revision: 1,
  };
  const wait = (requester_kind: string) =>
    auth({
      method: "wait",
      wait_id: id(),
      root: {
        requester_kind,
        requester_id: id(),
        requester_auth: null,
        via: [],
      },
    });
  const begunBy = (kind: string | null, by: RequesterAuth | null) => {
    const { begunByPerson, wokenBy } = turnBegunBy({ kind, auth: by });
    return [begunByPerson, wokenBy];
  };

  test("a person signed in on the web or known by their Slack account begins work", () => {
    expect(begunBy("user", auth(web))).toEqual([true, "person"]);
    expect(begunBy("user", auth(slack))).toEqual([true, "person"]);
  });

  test("a key, a routine and an unknown requester do not", () => {
    const key = auth({ method: "service_key" });
    expect(begunBy("user", key)).toEqual([false, "person"]);
    expect(begunBy("routine", auth({ method: "routine" }))[0]).toBe(false);
    expect(begunBy("agent", auth(web))[0]).toBe(false);
    expect(begunBy("user", null)[0]).toBe(false);
    expect(begunBy(null, null)[0]).toBe(false);
  });

  test("what came back wakes a turn that is still the person's", () => {
    const via = [{ kind: "agent", id: id() }];
    expect(begunBy("user", auth({ ...web, via }))).toEqual([true, "handoff"]);
    expect(begunBy("user", auth({ ...web, via: [] }))).toEqual([
      true,
      "person",
    ]);
  });

  test("a wait wakes a turn no person asked for just now, whoever armed it", () => {
    expect(begunBy("agent", wait("user"))).toEqual([true, "other"]);
    expect(begunBy("agent", wait("routine"))).toEqual([false, "other"]);
  });

  test("a turn a comment on GitHub asked for hands nothing on, nor does one woken for it", () => {
    const mention_id = id();
    const root = {
      requester_kind: "user",
      requester_id: id(),
      requester_auth: null,
      via: [],
      mention_id,
    };
    for (const by of [
      auth({ method: "github_mention", mention_id, root }),
      auth({ method: "wait", wait_id: id(), root }),
    ]) {
      const begun = turnBegunBy({ kind: "agent", auth: by });
      expect(handOffRefusal({ ...allowed, ...begun })).toBe(
        "not_a_person_turn",
      );
    }
  });
});

test("[보안] words told of channels go only where all of them were told of", () => {
  const some = { channels: ["C0A", "C0B"] };
  const unnamed = { channels: null };
  expect(toldCovers(null, null)).toBe(true);
  expect(toldCovers(some, null)).toBe(true);
  expect(toldCovers(some, { channels: ["C0B"] })).toBe(true);
  expect(toldCovers(unnamed, some)).toBe(true);
  expect(toldCovers(unnamed, unnamed)).toBe(true);
  expect(toldCovers(null, some)).toBe(false);
  expect(toldCovers(some, { channels: ["C0B", "C0C"] })).toBe(false);
  expect(toldCovers(some, unnamed)).toBe(false);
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
    piece: false,
    told,
  });

  test("results wait until none of the turn's handoffs is worked on, then come together", () => {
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

  test.each(["declined", "failed", "stopped", "no_budget"] as const)(
    "a piece of the agent's own work that is %s waits for the rest, and a question does not",
    (reason) => {
      const gone = { ...back("ended", reason), piece: true };
      const going = { ...back("working"), piece: true };
      const asks = { ...back("asking"), piece: true };
      expect(returnsDue([gone, going])).toEqual([]);
      expect(returnsDue([gone, going, asks])).toEqual([asks.id]);
      const done = { ...going, state: "ended", endReason: "done" } as const;
      expect(returnsDue([gone, done])).toEqual([gone.id, done.id]);
    },
  );

  test("a question comes at once, and once", () => {
    const asked = back("asking");
    expect(returnsDue([asked, back("working")])).toEqual([asked.id]);
    expect(returnsDue([{ ...asked, told: true }, back("working")])).toEqual([]);
  });

  test.each(["asking", "held"] as const)(
    "one that is %s comes once, and keeps no result back",
    (state) => {
      const waits = back(state);
      const done = back("ended", "done");
      expect(returnsDue([waits, done])).toEqual([waits.id, done.id]);
      const told = { ...waits, told: true };
      expect(returnsDue([told, done])).toEqual([done.id]);
      expect(returnsDue([told, done, back("opening")])).toEqual([]);
    },
  );

  test("an end already told does not hold the others back", () => {
    const done = back("ended", "done");
    expect(returnsDue([back("ended", "stopped", true), done])).toEqual([
      done.id,
    ]);
  });
});

describe("handoffWakeMove", () => {
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const againInMs = 5 * 60_000;
  const wake = {
    failures: 0,
    now,
    endedAt: ago(1_000),
    firstWokenAt: ago(2_000),
    againInMs,
  };

  test("one that decided took what it was told, and one a person ended is left", () => {
    expect(handoffWakeMove({ ...wake, end: "done", failures: 1 })).toEqual({
      state: "taken",
      failures: 1,
    });
    expect(handoffWakeMove({ ...wake, end: "stopped" })).toEqual({
      state: "given_up",
      failures: 0,
    });
  });

  test("one that failed is followed at once, until the third", () => {
    const failed = (failures: number) =>
      handoffWakeMove({ ...wake, end: "failed", failures });
    expect(failed(0)).toEqual({ state: "again", failures: 1 });
    expect(failed(1)).toEqual({ state: "again", failures: 2 });
    expect(failed(2)).toEqual({ state: "given_up", failures: 3 });
  });

  test.each(["not_run", "budget"] as const)(
    "%s waits and counts as no failure; after an hour one not run is left, one the budget refused is not",
    (end) => {
      expect(handoffWakeMove({ ...wake, end, failures: 2 })).toBeNull();
      const waited = { ...wake, end, failures: 2, endedAt: ago(againInMs) };
      expect(handoffWakeMove(waited)).toEqual({ state: "again", failures: 2 });
      expect(
        handoffWakeMove({
          ...waited,
          firstWokenAt: ago(HANDOFF_WAKE_AGAIN_FOR_MS),
        }),
      ).toEqual({
        state: end === "budget" ? "again" : "given_up",
        failures: 2,
      });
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
