import { describe, expect, test } from "bun:test";
import { DEFAULT_SURFACE_CEILING } from "@werft-ai/contracts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { SurfaceBindingRecord } from "../surface/ports/surface-binding-store.ts";
import type { RoutineRecord } from "./ports/routine-store.ts";
import { routineRunPlaces } from "./routine-run-place.ts";

type Deps = Parameters<typeof routineRunPlaces>[0];
type Budget = Awaited<ReturnType<Deps["budgets"]["getBudgetLimit"]>>;

const part = (agentStopped: boolean | null) => ({
  spent: 0,
  reserved: 0,
  agentStopped,
});
const budget = (cost: boolean | null, tokens: boolean | null) =>
  ({
    limit: { costUsd: cost === null ? null : 100, tokens: null },
    revision: "1",
    usage: {
      periodStart: "2026-12-01",
      agentStopPercent: 80,
      estimatedCallCount: 0,
      costUsd: part(cost),
      tokens: part(tokens),
    },
  }) as Budget;

describe("budgetTakesAgentWork", () => {
  const cases: [string, Budget, boolean][] = [
    ["no team", null, false],
    ["a team with no limit", budget(null, null), false],
    ["a cost limit not reached", budget(false, null), true],
    ["a token limit not reached", budget(null, false), true],
    ["both limits, neither reached", budget(false, false), true],
    ["a cost limit that stopped the agent's work", budget(true, null), false],
    ["a token limit that stopped it", budget(null, true), false],
    ["both limits, one reached", budget(false, true), false],
  ];
  test.each(cases)("%s: %j → %s", (_what, read, takes) => {
    expect(budgetTakesAgentWork(read)).toBe(takes);
  });
});

const ids = {
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  installationId: crypto.randomUUID(),
  teamId: crypto.randomUUID(),
  bindingId: crypto.randomUUID(),
  releaseId: crypto.randomUUID(),
  slackAppId: crypto.randomUUID(),
};
const routine = {
  id: crypto.randomUUID(),
  workspaceId: ids.workspaceId,
  agentId: ids.agentId,
  installationId: ids.installationId,
  channelId: "C0OPS",
} as RoutineRecord;
const MAKER = crypto.randomUUID();
const PRIVATE = { channelKind: "private_channel" } as const;

/** What each store answers; a good place unless told. */
type World = {
  agent: { status: string; ownerless: boolean } | null;
  release: { id: string } | null;
  identity: { installationId: string; status: string } | null;
  resolved:
    | { status: "resolved"; agentId: string; installationId: string }
    | { status: "dropped"; reason: string };
  binding: Partial<SurfaceBindingRecord> | null;
  app: { id: string } | null;
  place: {
    rollout: string;
    agentActive: boolean;
    channelState: string;
    workspaceStopped?: boolean;
  };
  /** Who made the routine, and what Slack says of them in the channel. */
  maker: string | null;
  member: Awaited<ReturnType<Deps["members"]["answerMembership"]>>;
  /** The thread the routine was made in, and what is in the way there. */
  threadTs: string | null;
  inThread: Awaited<ReturnType<Deps["thread"]>>;
  budget: Budget;
};

function placesOf(change: Partial<World> = {}) {
  const world: World = {
    agent: { status: "active", ownerless: false },
    release: { id: ids.releaseId },
    identity: { installationId: ids.installationId, status: "active" },
    resolved: {
      status: "resolved",
      agentId: ids.agentId,
      installationId: ids.installationId,
    },
    binding: {},
    app: { id: ids.slackAppId },
    place: { rollout: "on", agentActive: true, channelState: "active" },
    maker: MAKER,
    member: "member",
    threadTs: null,
    inThread: null,
    budget: budget(false, null),
    ...change,
  };
  const asked: string[] = [];
  const read = routineRunPlaces({
    agents: {
      get: async (workspaceId, agentId) => {
        asked.push(`agent ${workspaceId} ${agentId}`);
        return world.agent === null
          ? null
          : ({
              agent: { ...world.agent, managing_team_id: ids.teamId },
              active_release: world.release,
            } as never);
      },
    },
    identities: {
      list: async () =>
        world.identity === null
          ? []
          : ([
              { ...world.identity, appId: "A0NOTES", teamId: "T0ACME" },
            ] as never),
      resolveSlackEvent: async (key) => {
        asked.push(`event ${key.appId} ${key.teamId}`);
        return world.resolved as never;
      },
    },
    bindings: {
      findLiveSlackChannel: async (installationId, channelId) => {
        asked.push(`binding ${installationId} ${channelId}`);
        return world.binding === null
          ? null
          : ({
              id: ids.bindingId,
              agentId: ids.agentId,
              channelKind: "public_channel",
              mode: "on",
              listen: "mention",
              ceiling: DEFAULT_SURFACE_CEILING,
              status: "ready",
              membership: { state: "joined" },
              emergencyStop: null,
              ...world.binding,
            } as SurfaceBindingRecord);
      },
    },
    places: {
      place: async (key) => {
        asked.push(`place ${JSON.stringify(key)}`);
        return world.place as never;
      },
    },
    apps: { findForAgent: async () => world.app as never },
    members: {
      answerMembership: async (question) => {
        asked.push(`member ${JSON.stringify(question)}`);
        return world.member;
      },
    },
    thread: async (of, threadTs, place) => {
      asked.push(`thread ${of.id} ${threadTs} ${place.bindingId}`);
      return world.inThread;
    },
    budgets: {
      getBudgetLimit: async (workspaceId, teamId) => {
        asked.push(`budget ${workspaceId} ${teamId}`);
        return world.budget;
      },
    },
  });
  return {
    read: () =>
      read({
        ...routine,
        createdByUserId: world.maker,
        threadTs: world.threadTs,
      }),
    asked,
  };
}

const blockOf = async (change: Partial<World>) =>
  (await placesOf(change).read()).block;

describe("routineRunPlaces", () => {
  test("an active agent with an admin, its install, its channel's ready binding and a budget that takes its work: a run opens there", async () => {
    const { read, asked } = placesOf();
    expect(await read()).toEqual({
      block: null,
      place: {
        bindingId: ids.bindingId,
        teamId: "T0ACME",
        channelKind: "public_channel",
        ceiling: DEFAULT_SURFACE_CEILING,
        releaseId: ids.releaseId,
        slackAppId: ids.slackAppId,
      },
    });
    expect(asked).toEqual([
      `agent ${ids.workspaceId} ${ids.agentId}`,
      "event A0NOTES T0ACME",
      `binding ${ids.installationId} C0OPS`,
      `place ${JSON.stringify({
        kind: "channel",
        workspaceId: ids.workspaceId,
        agentId: ids.agentId,
        teamId: "T0ACME",
        channelId: "C0OPS",
      })}`,
      `budget ${ids.workspaceId} ${ids.teamId}`,
    ]);
  });

  const blocked: [string, Partial<World>, string][] = [
    ["no such agent", { agent: null }, "agent_stopped"],
    [
      "an agent that is paused",
      { agent: { status: "paused", ownerless: false } },
      "agent_stopped",
    ],
    [
      "an agent that is archived",
      { agent: { status: "archived", ownerless: false } },
      "agent_stopped",
    ],
    ["an agent with no release", { release: null }, "agent_stopped"],
    [
      "an agent the channel's conversation reads as not active",
      { place: { rollout: "on", agentActive: false, channelState: "active" } },
      "agent_stopped",
    ],
    [
      "an agent whose whole workspace is stopped in an emergency",
      {
        place: {
          rollout: "on",
          agentActive: true,
          channelState: "active",
          workspaceStopped: true,
        },
      },
      "agent_stopped",
    ],
    [
      "a channel stopped in an emergency",
      {
        binding: {
          emergencyStop: {
            stoppedAt: new Date(),
            stoppedBy: null,
            reason: "x",
          },
        },
      },
      "agent_stopped",
    ],
    [
      "an agent no one administers",
      { agent: { status: "active", ownerless: true } },
      "no_agent_admin",
    ],
    ["no install of the agent's", { identity: null }, "place_unreachable"],
    [
      "another install's routine",
      { identity: { installationId: crypto.randomUUID(), status: "active" } },
      "place_unreachable",
    ],
    [
      "an identity that was revoked",
      { identity: { installationId: ids.installationId, status: "revoked" } },
      "place_unreachable",
    ],
    [
      "an install an event would be dropped for",
      { resolved: { status: "dropped", reason: "installation_revoked" } },
      "place_unreachable",
    ],
    [
      "an install that is now another agent's",
      {
        resolved: {
          status: "resolved",
          agentId: crypto.randomUUID(),
          installationId: ids.installationId,
        },
      },
      "place_unreachable",
    ],
    [
      "an app and team that now resolve to another install",
      {
        resolved: {
          status: "resolved",
          agentId: ids.agentId,
          installationId: crypto.randomUUID(),
        },
      },
      "place_unreachable",
    ],
    ["a channel with no live binding", { binding: null }, "place_unreachable"],
    [
      "a channel bound to another agent",
      { binding: { agentId: crypto.randomUUID() } },
      "place_unreachable",
    ],
    ["an agent with no Slack app", { app: null }, "place_unreachable"],
    [
      "a channel that waits for approval",
      { binding: { status: "pending_approval" } },
      "place_unreachable",
    ],
    [
      "a channel the bot left",
      { binding: { status: "left" } },
      "place_unreachable",
    ],
    [
      "a channel that was archived",
      { place: { rollout: "on", agentActive: true, channelState: "archived" } },
      "place_unreachable",
    ],
    [
      "a binding switched off",
      { binding: { mode: "off" } },
      "place_unreachable",
    ],
    [
      "a channel the bot is known not to be in",
      { binding: { membership: { state: "awaiting_invite" } as never } },
      "place_unreachable",
    ],
    [
      "a private channel the routine's maker is no longer in",
      { binding: PRIVATE, member: "not_member" },
      "place_unreachable",
    ],
    [
      "a private channel whose maker has no Slack link left to ask about",
      { binding: PRIVATE, member: "unknowable" },
      "place_unreachable",
    ],
    [
      "a private channel Slack cannot say, for now, the maker is in",
      { binding: PRIVATE, member: "unconfirmed" },
      "membership_unconfirmed",
    ],
    [
      "a private channel's routine whose maker is gone",
      { binding: PRIVATE, maker: null },
      "place_unreachable",
    ],
    ["a team with no budget", { budget: budget(null, null) }, "budget_refused"],
    [
      "a budget that stopped the agent's work",
      { budget: budget(true, null) },
      "budget_refused",
    ],
    ["no team to pay", { budget: null }, "budget_refused"],
  ];
  test.each(blocked)(
    "%s: no run opens, for %j → %s",
    async (_w, change, block) => {
      expect(await blockOf(change)).toBe(block as never);
    },
  );

  test("the channel's listen setting, the agent's conversation switch and a membership not asked yet stop nothing", async () => {
    for (const listen of ["free", "mention", "off"] as const) {
      for (const rollout of ["off", "shadow", "on"]) {
        expect(
          await blockOf({
            binding: { listen, membership: null },
            place: { rollout, agentActive: true, channelState: "active" },
          }),
        ).toBeNull();
      }
    }
  });

  test("the agent is told before its admins, they before the channel, the channel before the budget", async () => {
    const all: Partial<World> = {
      agent: { status: "paused", ownerless: true },
      binding: null,
      budget: null,
    };
    expect(await blockOf(all)).toBe("agent_stopped");
    expect(
      await blockOf({ ...all, agent: { status: "active", ownerless: true } }),
    ).toBe("no_agent_admin");
    expect(
      await blockOf({ ...all, agent: { status: "active", ownerless: false } }),
    ).toBe("place_unreachable");
    expect(await blockOf({ budget: null })).toBe("budget_refused");
  });

  test("the budget is not read for a run that cannot open anyway", async () => {
    const { read, asked } = placesOf({ binding: null });
    await read();
    expect(asked.some((line) => line.startsWith("budget"))).toBe(false);
  });

  test("in a private channel the routine's maker is asked for as a member of it now, after the channel and before the budget; a member's routine opens", async () => {
    const { read, asked } = placesOf({ binding: PRIVATE });
    expect(await read()).toMatchObject({
      block: null,
      place: { channelKind: "private_channel" },
    });
    expect(asked.slice(3)).toEqual([
      `place ${JSON.stringify({
        kind: "channel",
        workspaceId: ids.workspaceId,
        agentId: ids.agentId,
        teamId: "T0ACME",
        channelId: "C0OPS",
      })}`,
      `member ${JSON.stringify({
        workspaceId: ids.workspaceId,
        agentId: ids.agentId,
        channelId: "C0OPS",
        userId: MAKER,
      })}`,
      `budget ${ids.workspaceId} ${ids.teamId}`,
    ]);
  });

  test("a public channel asks for no one's membership, whoever made the routine and whatever Slack would say", async () => {
    for (const member of ["not_member", "unconfirmed", "unknowable"] as const) {
      for (const maker of [MAKER, null]) {
        const { read, asked } = placesOf({ member, maker });
        expect((await read()).block).toBeNull();
        expect(asked.some((line) => line.startsWith("member"))).toBe(false);
      }
    }
  });

  test("a maker who is gone is not asked about, and a channel that cannot be reached asks about no one", async () => {
    for (const change of [
      { binding: PRIVATE, maker: null },
      { binding: { ...PRIVATE, status: "left" as const } },
      { binding: { ...PRIVATE, mode: "off" as const } },
    ]) {
      const { read, asked } = placesOf(change);
      expect((await read()).block).toBe("place_unreachable");
      expect(asked.some((line) => line.startsWith("member"))).toBe(false);
    }
  });

  test("a routine made in a thread: the thread is read after the channel and its maker, before the budget, with the place the channel gave", async () => {
    const { read, asked } = placesOf({
      binding: PRIVATE,
      threadTs: "1792700000.000900",
    });
    expect((await read()).block).toBeNull();
    expect(asked.slice(4)).toEqual([
      `member ${JSON.stringify({
        workspaceId: ids.workspaceId,
        agentId: ids.agentId,
        channelId: "C0OPS",
        userId: MAKER,
      })}`,
      `thread ${routine.id} 1792700000.000900 ${ids.bindingId}`,
      `budget ${ids.workspaceId} ${ids.teamId}`,
    ]);
  });

  test.each(["place_unreachable", "thread_work_stopped"] as const)(
    "what is in the way in the thread is told as it is read (%s), before the budget, and the budget is not read",
    async (inThread) => {
      const { read, asked } = placesOf({
        threadTs: "1792700000.000900",
        inThread,
        budget: null,
      });
      expect((await read()).block).toBe(inThread);
      expect(asked.some((line) => line.startsWith("budget"))).toBe(false);
    },
  );

  test("a routine made in a channel reads no thread; one whose channel cannot be reached, or whose maker left or could not be asked about, does not read its thread either", async () => {
    for (const change of [
      { inThread: "thread_work_stopped" as const },
      { threadTs: "1792700000.000900", binding: null },
      {
        threadTs: "1792700000.000900",
        binding: PRIVATE,
        member: "not_member" as const,
      },
      {
        threadTs: "1792700000.000900",
        binding: PRIVATE,
        member: "unconfirmed" as const,
      },
    ]) {
      const { read, asked } = placesOf(change);
      await read();
      expect(asked.some((line) => line.startsWith("thread"))).toBe(false);
    }
    expect(await blockOf({ inThread: "thread_work_stopped" })).toBeNull();
  });

  test("the maker's place in a private channel is told before the budget, a Slack that cannot say included", async () => {
    expect(
      await blockOf({ binding: PRIVATE, member: "not_member", budget: null }),
    ).toBe("place_unreachable");
    expect(
      await blockOf({ binding: PRIVATE, member: "unconfirmed", budget: null }),
    ).toBe("membership_unconfirmed");
  });
});
