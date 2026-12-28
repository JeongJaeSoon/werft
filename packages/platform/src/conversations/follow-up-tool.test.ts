import { describe, expect, test } from "bun:test";
import type {
  ConversationId,
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  SlackChannelSharing,
  SlackUserKind,
} from "@werft-ai/contracts";
import type { FollowUpToolArgs } from "@werft-ai/contracts/follow-ups";
import { FOLLOW_UP_WAKING } from "./follow-up-pass.ts";
import { createFollowUpTool, type FollowUpChain } from "./follow-up-tool.ts";
import type {
  ConversationReadToolStore,
  ConversationToolAdmission,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import type {
  FollowUpArm,
  FollowUpArmInput,
  FollowUpArming,
  FollowUpCancelInput,
  FollowUpRecord,
} from "./ports/follow-up-store.ts";
import type { ConversationRuntimeToken } from "./ports/runtime-token-store.ts";

const id = () => crypto.randomUUID();
const NOW = Date.parse("2026-12-16T09:00:00.000Z");
const SET: FollowUpToolArgs = {
  action: "set",
  after_minutes: 60,
  note: "Check whether the PR was reviewed.",
};
const TAKES = {
  limit: { costUsd: 100 },
  usage: { costUsd: { agentStopped: false } },
};

function turnOf(
  requester: { kind: string; id: string },
  place: ConversationToolTurn["place"] = {
    kind: "channel",
    teamId: "T1",
    channelId: "C1",
    private: false,
  },
): ConversationToolTurn {
  return {
    turnId: id() as ConversationTurnId,
    workspaceId: id(),
    agentId: id(),
    conversationId: id() as ConversationId,
    topicId: id() as ConversationTopicId,
    requester,
    installationId: id(),
    place,
    thread: null,
  };
}

const person = () => turnOf({ kind: "user", id: id() });
const agentTurn = () => turnOf({ kind: "agent", id: id() });

function rig(
  turn: ConversationToolTurn,
  options: {
    admission?: ConversationToolAdmission;
    arming?: Partial<FollowUpArming> | null;
    sharing?: SlackChannelSharing | null | "unbound";
    budget?: typeof TAKES | null;
    arm?: (input: FollowUpArmInput) => FollowUpArm;
    /** One is open in the thread: the asker's, or someone else's. */
    /** `in_session`: theirs, held by the thread's session. */
    open?: "theirs" | "another's" | "in_session";
    chain?: FollowUpChain;
    token?: ConversationRuntimeToken;
    /** The asker's, as Slack says; not known when left out. */
    timeZone?: string;
    now?: number;
    /** `built`: as the constant of this build has it. */
    waking?: typeof FOLLOW_UP_WAKING | "built";
  } = {},
) {
  const seen = {
    admitted: [] as string[],
    admit: [] as Parameters<ConversationReadToolStore["admit"]>[0][],
    arming: [] as { workspaceId: string; turnId: string }[],
    budgetOf: [] as [string, string][],
    armingRead: 0,
    armed: [] as FollowUpArmInput[],
    cancelled: [] as FollowUpCancelInput[],
    zonesOf: [] as unknown[],
  };
  const at = options.now ?? NOW;
  const arming: FollowUpArming | null =
    options.arming === null
      ? null
      : {
          wokenFor: null,
          sourceTs: "1765875600.000100",
          authorKind: "member" as SlackUserKind,
          ...options.arming,
        };
  const tool = createFollowUpTool({
    store: {
      admit: async (input) => {
        seen.admitted.push(input.tool);
        seen.admit.push(input);
        return options.admission ?? { outcome: "admitted", turn };
      },
    },
    followUps: {
      armingOf: async (input) => {
        seen.arming.push(input);
        seen.armingRead += 1;
        return arming;
      },
      armAtomic: async (input) => {
        seen.armed.push(input);
        return (
          options.arm?.(input) ?? {
            outcome: "armed",
            followUp: {
              dueAt: at + input.afterMinutes * 60_000,
            } as FollowUpRecord,
            replacedNote: null,
          }
        );
      },
      cancelAtomic: async (input) => {
        seen.cancelled.push(input);
        return options.open === "theirs"
          ? { followUp: {} as FollowUpRecord, turn: "none" }
          : null;
      },
      cancelInSession: async () => options.open === "in_session",
      openIn: async () => options.open !== undefined,
    },
    sharingOf: async () =>
      options.sharing === undefined ? "internal" : options.sharing,
    budgets: {
      get: async (workspaceId, agentId) => {
        seen.budgetOf.push([workspaceId, agentId]);
        return (options.budget === undefined ? TAKES : options.budget) as never;
      },
    },
    chains: {
      chainOf: async () => options.chain ?? { thread: [], lastPersonAt: NOW },
    },
    ...(options.waking === "built" ? {} : { waking: options.waking ?? "on" }),
    timeZoneOf: async (asker) => {
      seen.zonesOf.push(asker);
      return options.timeZone ?? null;
    },
    now: () => new Date(at),
  });
  const call = (args: FollowUpToolArgs, localUntil?: true) =>
    tool.call({
      runtimeId: id() as ConversationRuntimeId,
      turnId: turn.turnId,
      leaseId: id() as ConversationTurnLeaseId,
      args,
      ...(localUntil && { localUntil }),
      ...(options.token === undefined ? {} : { token: options.token }),
    });
  return { call, seen };
}

describe("a person's call in a channel's thread", () => {
  test("sets the thread's follow-up: the one who asked, the post it rests on, the time and the note", async () => {
    const turn = person();
    const { call, seen } = rig(turn);
    expect(await call(SET)).toEqual({
      outcome: "set",
      due_at: new Date(NOW + 60 * 60_000).toISOString(),
      replaced_note: null,
    });
    expect(seen.admitted).toEqual(["set_follow_up"]);
    expect(seen.armed).toHaveLength(1);
    expect(seen.armed[0]).toMatchObject({
      workspaceId: turn.workspaceId,
      armedTurnId: turn.turnId,
      askedBy: { kind: "user", id: turn.requester.id },
      sourceTs: "1765875600.000100",
      afterMinutes: 60,
      note: SET.note,
    });
  });

  test("a Slack person's call is set as theirs", async () => {
    const turn = turnOf({ kind: "slack_user", id: "U123" });
    const { call, seen } = rig(turn);
    expect((await call(SET)).outcome).toBe("set");
    expect(seen.armed[0]?.askedBy).toEqual({ kind: "slack_user", id: "U123" });
  });

  test("hands back the note of the one it replaced in the thread", async () => {
    const { call } = rig(person(), {
      arm: () => ({
        outcome: "armed",
        followUp: { dueAt: NOW + 60_000 } as FollowUpRecord,
        replacedNote: "Look at the deploy.",
      }),
    });
    expect(await call(SET)).toMatchObject({
      outcome: "set",
      replaced_note: "Look at the deploy.",
    });
  });

  test("set again for another time with its own note, it hands back no note to fold in", async () => {
    const { call } = rig(person(), {
      arm: () => ({
        outcome: "armed",
        followUp: { dueAt: NOW + 60_000 } as FollowUpRecord,
        replacedNote: SET.note,
      }),
    });
    expect(await call(SET)).toMatchObject({ replaced_note: null });
  });

  test("a runtime that takes it is told now and the time set on the asker's clock, where the date is not UTC's; in UTC, and saying so, when theirs is not known", async () => {
    // 08:00 on the 28th in Tokyo; nine there the next day is 25 hours on.
    const now = Date.parse("2026-12-27T23:00:00.000Z");
    const nine = { ...SET, after_minutes: 25 * 60 };
    const turn = person();
    const { call, seen } = rig(turn, { timeZone: "Asia/Tokyo", now });
    const set = {
      outcome: "set",
      due_at: "2026-12-29T00:00:00.000Z",
      replaced_note: null,
    } as const;
    // One of an older build, which refuses a field it does not know.
    expect(await call(nine)).toEqual(set);
    expect(seen.zonesOf).toEqual([]);
    expect(await call(nine, true)).toEqual({
      ...set,
      now_local: "2026-12-28 08:00 (Asia/Tokyo)",
      due_local: "2026-12-29 09:00 (Asia/Tokyo)",
    });
    expect(seen.zonesOf).toEqual([
      {
        workspaceId: turn.workspaceId,
        agentId: turn.agentId,
        askedBy: { kind: "user", id: turn.requester.id },
      },
    ]);
    expect(await rig(person(), { now }).call(nine, true)).toEqual({
      ...set,
      now_local: "2026-12-27 23:00 (UTC)",
      due_local: "2026-12-29 00:00 (UTC)",
    });
  });

  test("a person's own may come within the hour", async () => {
    const { call, seen } = rig(person());
    expect((await call({ ...SET, after_minutes: 1 })).outcome).toBe("set");
    expect(seen.armed).toHaveLength(1);
  });

  test("the store is asked about the turn's own workspace and agent, under the runtime's token", async () => {
    const turn = person();
    const token = { id: id(), seat: "seat-a", origin: "env" as const };
    const { call, seen } = rig(turn, { token });
    expect((await call(SET)).outcome).toBe("set");
    expect(seen.admit[0]?.token).toEqual(token);
    expect(seen.arming).toEqual([
      { workspaceId: turn.workspaceId, turnId: turn.turnId },
    ]);
    expect(seen.budgetOf).toEqual([[turn.workspaceId, turn.agentId]]);
    expect(seen.armed[0]?.holder.token).toEqual(token);
  });

  test("365 days ahead is set; a minute past it is refused with the latest time, and nothing is written", async () => {
    const year = 365 * 24 * 60;
    const within = rig(person());
    expect((await within.call({ ...SET, after_minutes: year })).outcome).toBe(
      "set",
    );
    const past = rig(person());
    expect(await past.call({ ...SET, after_minutes: year + 1 })).toEqual({
      outcome: "refused",
      reason: "too_far",
      latest_at: new Date(NOW + year * 60_000).toISOString(),
    });
    expect(past.seen.armed).toEqual([]);
  });

  test("cancels the thread's open follow-up as the agent, and says when none was set", async () => {
    const turn = person();
    const open = rig(turn, { open: "theirs" });
    expect(await open.call({ action: "cancel" })).toEqual({
      outcome: "cancelled",
    });
    expect(open.seen.cancelled).toEqual([
      {
        workspaceId: turn.workspaceId,
        target: {
          agentId: turn.agentId,
          topicId: turn.topicId,
          asker: {
            askedBy: { kind: "user", id: turn.requester.id },
            turnId: turn.turnId,
          },
        },
        by: { kind: "agent" },
      },
    ]);
    // Theirs is off, whichever of the two in the thread holds it.
    expect(
      await rig(turn, { open: "in_session" }).call({ action: "cancel" }),
    ).toEqual({ outcome: "cancelled" });
    const none = rig(turn);
    expect(await none.call({ action: "cancel" })).toEqual({
      outcome: "none_set",
    });
    expect(none.seen.armed).toEqual([]);
  });

  test("another person's open one is neither moved nor taken back, and they are told there is one", async () => {
    const { call } = rig(person(), {
      open: "another's",
      arm: () => ({ outcome: "set_by_another" }),
    });
    for (const args of [SET, { action: "cancel" } as const]) {
      expect(await call(args)).toEqual({
        outcome: "refused",
        reason: "set_by_another",
      });
    }
  });
});

describe("while follow-ups are not woken", () => {
  test("a set is refused and writes nothing; one set before is still cancelled", async () => {
    const { call, seen } = rig(person(), {
      waking: "record",
      open: "theirs",
    });
    expect(await call(SET)).toEqual({
      outcome: "refused",
      reason: "tool_not_allowed",
    });
    expect(seen.armed).toEqual([]);
    expect(await call({ action: "cancel" })).toEqual({ outcome: "cancelled" });
    expect(seen.cancelled).toHaveLength(1);
  });

  test("the tool built with no word of its own goes by the constant, so turning it on lets a set through", async () => {
    const { call } = rig(person(), { waking: "built" });
    expect((await call(SET)).outcome).toBe(
      FOLLOW_UP_WAKING === "on" ? "set" : "refused",
    );
  });
});

describe("a turn that may not set one is refused, and nothing is written", () => {
  test("a Slack bot's, an operator's, an unknown kind's and the agent's unasked turn: tool_not_allowed, set or cancel", async () => {
    for (const turn of [
      turnOf({ kind: "slack_bot", id: "B1" }),
      turnOf({ kind: "operator", id: "me@host" }),
      turnOf({ kind: "routine", id: id() }),
      turnOf({ kind: "toString", id: id() }),
      // The agent's own turn that no follow-up woke: an overheard post's.
      agentTurn(),
    ]) {
      for (const args of [SET, { action: "cancel" } as const]) {
        const { call, seen } = rig(turn);
        expect(await call(args)).toEqual({
          outcome: "refused",
          reason: "tool_not_allowed",
        });
        expect(seen.armed).toEqual([]);
        expect(seen.cancelled).toEqual([]);
      }
    }
  });

  test("a DM's turn: dm_not_supported", async () => {
    const turn = turnOf(
      { kind: "user", id: id() },
      { kind: "dm", personUserId: id() },
    );
    const { call, seen } = rig(turn);
    expect(await call(SET)).toEqual({
      outcome: "refused",
      reason: "dm_not_supported",
    });
    expect(seen.armed).toEqual([]);
  });

  test("where it may not be heard: a shared channel, a channel not bound now, Slack not saying, a guest, a stranger, an author not kept", async () => {
    const cases: [Parameters<typeof rig>[1], string][] = [
      [{ sharing: "external" }, "external_shared_channel"],
      [{ sharing: "unbound" }, "audience_unconfirmed"],
      [{ sharing: null }, "audience_unconfirmed"],
      [{ arming: { authorKind: "guest" } }, "guest_author"],
      [{ arming: { authorKind: "external" } }, "external_author"],
      [{ arming: { authorKind: null } }, "audience_unconfirmed"],
    ];
    for (const [options, reason] of cases) {
      const { call, seen } = rig(person(), options);
      expect(await call(SET)).toEqual({ outcome: "refused", reason });
      expect(seen.armed).toEqual([]);
    }
  });

  test("an agent budget that does not take the agent's own work, or one of 0: budget_refused", async () => {
    for (const options of [
      { budget: null },
      ...[0, 100].map((costUsd) => ({
        budget: {
          limit: { costUsd },
          usage: { costUsd: { agentStopped: true } },
        },
      })),
    ] as Parameters<typeof rig>[1][]) {
      const { call, seen } = rig(person(), options);
      expect(await call(SET)).toEqual({
        outcome: "refused",
        reason: "budget_refused",
      });
      expect(seen.armed).toEqual([]);
    }
  });

  test("a call with no post to rest on is no person's: tool_not_allowed", async () => {
    const { call, seen } = rig(person(), { arming: { sourceTs: null } });
    expect(await call(SET)).toEqual({
      outcome: "refused",
      reason: "tool_not_allowed",
    });
    expect(seen.armed).toEqual([]);
  });

  test("a turn woken by a follow-up a person cancelled: cancelled_by_person", async () => {
    const { call } = rig(person(), {
      arm: () => ({ outcome: "cancelled_by_person" }),
    });
    expect(await call(SET)).toEqual({
      outcome: "refused",
      reason: "cancelled_by_person",
    });
  });
});

describe("a woken turn", () => {
  const asker = { kind: "slack_user" as const, id: "U9" };

  test("a week after a person's last post: refused as thread_quiet and kept held with its note; a moment before it: set for the one who asked first", async () => {
    const week = 7 * 24 * 60 * 60_000;
    const quiet = rig(agentTurn(), {
      arming: { wokenFor: asker },
      chain: { thread: [], lastPersonAt: NOW - week },
    });
    expect(await quiet.call(SET)).toEqual({
      outcome: "refused",
      reason: "thread_quiet",
    });
    expect(quiet.seen.armed).toMatchObject([
      { hold: "thread_quiet", note: SET.note, askedBy: asker },
    ]);
    const heard = rig(agentTurn(), {
      arming: { wokenFor: asker },
      chain: { thread: [], lastPersonAt: NOW - week + 1 },
    });
    expect((await heard.call(SET)).outcome).toBe("set");
    expect(heard.seen.armed).toMatchObject([{ hold: null, askedBy: asker }]);
  });

  test("the same quiet shape three times with no person between: refused as waits_for_person and kept held", async () => {
    const quietTurn = {
      by: "woken_turn",
      decision: "no_reply",
      answerText: null,
    } as const;
    const { call, seen } = rig(agentTurn(), {
      arming: { wokenFor: asker },
      chain: {
        thread: [{ by: "person" }, quietTurn, quietTurn, quietTurn],
        lastPersonAt: NOW,
      },
    });
    expect(await call(SET)).toEqual({
      outcome: "refused",
      reason: "waits_for_person",
    });
    expect(seen.armed).toMatchObject([{ hold: "waits_for_person" }]);
  });

  test("its own next one is an hour from now or later: a sooner one is refused with the earliest time on the asker's clock, and nothing is written", async () => {
    const options = {
      arming: { wokenFor: asker },
      timeZone: "Asia/Tokyo",
    };
    const soon = rig(agentTurn(), options);
    const sooner = { ...SET, after_minutes: 59.9 };
    expect(await soon.call(sooner, true)).toEqual({
      outcome: "refused",
      reason: "too_soon",
      earliest_local: "2026-12-16 19:00 (Asia/Tokyo)",
    });
    expect(soon.seen.zonesOf).toMatchObject([{ askedBy: asker }]);
    expect(await soon.call(sooner)).toEqual({
      outcome: "refused",
      reason: "too_soon",
    });
    expect(soon.seen.armed).toEqual([]);
    expect((await rig(agentTurn(), options).call(SET)).outcome).toBe("set");
  });

  test("its author was judged when the chain began: set with none kept on the woken turn", async () => {
    const { call, seen } = rig(agentTurn(), {
      arming: { wokenFor: asker, authorKind: null },
    });
    expect((await call(SET)).outcome).toBe("set");
    expect(seen.armed).toHaveLength(1);
  });

  test("may cancel its thread's follow-up", async () => {
    const { call, seen } = rig(agentTurn(), {
      arming: { wokenFor: asker },
      open: "theirs",
    });
    expect(await call({ action: "cancel" })).toEqual({ outcome: "cancelled" });
    expect(seen.cancelled).toMatchObject([
      { target: { asker: { askedBy: asker } } },
    ]);
  });
});

describe("the call's lease and count", () => {
  test("past the turn's tool calls: tool_call_limit, and the turn is read no further", async () => {
    const { call, seen } = rig(person(), {
      admission: { outcome: "tool_call_limit" },
    });
    expect(await call(SET)).toEqual({
      outcome: "refused",
      reason: "tool_call_limit",
    });
    expect(seen.armingRead).toBe(0);
    expect(seen.armed).toEqual([]);
  });

  test("a turn not held, its lease over, or none: told as such, and nothing is written", async () => {
    for (const outcome of [
      "not_holder",
      "lease_expired",
      "unknown_turn",
    ] as const) {
      const { call, seen } = rig(person(), { admission: { outcome } });
      expect(await call(SET)).toEqual({ outcome });
      expect(seen.armingRead).toBe(0);
      expect(seen.armed).toEqual([]);
    }
  });

  test("a turn the store no longer has: unknown_turn", async () => {
    const { call, seen } = rig(person(), { arming: null });
    expect(await call(SET)).toEqual({ outcome: "unknown_turn" });
    expect(seen.armed).toEqual([]);
  });
});
