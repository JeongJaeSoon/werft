import { describe, expect, test } from "bun:test";
import {
  createRoutineRequestSchema,
  DEFAULT_SURFACE_CEILING,
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
  type SlackChannelSharing,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type ChannelSharingReadable,
  callerFor,
  channelSharingNow,
  createConversationReadTools,
  createRoutineService,
  type RoutineRecord,
  routineRunPlaces,
  SessionServiceError,
  startRoutineProposal,
  turnChannelSharingNow,
} from "@werft-ai/platform";

// The four ways a look-around is set up or run, each over stand-ins that let
// everything but who shares the channel through, and all on one judgment.

const NOW = Date.parse("2026-12-23T00:00:00.000Z");
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const MAKER = crypto.randomUUID();
const INSTALLATION = crypto.randomUUID();
const CHANNEL = "C0OPS";
const DAILY = { kind: "daily", time: "09:00" } as const;

type Heard = { externalShared: boolean; sharingObservedAt: Date | null };
type Way = (heard: Heard, sharing: ChannelSharingReadable) => Promise<string>;

const bindingOf = (heard: Heard) => ({
  ...heard,
  id: crypto.randomUUID(),
  workspaceId: WORKSPACE,
  agentId: AGENT,
  installationId: INSTALLATION,
  channelId: CHANNEL,
  channelKind: "public_channel",
  mode: "on",
  listen: "mention",
  ceiling: DEFAULT_SURFACE_CEILING,
  status: "ready",
  membership: { state: "joined" },
  emergencyStop: null,
  revokedAt: null,
});

const now = () => NOW;
/** All an owner can turn on: a look-around is not for a shared channel yet. */
const switchesOf = async () => ({
  workspace: { calls: true, tools: true, files: true },
  channel: { tools: true, files: true },
});

const console_: Way = async (heard, sharing) => {
  const binding = bindingOf(heard);
  const service = createRoutineService({
    authorization: {
      authorize: async () => ({
        outcome: "allow",
        reason_code: "ok",
        effective_scopes: [],
      }),
    },
    store: {
      createAudited: async (input: object) => ({
        outcome: "created",
        receiptId: crypto.randomUUID(),
        routine: {
          ...input,
          state: "on",
          createdAt: NOW,
          foundBySearch: null,
        },
      }),
      list: async () => [],
      teamChangedAt: async () => null,
    },
    bindings: {
      findBinding: async () => binding,
      findLiveSlackChannel: async () => binding,
    },
    sharingOf: channelSharingNow({ sharing, switchesOf, now }),
    channelNames: async () => new Set(),
    now,
  } as unknown as Parameters<typeof createRoutineService>[0]);
  const caller = callerFor(
    {
      kind: "user",
      id: MAKER,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  try {
    await service.create(caller, AGENT, {
      idempotencyKey: "k",
      body: createRoutineRequestSchema.parse({
        kind: "look_around",
        name: "look around",
        instructions: "look",
        schedule: DAILY,
        time_zone: "UTC",
        binding_id: binding.id,
        sources: [{ kind: "past_tasks" }],
      }),
    });
    return "made";
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    const details = error.details as { reason_code?: string } | null;
    return `${error.code} ${details?.reason_code}`;
  }
};

const draft: Way = async (heard, sharing) => {
  const turn = {
    turnId: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    requester: { kind: "user", id: MAKER },
    installationId: INSTALLATION,
    place: { kind: "channel" },
    thread: null,
  };
  const store = {
    admit: async () => ({ outcome: "admitted", turn }),
    channelBinding: async () => bindingOf(heard),
    recordDecision: async () => ({ outcome: "recorded" }),
  };
  const tools = createConversationReadTools({
    store,
    sharingOf: turnChannelSharingNow({
      store: store as never,
      sharing,
      switchesOf,
      now,
    }),
    serversOnOf: async () => [{ serverId: crypto.randomUUID(), name: "notes" }],
  } as unknown as Parameters<typeof createConversationReadTools>[0]);
  const decided = await tools.decide({
    decision: {
      tool: "propose_routine",
      body: "b",
      name: "look around",
      instructions: "look",
      schedule: DAILY,
      time_zone: "UTC",
      reason: "asked",
      sources: [{ kind: "connector", server: "notes" }],
    },
  } as unknown as Parameters<typeof tools.decide>[0]);
  return decided.outcome === "refused" ? decided.reason : decided.outcome;
};

const start: Way = (heard, sharing) => {
  const press = {
    proposalId: crypto.randomUUID(),
    agentId: AGENT,
    workspaceId: WORKSPACE,
    channelId: CHANNEL,
    threadTs: "1",
  };
  return startRoutineProposal(
    {
      store: {
        startable: async () => ({
          ...heard,
          ...press,
          id: press.proposalId,
          cardThreadTs: press.threadTs,
          draft: {
            name: "Look around",
            instructions: "",
            schedule: DAILY,
            timeZone: "UTC",
            sources: [{ kind: "past_tasks" }],
          },
        }),
        start: async () => "started",
      },
      judgePresser: async () => ({
        status: "allowed",
        principal: { ownerId: WORKSPACE },
        userId: MAKER,
        guest: false,
      }),
      guestsIn: async () => "absent",
      sharingOf: channelSharingNow({ sharing, switchesOf, now }),
      messages: { closeStarted: async () => {} },
      now,
      logger: { info: () => {}, warn: () => {} },
    } as unknown as Parameters<typeof startRoutineProposal>[0],
    press,
  );
};

const run: Way = async (heard, sharing) => {
  const read = routineRunPlaces({
    holdOf: async () => null,
    agents: {
      get: async () => ({
        agent: { status: "active", without_manager: false },
        active_settings: {
          id: crypto.randomUUID(),
          runtime_config_snapshot: {},
        },
      }),
    },
    identities: {
      list: async () => [{ installationId: INSTALLATION, status: "active" }],
      resolveSlackEvent: async () => ({
        status: "resolved",
        agentId: AGENT,
        installationId: INSTALLATION,
      }),
    },
    bindings: { findLiveSlackChannel: async () => bindingOf(heard) },
    places: {
      place: async () => ({
        rollout: "on",
        agentActive: true,
        channelState: "active",
      }),
    },
    apps: { findForAgent: async () => ({ id: crypto.randomUUID() }) },
    budgets: {
      get: async () => ({
        limit: { costUsd: 100, tokens: null },
        usage: {
          costUsd: { agentStopped: false },
          tokens: { agentStopped: null },
        },
      }),
    },
    providerRefused: async () => false,
    sharingOf: channelSharingNow({ sharing, switchesOf, now }),
  } as unknown as Parameters<typeof routineRunPlaces>[0]);
  const at = await read({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    installationId: INSTALLATION,
    channelId: CHANNEL,
    threadTs: null,
    kind: "look_around",
    updatesRepositoryId: null,
  } as RoutineRecord);
  return at.block ?? "opens";
};

const WAYS = { console: console_, draft, start, run };

const INTERNAL = {
  console: "made",
  draft: "accepted",
  start: "started",
  run: "opens",
};
const SHARED = {
  console: "BAD_REQUEST look_around_shared_channel",
  draft: "look_around_not_here",
  start: "unavailable",
  run: "channel_shared",
};
const UNKNOWN = {
  console: "BACKEND_UNAVAILABLE sharing_unconfirmed",
  draft: "sharing_unconfirmed",
  start: "sharing_unconfirmed",
  run: "sharing_unconfirmed",
};

const never = { externalShared: false, sharingObservedAt: null };
const heardAgo = (ms: number) => ({
  externalShared: false,
  sharingObservedAt: new Date(NOW - ms),
});
const fresh = heardAgo(SLACK_CHANNEL_INTERNAL_FRESH_MS);
const old = heardAgo(SLACK_CHANNEL_INTERNAL_FRESH_MS + 1);
const shared = { ...fresh, externalShared: true };
const oldShared = { ...old, externalShared: true };

describe("a look-around set up in the console, drafted in Slack, turned on by [Start] and run", () => {
  test.each([
    ["not shared, heard in the last five minutes", fresh, "unasked", INTERNAL],
    ["shared, heard in the last five minutes", shared, "unasked", SHARED],
    ["shared longer ago, and no longer", oldShared, "internal", INTERNAL],
    ["shared longer ago, and still", oldShared, "external", SHARED],
    ["shared longer ago, and Slack does not say", oldShared, null, SHARED],
    ["shared longer ago, and asking Slack fails", oldShared, "fails", SHARED],
    ["never heard, and Slack says not shared", never, "internal", INTERNAL],
    ["never heard, and Slack says shared", never, "external", SHARED],
    ["never heard, and Slack does not say", never, null, UNKNOWN],
    ["never heard, and asking Slack fails", never, "fails", UNKNOWN],
    ["heard longer ago, and still not shared", old, "internal", INTERNAL],
    ["heard longer ago, and shared since", old, "external", SHARED],
    ["heard longer ago, and Slack does not say", old, null, UNKNOWN],
  ] as const)(
    "goes the same way on all four in a channel %s",
    async (_, heard, answer, expected) => {
      const asks: string[][] = [];
      const sharing: ChannelSharingReadable = {
        async sharingOf(...asked): Promise<SlackChannelSharing | null> {
          asks.push(asked);
          if (answer === "fails") throw new Error("slack is down");
          return answer === "unasked" ? null : answer;
        },
      };
      const came = Object.fromEntries(
        await Promise.all(
          Object.entries(WAYS).map(async ([way, go]) => [
            way,
            await go(heard, sharing),
          ]),
        ),
      );
      expect(came).toEqual(expected);
      expect(asks).toEqual(
        answer === "unasked" ? [] : Array(4).fill([WORKSPACE, AGENT, CHANNEL]),
      );
    },
  );
});
