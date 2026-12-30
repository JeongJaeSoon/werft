import { describe, expect, test } from "bun:test";
import {
  type ConversationTurnId,
  SCHEDULED_TURN_GRACE_MS,
} from "@werft-ai/contracts";
import { dataBlock } from "../data-block.ts";
import {
  FOLLOW_UP_WAKING,
  type FollowUpPassDeps,
  type FollowUpWoke,
  followUpTurnInput,
  runFollowUpPass,
} from "./follow-up-pass.ts";
import { followUpPlaces } from "./follow-up-place.ts";
import type {
  DueFollowUp,
  FollowUpRecord,
  FollowUpTryRead,
} from "./ports/follow-up-store.ts";

const DUE_AT = Date.UTC(2026, 11, 16, 9);
const MINUTE = 60_000;
const PLACE = {
  block: null,
  asker: null,
  sharing: "internal",
  release: null,
} as const;
const HEARD_AT = new Date(DUE_AT - 30 * MINUTE);

let made = 0;
const dueOf = (change: Partial<FollowUpRecord> = {}): DueFollowUp => {
  made += 1;
  return {
    followUp: {
      id: crypto.randomUUID(),
      workspaceId: "workspace",
      agentId: "agent",
      dueAt: DUE_AT + made,
      createdAt: DUE_AT - 60 * MINUTE,
      note: "check whether the pull request merged",
      askedBy: { kind: "slack_user", id: "U0ASKER" },
      state: "pending",
      ...change,
    } as FollowUpRecord,
    channelId: "C0ROOM",
    binding: {
      installationId: "install",
      private: false,
      externalShared: false,
      sharingObservedAt: HEARD_AT,
    },
  };
};

const tried = (change: Partial<FollowUpTryRead> = {}): FollowUpTryRead => ({
  turnId: crypto.randomUUID() as ConversationTurnId,
  attempt: 1,
  state: "no_decision",
  queued: false,
  endReason: "not_taken",
  ...change,
});

/** A pass over `due`, each with the try given for it, a minute past its time. */
function passOver(
  due: DueFollowUp[],
  options: {
    tries?: Map<string, FollowUpTryRead>;
    wake?: (due: DueFollowUp) => FollowUpWoke | Promise<FollowUpWoke>;
    at?: number;
    waking?: typeof FOLLOW_UP_WAKING;
    limit?: number;
    deadline?: number;
    recorded?: FollowUpPassDeps["recorded"];
  } = {},
) {
  const calls = {
    pages: [] as (string | undefined)[],
    places: [] as string[],
    wakes: [] as {
      id: string;
      attempt: number;
      late: boolean;
      dryRun: boolean;
    }[],
    texts: [] as string[],
    woken: [] as { id: string; turnId: string }[],
    logs: [] as [string, Record<string, unknown> | undefined][],
  };
  const turnId = crypto.randomUUID() as ConversationTurnId;
  const deps: FollowUpPassDeps = {
    store: {
      due: async (limit, after) => {
        calls.pages.push(after?.id);
        const from =
          after === undefined
            ? 0
            : due.findIndex((read) => read.followUp.id === after.id) + 1;
        return due.slice(from, from + limit);
      },
      tryOf: async (id) => options.tries?.get(id) ?? null,
      wokenAtomic: async (woken) => {
        calls.woken.push(woken);
        return true;
      },
    },
    placeOf: async (read) => {
      calls.places.push(read.followUp.id);
      return PLACE;
    },
    wake: async (read, how) => {
      calls.wakes.push({
        id: read.followUp.id,
        attempt: how.attempt,
        late: how.late,
        dryRun: how.dryRun,
      });
      calls.texts.push(how.text);
      expect(how.place).toBe(PLACE);
      return options.wake?.(read) ?? { outcome: "queued", turnId };
    },
    logger: {
      info: (message, fields) => calls.logs.push([message, fields]),
      warn: (message, fields) => calls.logs.push([message, fields]),
    },
    recorded: options.recorded ?? new Map(),
  };
  const at = options.at ?? DUE_AT + MINUTE;
  return {
    calls,
    turnId,
    run: () =>
      runFollowUpPass(deps, {
        limit: options.limit ?? 10,
        deadline: options.deadline ?? at + 1,
        now: () => at,
        waking: options.waking ?? "on",
      }),
  };
}

describe("the pass that wakes follow-ups", () => {
  test("this build wakes them", () => {
    expect(FOLLOW_UP_WAKING).toBe("on");
  });

  test("back after hours down, those past their time are closed and only what is due now is queued", async () => {
    const at = DUE_AT + 180 * MINUTE;
    const missed = [180, 90, 30].map((minutes) =>
      dueOf({ dueAt: at - minutes * MINUTE }),
    );
    const now = dueOf({ dueAt: at - MINUTE });
    const pass = passOver([...missed, now], { at });
    await pass.run();
    expect(pass.calls.wakes.map(({ id, late }) => [id, late])).toEqual([
      ...missed.map(({ followUp }) => [followUp.id, true]),
      [now.followUp.id, false],
    ]);
  });

  test("a due follow-up with no try yet is judged and queued once, as attempt 1, with its place and its input", async () => {
    const due = dueOf();
    const pass = passOver([due]);
    expect(await pass.run()).toEqual({
      queued: 1,
      woken: 0,
      dropped: 0,
      held: 0,
      failed: 0,
    });
    expect(pass.calls.wakes).toEqual([
      { id: due.followUp.id, attempt: 1, late: false, dryRun: false },
    ]);
    expect(pass.calls.texts).toEqual([followUpTurnInput(due.followUp)]);
    expect(pass.calls.woken).toEqual([]);
  });

  test("its input is the fixed first line, when it was set, and its note as data", () => {
    expect(
      followUpTurnInput({
        createdAt: Date.UTC(2026, 11, 15, 8, 30),
        note: "check whether the pull request merged",
      }),
    ).toBe(
      [
        'This is a follow-up you set yourself in this thread, to remind the one who asked. No one asked just now: read the thread and the state of the work again, and check what your note says. If it is still open, remind the one who asked in a line or two what is waiting, and on whom. If it is done, say once that it is done, and set no next follow-up. If there is nothing to tell, stay quiet. Never write a status that counts days, such as "still no review (day 2)". If it needs work done, open a task for it, or hand it to one already open; with neither tool, propose one if you can.',
        "You set it at 2026-12-15T08:30:00.000Z. Your note:",
        dataBlock("check whether the pull request merged"),
      ].join("\n"),
    );
  });

  test("a try waiting in the line, or out to a runtime, holds the next one back: nothing is read or queued", async () => {
    const due = dueOf();
    const pass = passOver([due], {
      tries: new Map([
        [
          due.followUp.id,
          tried({ state: "running", queued: true, endReason: null }),
        ],
      ]),
    });
    expect(await pass.run()).toMatchObject({ queued: 0, woken: 0 });
    expect(pass.calls.places).toEqual([]);
    expect(pass.calls.wakes).toEqual([]);
  });

  test("a try the line ended untaken within the grace queues the next attempt", async () => {
    const due = dueOf();
    const pass = passOver([due], {
      tries: new Map([[due.followUp.id, tried({ attempt: 2 })]]),
    });
    expect(await pass.run()).toMatchObject({ queued: 1 });
    expect(pass.calls.wakes).toEqual([
      { id: due.followUp.id, attempt: 3, late: false, dryRun: false },
    ]);
  });

  test("a try that ran, decided or not, ends the follow-up woken by that try, and no turn is queued", async () => {
    const decided = dueOf();
    const failed = dueOf();
    const tries = new Map([
      [decided.followUp.id, tried({ state: "decided", endReason: null })],
      [failed.followUp.id, tried({ endReason: "engine_failed" })],
    ]);
    const pass = passOver([decided, failed], { tries });
    expect(await pass.run()).toEqual({
      queued: 0,
      woken: 2,
      dropped: 0,
      held: 0,
      failed: 0,
    });
    expect(pass.calls.woken).toEqual(
      [decided, failed].map(({ followUp }) => ({
        id: followUp.id,
        turnId: tries.get(followUp.id)?.turnId as string,
      })),
    );
    expect(pass.calls.wakes).toEqual([]);
  });

  test("past ten minutes late nothing is queued: it is closed late, with or without a try the line ended", async () => {
    const never = dueOf();
    const untaken = dueOf();
    const pass = passOver([never, untaken], {
      at: DUE_AT + made + SCHEDULED_TURN_GRACE_MS,
      tries: new Map([[untaken.followUp.id, tried()]]),
      wake: () => ({ outcome: "dropped", reason: "server_down", line: null }),
    });
    expect(await pass.run()).toEqual({
      queued: 0,
      woken: 0,
      dropped: 2,
      held: 0,
      failed: 0,
    });
    expect(pass.calls.wakes.map((wake) => wake.late)).toEqual([true, true]);
  });

  test("one held for a person counts as held, and a recording pass logs why", async () => {
    const due = dueOf();
    const wake = (): FollowUpWoke => ({
      outcome: "held",
      reason: "thread_quiet",
      line: null,
    });
    expect(await passOver([due], { wake }).run()).toEqual({
      queued: 0,
      woken: 0,
      dropped: 0,
      held: 1,
      failed: 0,
    });
    const recording = passOver([due], { wake, waking: "record" });
    expect(await recording.run()).toMatchObject({ held: 0 });
    expect(recording.calls.logs[0]?.[1]).toMatchObject({
      verdict: "held:thread_quiet",
    });
  });

  test("a follow-up that waits, or is gone, counts as nothing", async () => {
    const outcomes: FollowUpWoke[] = [
      { outcome: "wait", on: "asker" },
      { outcome: "wait", on: "connection" },
      { outcome: "gone" },
    ];
    const due = outcomes.map(() => dueOf());
    const pass = passOver(due, {
      wake: (read) => outcomes[due.indexOf(read)] as FollowUpWoke,
    });
    expect(await pass.run()).toEqual({
      queued: 0,
      woken: 0,
      dropped: 0,
      held: 0,
      failed: 0,
    });
  });

  test("every due follow-up is read, a page at a time from the last one read", async () => {
    const due = [dueOf(), dueOf(), dueOf(), dueOf()];
    const pass = passOver(due, { limit: 2 });
    expect(await pass.run()).toMatchObject({ queued: 4 });
    expect(pass.calls.pages).toEqual([
      undefined,
      due[1]?.followUp.id,
      due[3]?.followUp.id,
    ]);
  });

  test("one that fails leaves the others their turn, and none is advanced past the deadline", async () => {
    const due = [dueOf(), dueOf()];
    const failing = passOver(due, {
      wake: (read) => {
        if (read === due[0]) throw new Error("no connection");
        return { outcome: "queued", turnId: crypto.randomUUID() as never };
      },
    });
    expect(await failing.run()).toEqual({
      queued: 1,
      woken: 0,
      dropped: 0,
      held: 0,
      failed: 1,
    });
    const over = passOver(due, { deadline: DUE_AT });
    expect(await over.run()).toMatchObject({ queued: 0 });
    expect(over.calls.wakes).toEqual([]);
  });

  test("recording, it judges each as it would and writes nothing: a dry run, no woken, and its judgment logged when it changes", async () => {
    const due = dueOf();
    const ran = dueOf();
    const recorded = new Map();
    let verdict: FollowUpWoke = { outcome: "would_wake" };
    const options = {
      waking: "record" as const,
      recorded,
      tries: new Map([[ran.followUp.id, tried({ state: "decided" })]]),
      wake: () => verdict,
    };
    const first = passOver([due, ran], options);
    expect(await first.run()).toEqual({
      queued: 0,
      woken: 0,
      dropped: 0,
      held: 0,
      failed: 0,
    });
    expect(first.calls.wakes).toEqual([
      { id: due.followUp.id, attempt: 1, late: false, dryRun: true },
    ]);
    expect(first.calls.woken).toEqual([]);
    const judged = (
      verdict: string,
    ): [string, Record<string, unknown> | undefined] => [
      "Follow-up judged, not woken",
      { follow_up_id: due.followUp.id, agent_id: "agent", verdict },
    ];
    expect(first.calls.logs).toEqual([judged("would_wake")]);

    const again = passOver([due], options);
    await again.run();
    expect(again.calls.logs).toEqual([]);

    verdict = { outcome: "dropped", reason: "conversation_off", line: null };
    const changed = passOver([due], options);
    expect(await changed.run()).toMatchObject({ dropped: 0 });
    expect(changed.calls.logs).toEqual([judged("dropped:conversation_off")]);
  });

  test("its logs name ids and outcomes, never the note", async () => {
    const due = dueOf({ note: "the secret plan" });
    const pass = passOver([due]);
    await pass.run();
    expect(pass.calls.logs).toEqual([
      [
        "Follow-up turn queued",
        {
          follow_up_id: due.followUp.id,
          agent_id: "agent",
          conversation_turn_id: pass.turnId,
        },
      ],
    ]);
  });
});

describe("what is read of a due follow-up's place", () => {
  const TAKES = {
    limit: { costUsd: 10 },
    usage: { costUsd: { agentStopped: false } },
  };
  const RELEASE = {
    id: "rel",
    connection_id: "main",
    runtime_config_snapshot: { model: "claude-sonnet-5" },
  };
  function placesOf(
    world: {
      agent?: { status: string; without_manager: boolean } | null;
      release?: typeof RELEASE | null;
      budget?: typeof TAKES | null;
      refused?: boolean;
      member?: "member" | "not_member" | "unconfirmed";
      sharing?: "external" | null;
    } = {},
  ) {
    const asked: unknown[] = [];
    const agent =
      world.agent === undefined
        ? { status: "active", without_manager: false }
        : world.agent;
    const release = world.release === undefined ? RELEASE : world.release;
    const read = followUpPlaces({
      agents: {
        get: async () =>
          agent === null
            ? null
            : ({
                agent: { ...agent, managing_team_id: "team" },
                active_settings: release,
              } as never),
      },
      budgets: {
        get: async (workspaceId, agentId) => {
          asked.push(["budget", workspaceId, agentId]);
          return (world.budget === undefined ? TAKES : world.budget) as never;
        },
      },
      providerRefused: async (call) => {
        asked.push(["provider", call]);
        return world.refused ?? false;
      },
      door: {
        membership: async (question) => {
          asked.push(["user", question]);
          return world.member ?? "member";
        },
        slackMembership: async (question) => {
          asked.push(["slack_user", question]);
          return world.member ?? "member";
        },
      },
      sharingOf: async (channel, use) => {
        asked.push(["sharing", channel, use]);
        return world.sharing === undefined ? "internal" : world.sharing;
      },
    });
    return { read, asked };
  }
  const inPrivate = (due: DueFollowUp): DueFollowUp => ({
    ...due,
    binding: due.binding && { ...due.binding, private: true },
  });

  test("a running agent with an owner and a budget that takes its work is not blocked, and a public channel asks of no one's membership", async () => {
    const { read, asked } = placesOf();
    expect(await read(dueOf())).toEqual({
      block: null,
      asker: null,
      sharing: "internal",
      release: RELEASE as never,
    });
    expect(asked.map((ask) => (ask as unknown[])[0])).toEqual([
      "sharing",
      "budget",
      "provider",
    ]);
  });

  test("a provider that refuses the release's connection or model: provider_refused", async () => {
    const { read, asked } = placesOf({ refused: true });
    expect((await read(dueOf())).block).toBe("provider_refused");
    expect(asked.at(-1)).toEqual([
      "provider",
      { connectionId: "main", model: "claude-sonnet-5" },
    ]);
  });

  test("who shares the channel is asked now, from what was last heard of it, and said as it came", async () => {
    for (const sharing of ["external", null] as const) {
      const { read, asked } = placesOf({ sharing });
      expect((await read(dueOf())).sharing).toBe(sharing);
      expect(asked[0]).toEqual([
        "sharing",
        expect.objectContaining({
          workspaceId: "workspace",
          agentId: "agent",
          installationId: "install",
          channelId: "C0ROOM",
          externalShared: false,
          sharingObservedAt: HEARD_AT,
        }),
        "call",
      ]);
    }
  });

  test("one that brings what a connected tool found is judged as using it", async () => {
    const { read, asked } = placesOf();
    await read(dueOf(), "tools");
    expect(asked[0]).toEqual(["sharing", expect.anything(), "tools"]);
  });

  test("with no binding there is no channel to ask of, and it is not known", async () => {
    const { read, asked } = placesOf();
    expect((await read({ ...dueOf(), binding: null })).sharing).toBeNull();
    expect(asked[0]).toEqual(["budget", "workspace", "agent"]);
  });

  test.each([
    ["no such agent", { agent: null }],
    ["a paused agent", { agent: { status: "paused", without_manager: false } }],
    ["an agent with no release", { release: null }],
  ])("%s: agent_stopped, and nothing more is asked", async (_what, world) => {
    const { read, asked } = placesOf(world);
    expect(await read(inPrivate(dueOf()))).toMatchObject({
      block: "agent_stopped",
      asker: null,
    });
    expect(asked).toEqual([]);
  });

  test("an agent no one administers: no_admin, and nothing more is asked", async () => {
    const { read, asked } = placesOf({
      agent: { status: "active", without_manager: true },
    });
    expect(await read(inPrivate(dueOf()))).toMatchObject({ block: "no_admin" });
    expect(asked).toEqual([]);
  });

  test.each([
    ["no live agent's budget to read", null],
    [
      "a budget whose use stopped the agent's work",
      { ...TAKES, usage: { costUsd: { agentStopped: true } } },
    ],
    ["a budget of 0", { ...TAKES, limit: { costUsd: 0 } }],
  ])("%s: budget_refused", async (_what, budget) => {
    const { read } = placesOf({ budget });
    expect((await read(dueOf())).block).toBe("budget_refused");
  });

  test("a turn that carries on what a person asked for goes on past the agent's own stop, until the whole budget is used or too little is left for a call", async () => {
    const at = async (
      costUsd: { agentStopped: boolean; stopped: boolean },
      { shortOfPercent = null, limit = 10 }: BudgetSaid = {},
    ) => {
      const { read } = placesOf({
        budget: {
          limit: { costUsd: limit },
          usage: { costUsd, shortOfPercent },
        } as never,
      });
      return [
        (await read({ ...dueOf(), asked: true })).block,
        (await read(dueOf())).block,
      ];
    };
    type BudgetSaid = { shortOfPercent?: 80 | 100 | null; limit?: number };
    const under = { agentStopped: false, stopped: false };
    const past = { agentStopped: true, stopped: false };
    const used = { agentStopped: true, stopped: true };
    expect(await at(under)).toEqual([null, null]);
    expect(await at(past)).toEqual([null, "budget_refused"]);
    expect(await at(past, { shortOfPercent: 80 })).toEqual([
      null,
      "budget_refused",
    ]);
    const neither: Awaited<ReturnType<typeof at>> = [
      "budget_refused",
      "budget_refused",
    ];
    expect(await at(past, { shortOfPercent: 100 })).toEqual(neither);
    expect(await at(used)).toEqual(neither);
    expect(await at(used, { limit: 0 })).toEqual(neither);
  });

  test("in a private channel the one who asked is asked of Slack as who they are: a Werft user, or a Slack account of the channel's install", async () => {
    const place = {
      workspaceId: "workspace",
      agentId: "agent",
      channelId: "C0ROOM",
    };
    const slack = placesOf({ member: "not_member" });
    expect((await slack.read(inPrivate(dueOf()))).asker).toBe("not_member");
    expect(slack.asked[1]).toEqual([
      "slack_user",
      { ...place, installationId: "install", slackUserId: "U0ASKER" },
    ]);
    const user = placesOf({ member: "unconfirmed" });
    expect(
      (
        await user.read(
          inPrivate(dueOf({ askedBy: { kind: "user", id: "werft-user" } })),
        )
      ).asker,
    ).toBe("unconfirmed");
    expect(user.asked[1]).toEqual(["user", { ...place, userId: "werft-user" }]);
  });
});
