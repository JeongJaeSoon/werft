import { describe, expect, test } from "bun:test";
import { DEFAULT_SURFACE_CEILING } from "@werft-ai/contracts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import type { SurfaceBindingRecord } from "../surface/ports/surface-binding-store.ts";
import type { RoutineRecord } from "./ports/routine-store.ts";
import { routineRunPlaces } from "./routine-run-place.ts";

type Deps = Parameters<typeof routineRunPlaces>[0];
type Budget = Awaited<ReturnType<Deps["budgets"]["get"]>>;

/** An agent's budget of `costUsd`, and whether its own work stopped there. */
const budget = (costUsd: number, agentStopped: boolean): Budget => ({
  limit: { costUsd },
  revision: "1",
  unpricedModel: null,
  usage: {
    periodStart: "2026-12-01",
    timeZone: "UTC",
    agentStopPercent: 80,
    estimatedCallCount: 0,
    costUsd: {
      spent: 0,
      converted: 0,
      convertedInWorkspace: false,
      reserved: 0,
      agentStopped,
      stopped: costUsd === 0,
    },
    tokens: { spent: 0, reserved: 0 },
    shortOfPercent: null,
  },
});

describe("budgetTakesAgentWork", () => {
  const cases: [string, Budget, boolean][] = [
    ["no such agent", null, false],
    ["a budget of 0", budget(0, true), false],
    ["a budget not reached", budget(100, false), true],
    ["a budget that stopped the agent's work", budget(100, true), false],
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
  hold: Awaited<ReturnType<Deps["holdOf"]>>;
  agent: { status: string; without_manager: boolean } | null;
  release: {
    id: string;
    connection_id: string;
    runtime_config_snapshot: { model: string };
  } | null;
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
  maker: string | null;
  /** The thread the routine was made in, and what is in the way there. */
  threadTs: string | null;
  inThread: Awaited<ReturnType<Deps["thread"]>>;
  budget: Budget;
  /** Whether the provider refuses the release's connection or model. */
  refused: boolean;
  /** Whether sharing keeps a run out of the channel. */
  sharing: Awaited<ReturnType<Deps["sharingOf"]>>;
  /** Whether the routine updates a repository's packages. */
  updates: boolean;
  /** Whether no guest is to know of the routine. */
  closed: boolean;
  guests: Awaited<ReturnType<Deps["guestsIn"]>>;
};

function placesOf(change: Partial<World> = {}) {
  const world: World = {
    hold: null,
    agent: { status: "active", without_manager: false },
    release: {
      id: ids.releaseId,
      connection_id: "anthropic",
      runtime_config_snapshot: { model: "claude-sonnet-5" },
    },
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
    threadTs: null,
    inThread: null,
    budget: budget(100, false),
    refused: false,
    sharing: "internal",
    updates: false,
    closed: false,
    guests: "absent",
    ...change,
  };
  const asked: string[] = [];
  const read = routineRunPlaces({
    holdOf: async (routineId) => (routineId === routine.id ? world.hold : null),
    agents: {
      get: async (workspaceId, agentId) => {
        asked.push(`agent ${workspaceId} ${agentId}`);
        return world.agent === null
          ? null
          : ({
              agent: { ...world.agent, managing_team_id: ids.teamId },
              active_settings: world.release,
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
              workspaceId: ids.workspaceId,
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
    thread: async (of, threadTs, place) => {
      asked.push(`thread ${of.id} ${threadTs} ${place.bindingId}`);
      return world.inThread;
    },
    budgets: {
      get: async (workspaceId, agentId) => {
        asked.push(`budget ${workspaceId} ${agentId}`);
        return world.budget;
      },
    },
    providerRefused: async ({ connectionId, model }) => {
      asked.push(`refused ${connectionId} ${model}`);
      return world.refused;
    },
    sharingOf: async (_channel, use) => {
      asked.push(`sharing ${use}`);
      return world.sharing;
    },
    guestsIn: async (...channel) => {
      asked.push(`guests ${channel.join(" ")}`);
      return world.guests;
    },
  });
  return {
    read: () =>
      read({
        ...routine,
        createdByUserId: world.maker,
        threadTs: world.threadTs,
        updatesRepositoryId: world.updates ? "app" : null,
        closedToGuests: world.closed,
      }),
    asked,
  };
}

const blockOf = async (change: Partial<World>) =>
  (await placesOf(change).read()).block;

describe("routineRunPlaces", () => {
  test("an active agent with an owner, its install, its channel's ready binding and a budget that takes its work: a run opens there", async () => {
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
      "sharing call",
      `budget ${ids.workspaceId} ${ids.agentId}`,
      "refused anthropic claude-sonnet-5",
    ]);
  });

  const blocked: [string, Partial<World>, string][] = [
    ["no such agent", { agent: null }, "agent_stopped"],
    [
      "an agent that is paused",
      { agent: { status: "paused", without_manager: false } },
      "agent_stopped",
    ],
    [
      "an agent that is archived",
      { agent: { status: "archived", without_manager: false } },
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
      "the same, with another organization sharing it",
      {
        sharing: "external",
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
      { agent: { status: "active", without_manager: true } },
      "no_agent_admin",
    ],
    [
      "a channel another organization shares, where agents are not to be called",
      { sharing: "external" },
      "channel_shared",
    ],
    [
      "the same, with Slack not saying whether one does",
      { sharing: null },
      "sharing_unconfirmed",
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
      "a private channel the bot is known not to be in",
      {
        binding: {
          ...PRIVATE,
          membership: { state: "awaiting_invite" } as never,
        },
      },
      "place_unreachable",
    ],
    [
      "a private channel the bot left",
      { binding: { ...PRIVATE, status: "left" } },
      "place_unreachable",
    ],
    ["a budget of 0", { budget: budget(0, true) }, "budget_zero"],
    [
      "a budget that stopped the agent's work",
      { budget: budget(100, true) },
      "budget_refused",
    ],
    ["no live agent's budget to read", { budget: null }, "budget_refused"],
    [
      "a provider that refuses the release's connection",
      { refused: true },
      "provider_refused",
    ],
  ];
  test.each(blocked)(
    "%s: no run opens, for %j → %s",
    async (_w, change, block) => {
      expect(await blockOf(change)).toBe(block as never);
    },
  );

  test.each([
    [{}, null],
    [{ guests: "present" }, "channel_guests"],
    [{ guests: "unknown" }, "channel_guests"],
    [{ sharing: "external" }, "channel_guests"],
    [{ sharing: null }, "channel_guests"],
    [{ guests: "present", budget: budget(0, true) }, "channel_guests"],
  ] satisfies [Partial<World>, string | null][])(
    "one that updates packages, in a channel %j: %s",
    async (change, block) => {
      expect(await blockOf({ ...change, updates: true })).toBe(block as never);
    },
  );

  test.each([
    ["members alone are in", {}, undefined],
    ["a guest is in", { guests: "present" }, true],
    ["who is in is not known", { guests: "unknown" }, true],
  ] as const)(
    "[보안] one no guest is to know of opens where %s, and is quiet but among members",
    async (_, change, quiet) => {
      const threadTs = "1792700000.000900";
      const { read, asked } = placesOf({ closed: true, threadTs, ...change });
      const at = await read();
      expect(at.block === null && at.place.quiet).toBe(quiet as never);
      // A quiet run has no thread, so what stands in it is not asked.
      expect(asked.some((line) => line.startsWith("thread"))).toBe(!quiet);
    },
  );

  test("the guests of the channel are asked of one that updates packages, not of any other", async () => {
    const guests = `guests ${ids.workspaceId} ${ids.agentId} C0OPS`;
    const updating = placesOf({ updates: true });
    await updating.read();
    expect(updating.asked).toContain(guests);
    expect(updating.asked).toContain("sharing recall");
    expect(await blockOf({ guests: "present" })).toBeNull();
    const other = placesOf();
    await other.read();
    expect(other.asked).not.toContain(guests);
  });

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

  test("a held routine opens no run anywhere, and nothing else is read for it", async () => {
    for (const hold of ["guest_instructions", "writer_unconfirmed"] as const) {
      const { read, asked } = placesOf({ hold });
      expect(await read()).toEqual({ block: hold });
      expect(asked).toEqual([]);
    }
  });

  test("the agent is told before its owners, they before the channel, the channel before the budget", async () => {
    const all: Partial<World> = {
      agent: { status: "paused", without_manager: true },
      binding: null,
      budget: null,
    };
    expect(await blockOf(all)).toBe("agent_stopped");
    expect(
      await blockOf({
        ...all,
        agent: { status: "active", without_manager: true },
      }),
    ).toBe("no_agent_admin");
    expect(
      await blockOf({
        ...all,
        agent: { status: "active", without_manager: false },
      }),
    ).toBe("place_unreachable");
    expect(await blockOf({ budget: null })).toBe("budget_refused");
  });

  test("a task run opens in a channel shared with another organization, and no one is asked who shares it", async () => {
    expect(await blockOf({ binding: { externalShared: true } })).toBeNull();
  });

  test("the budget is not read for a run that cannot open anyway", async () => {
    const { read, asked } = placesOf({ binding: null });
    await read();
    expect(asked.some((line) => line.startsWith("budget"))).toBe(false);
  });

  test("a private channel's run opens whether or not the one who made the routine is still known", async () => {
    for (const maker of [MAKER, null]) {
      const { read } = placesOf({ binding: PRIVATE, maker });
      expect(await read()).toMatchObject({
        block: null,
        place: { channelKind: "private_channel" },
      });
    }
  });

  test("a routine made in a thread: the thread is read after the channel, before the budget, with the place the channel gave", async () => {
    const { read, asked } = placesOf({
      binding: PRIVATE,
      threadTs: "1792700000.000900",
    });
    expect((await read()).block).toBeNull();
    expect(asked.slice(5, 7)).toEqual([
      `thread ${routine.id} 1792700000.000900 ${ids.bindingId}`,
      `budget ${ids.workspaceId} ${ids.agentId}`,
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

  test("a routine made in a channel reads no thread; one whose channel cannot be reached does not read its thread either", async () => {
    for (const change of [
      { inThread: "thread_work_stopped" as const },
      { threadTs: "1792700000.000900", binding: null },
    ]) {
      const { read, asked } = placesOf(change);
      await read();
      expect(asked.some((line) => line.startsWith("thread"))).toBe(false);
    }
    expect(await blockOf({ inThread: "thread_work_stopped" })).toBeNull();
  });
});
