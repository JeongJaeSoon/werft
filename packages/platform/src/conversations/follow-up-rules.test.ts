import { describe, expect, test } from "bun:test";
import { SCHEDULED_TURN_GRACE_MS } from "@werft-ai/contracts";
import { ROUTINE_RUN_GRACE_MS } from "../routines/routine-pass.ts";
import {
  FOLLOW_UP_THREAD_QUIET_MS,
  type FollowUpThreadEvent,
  type FollowUpTry,
  followUpChainTimes,
  followUpChainWaits,
  followUpHold,
  followUpNext,
  followUpSetting,
  followUpThreadQuiet,
  WOKEN_TURN_REARM,
} from "./follow-up-rules.ts";

type SettingInput = Parameters<typeof followUpSetting>[0];

const now = Date.UTC(2026, 11, 16, 9);
const call: SettingInput = {
  requesterKind: "slack_user",
  turn: "called",
  place: "channel",
  sharing: "internal",
  author: "member",
  agentBudgetTakes: true,
  thread: [],
  lastPersonAt: now - 60_000,
  now,
};

const person: FollowUpThreadEvent = { by: "person" };
const quiet: FollowUpThreadEvent = {
  by: "woken_turn",
  decision: "no_reply",
  answerText: null,
};
const said = (answerText: string): FollowUpThreadEvent => ({
  by: "woken_turn",
  decision: "reply",
  answerText,
});

describe("which turn may set a follow-up", () => {
  test("a person's call in a channel thread sets one, from Slack or the web", () => {
    expect(followUpSetting(call)).toEqual({ outcome: "set" });
    expect(followUpSetting({ ...call, requesterKind: "user" })).toEqual({
      outcome: "set",
    });
  });

  test("a turn no person called is refused: a Slack bot, an unasked turn, a routine, an operator", () => {
    const refusals: [Partial<SettingInput>, string][] = [
      [{ requesterKind: "slack_bot" }, "tool_not_allowed"],
      [{ requesterKind: "agent", turn: "unasked" }, "tool_not_allowed"],
      [{ requesterKind: "slack_user", turn: "unasked" }, "tool_not_allowed"],
      [{ requesterKind: "routine", turn: "woken" }, "tool_not_allowed"],
      [{ requesterKind: "operator" }, "tool_not_allowed"],
      [{ requesterKind: "agent", turn: "called" }, "tool_not_allowed"],
      [{ requesterKind: "slack_user", turn: "woken" }, "tool_not_allowed"],
    ];
    for (const [change, reason] of refusals) {
      expect(followUpSetting({ ...call, ...change })).toEqual({
        outcome: "refused",
        reason,
      } as never);
    }
  });

  test("a DM, in Slack or the web, is refused for now", () => {
    for (const requesterKind of ["slack_user", "user"] as const) {
      expect(followUpSetting({ ...call, requesterKind, place: "dm" })).toEqual({
        outcome: "refused",
        reason: "dm_not_supported",
      });
    }
  });

  test("a channel shared outside, a guest's or another organization's call, or an audience not known is refused", () => {
    const refusals: [Partial<SettingInput>, string][] = [
      [{ sharing: "external" }, "external_shared_channel"],
      [{ sharing: null }, "audience_unconfirmed"],
      [{ author: "guest" }, "guest_author"],
      [{ author: "external" }, "external_author"],
      [{ author: null }, "audience_unconfirmed"],
    ];
    for (const [change, reason] of refusals) {
      expect(followUpSetting({ ...call, ...change })).toEqual({
        outcome: "refused",
        reason,
      } as never);
    }
  });

  test("an agent's budget that takes no work of its own is refused", () => {
    expect(followUpSetting({ ...call, agentBudgetTakes: false })).toEqual({
      outcome: "refused",
      reason: "budget_refused",
    });
  });
});

describe("a chain of woken turns", () => {
  const woken: SettingInput = {
    ...call,
    requesterKind: "agent",
    turn: "woken",
  };

  test("after a person's post the chain is 0", () => {
    expect(followUpChainTimes([])).toBe(0);
    expect(followUpChainTimes([person])).toBe(0);
    expect(followUpChainTimes([quiet, quiet, quiet, person])).toBe(0);
    expect(followUpChainTimes([quiet, quiet, person, quiet])).toBe(1);
  });

  test("a woken turn sets the next one; the same shape a third time waits for a person, never a person's call", () => {
    expect(WOKEN_TURN_REARM).toEqual({ waitsForPersonAt: 3 });
    expect(
      followUpSetting({ ...woken, thread: [person, quiet, quiet] }),
    ).toEqual({ outcome: "set" });
    expect(
      followUpSetting({ ...woken, thread: [person, quiet, quiet, quiet] }),
    ).toEqual({ outcome: "refused", reason: "waits_for_person" });
    expect(
      followUpSetting({
        ...woken,
        thread: [quiet, quiet, quiet, person],
      }),
    ).toEqual({ outcome: "set" });
    expect(
      followUpSetting({ ...call, thread: [person, quiet, quiet, quiet] }),
    ).toEqual({ outcome: "set" });
  });

  test("replies compare as plain text; a proposal, a turn with no decision or another answer breaks the chain", () => {
    expect(
      followUpChainTimes([
        said("Not merged yet <@U1>"),
        said("Not merged   yet https://x.test/pr/1"),
        said("Not merged yet"),
      ]),
    ).toBe(3);
    expect(followUpChainTimes([quiet, said("Not merged yet"), quiet])).toBe(1);
    expect(
      followUpChainTimes([said("Not merged yet"), said("Merged, closing")]),
    ).toBe(1);
    const proposed: FollowUpThreadEvent = {
      by: "woken_turn",
      decision: "propose_task",
      answerText: null,
    };
    const failed: FollowUpThreadEvent = {
      by: "woken_turn",
      decision: null,
      answerText: null,
    };
    expect(followUpChainTimes([quiet, quiet, proposed])).toBe(0);
    expect(followUpChainTimes([quiet, proposed, quiet, quiet])).toBe(2);
    expect(followUpChainTimes([quiet, failed, quiet])).toBe(1);
    expect(
      followUpChainTimes([
        said("Not merged yet"),
        said("Not merged yet"),
        {
          by: "woken_turn",
          decision: "propose_task",
          answerText: "Not merged yet",
        },
      ]),
    ).toBe(0);
  });

  test("a chain of one shape wakes exactly three times, then waits", () => {
    const thread: FollowUpThreadEvent[] = [person];
    let wakes = 0;
    // A person's turn sets the first; each woken turn stays quiet and sets the next.
    let pending = followUpSetting({ ...call, thread }).outcome === "set";
    // The bound keeps a regressed rule from hanging the test; going past it fails the next assertion.
    while (pending && wakes < 10 && !followUpChainWaits(thread)) {
      wakes += 1;
      pending = followUpSetting({ ...woken, thread }).outcome === "set";
      thread.push(quiet);
    }
    expect(wakes).toBe(3);
    expect(followUpChainWaits(thread)).toBe(true);
  });

  test("a week with no person's post holds the chain, to the millisecond; no person's post known is quiet", () => {
    const week = 7 * 24 * 60 * 60_000;
    expect(FOLLOW_UP_THREAD_QUIET_MS).toBe(week);
    expect(followUpThreadQuiet(now - week + 1, now)).toBe(false);
    expect(followUpThreadQuiet(now - week, now)).toBe(true);
    expect(followUpThreadQuiet(null, now)).toBe(true);
    expect(
      followUpSetting({ ...woken, thread: [person], lastPersonAt: now - week }),
    ).toEqual({ outcome: "refused", reason: "thread_quiet" });
    expect(
      followUpSetting({
        ...woken,
        thread: [person],
        lastPersonAt: now - week + 1,
      }),
    ).toEqual({ outcome: "set" });
    expect(
      followUpSetting({ ...woken, thread: [person], lastPersonAt: null }),
    ).toEqual({ outcome: "refused", reason: "thread_quiet" });
  });

  test("one a person set is never held, however quiet the thread or long the chain", () => {
    for (const lastPersonAt of [null, now - 30 * FOLLOW_UP_THREAD_QUIET_MS]) {
      const held = {
        thread: [person, quiet, quiet, quiet],
        lastPersonAt,
        now,
      };
      expect(followUpHold({ ...held, armedBy: "person" })).toBeNull();
      expect(followUpSetting({ ...call, ...held })).toEqual({ outcome: "set" });
    }
  });

  test("a chain both three times one shape and a week quiet is held for the three times", () => {
    const both = {
      armedBy: "woken",
      thread: [person, quiet, quiet, quiet],
      lastPersonAt: now - FOLLOW_UP_THREAD_QUIET_MS,
      now,
    } as const;
    expect(followUpHold(both)).toBe("waits_for_person");
    expect(followUpHold({ ...both, thread: [person, quiet, quiet] })).toBe(
      "thread_quiet",
    );
    expect(followUpHold({ ...both, lastPersonAt: now - 60_000 })).toBe(
      "waits_for_person",
    );
    expect(
      followUpHold({ ...both, thread: [person], lastPersonAt: now - 60_000 }),
    ).toBeNull();
  });

  test("when woken turns may not set one, every woken turn is refused", () => {
    expect(followUpSetting({ ...woken, thread: [person] }, "never")).toEqual({
      outcome: "refused",
      reason: "tool_not_allowed",
    });
    expect(followUpChainWaits([quiet, quiet, quiet], "never")).toBe(false);
    expect(followUpSetting(call, "never")).toEqual({ outcome: "set" });
  });
});

describe("a due follow-up's next step", () => {
  const due = Date.UTC(2026, 11, 16, 9);
  const tried = (change: Partial<FollowUpTry>): FollowUpTry => ({
    attempt: 1,
    state: "no_decision",
    queued: false,
    endReason: "not_taken",
    ...change,
  });

  test("the grace is the routine's, one value", () => {
    expect(SCHEDULED_TURN_GRACE_MS).toBe(600_000);
    expect(ROUTINE_RUN_GRACE_MS).toBe(SCHEDULED_TURN_GRACE_MS);
  });

  test("before its time it waits; at it, or late within 10 minutes, it is queued", () => {
    expect(followUpNext(null, due - 1, due)).toEqual({ do: "wait" });
    expect(followUpNext(null, due, due)).toEqual({ do: "queue", attempt: 1 });
    expect(followUpNext(null, due + SCHEDULED_TURN_GRACE_MS - 1, due)).toEqual({
      do: "queue",
      attempt: 1,
    });
  });

  test("a try the line ended untaken within 10 minutes is queued again at the back", () => {
    for (const endReason of ["not_taken", "stale", null]) {
      expect(followUpNext(tried({ endReason }), due + 60_000, due)).toEqual({
        do: "queue",
        attempt: 2,
      });
    }
    expect(
      followUpNext(
        tried({ state: "running", queued: false, endReason: null, attempt: 2 }),
        due + 60_000,
        due,
      ),
    ).toEqual({ do: "queue", attempt: 3 });
  });

  test("past 10 minutes late it is the server's down time, never run late", () => {
    expect(followUpNext(null, due + SCHEDULED_TURN_GRACE_MS, due)).toEqual({
      do: "server_down",
    });
    expect(followUpNext(tried({}), due + SCHEDULED_TURN_GRACE_MS, due)).toEqual(
      { do: "server_down" },
    );
  });

  test("a try still in the line waits; one that ran, decided or failed, is the follow-up woken", () => {
    expect(
      followUpNext(
        tried({ state: "running", queued: true, endReason: null }),
        due + 60_000,
        due,
      ),
    ).toEqual({ do: "wait" });
    expect(
      followUpNext(
        tried({ state: "decided", endReason: null }),
        due + SCHEDULED_TURN_GRACE_MS * 2,
        due,
      ),
    ).toEqual({ do: "woken" });
    expect(
      followUpNext(tried({ endReason: "turn_limit" }), due + 60_000, due),
    ).toEqual({ do: "woken" });
  });

  test("one that decided waits for its answer to reach the thread, no longer than 10 minutes", () => {
    const answering = tried({
      state: "decided",
      endReason: null,
      underWay: true,
    });
    const end = due + SCHEDULED_TURN_GRACE_MS;
    expect(followUpNext(answering, end - 1, due)).toEqual({ do: "wait" });
    expect(followUpNext(answering, end, due)).toEqual({ do: "woken" });
  });
});
