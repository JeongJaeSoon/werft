import { describe, expect, test } from "bun:test";
import type {
  AuthorizationDecision,
  SlackChannelSharing,
  SurfaceChannelKind,
  SurfaceMembership,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import type {
  SurfaceBindingRecord,
  SurfaceBindingStore,
} from "./ports/surface-binding-store.ts";
import { createSurfaceBindingService } from "./surface-binding-service.ts";

const WORKSPACE = crypto.randomUUID();
const CHANNEL = {
  agentId: crypto.randomUUID(),
  installationId: crypto.randomUUID(),
  channelId: "C0DEALS",
};
const JOINED: SurfaceMembership = { state: "joined", error: null };
const FAILED: SurfaceMembership = {
  state: "join_failed",
  error: "restricted_action",
};

type Slack = {
  kind?: SurfaceChannelKind;
  sharing?: SlackChannelSharing | null;
  /** What Slack answers the join; null when it did not answer. */
  join?: SurfaceMembership | null;
  live?: Partial<SurfaceBindingRecord>;
  stopped?: boolean;
};

/** Everything the pick did, in order. */
async function watch(slack: Slack) {
  const did: string[] = [];
  const service = createSurfaceBindingService({
    authorization: {
      authorize: async () =>
        ({ outcome: "allow", reason_code: "ok" }) as AuthorizationDecision,
    },
    store: {
      findLiveSlackChannel: async () =>
        slack.live === undefined
          ? null
          : ({ ...CHANNEL, ...slack.live } as SurfaceBindingRecord),
      set: async (input) => {
        did.push(`save ${input.mode} ${input.listen} home=${input.home}`);
        return slack.stopped
          ? { outcome: "reason_required" }
          : {
              outcome: "set",
              receiptId: crypto.randomUUID(),
              droppedBuffered: 0,
              binding: {
                ...CHANNEL,
                id: "made",
                revision: 1,
                home: input.home,
                membership: null,
              } as SurfaceBindingRecord,
            };
      },
    } as Partial<SurfaceBindingStore> as SurfaceBindingStore,
    unjoined: {
      dropUnjoined: async ({ bindingId, revision }) => {
        did.push(`drop ${bindingId}@${revision}`);
      },
    },
    channels: {
      kindOf: async () => slack.kind ?? "public_channel",
      sharingOf: async () =>
        slack.sharing === undefined ? "internal" : slack.sharing,
    },
    guests: { guestsIn: async () => "absent" },
    join: async () => {
      did.push("join");
      return slack.join === undefined ? JOINED : slack.join;
    },
  });
  const refusal = await service.watchSlackChannel(
    testCaller(WORKSPACE),
    CHANNEL,
  );
  return [refusal, ...did];
}

const live = (overrides: Partial<SurfaceBindingRecord> = {}) => ({
  mode: "on" as const,
  listen: "free" as const,
  status: "ready" as const,
  membership: JOINED,
  ...overrides,
});

describe("a channel picked for a look-around to watch", () => {
  test("[보안] the agent hears mentions alone there from before it is in it: the setting is saved, then it joins", async () => {
    expect(await watch({})).toEqual([
      null,
      "save on mention home=false",
      "join",
    ]);
  });

  test("where it cannot join, or Slack does not answer, the setting made for it goes and the channel is not taken", async () => {
    for (const join of [FAILED, null]) {
      expect(await watch({ join })).toEqual([
        "not_in_channel",
        "save on mention home=false",
        "join",
        "drop made@1",
      ]);
    }
  });

  test("[보안] a private channel, one another organization shares and one Slack would not tell of are not joined", async () => {
    expect(await watch({ kind: "private_channel" })).toEqual([
      "private_channel",
    ]);
    expect(await watch({ sharing: "external" })).toEqual(["external_shared"]);
    expect(await watch({ sharing: null })).toEqual(["sharing_unconfirmed"]);
  });

  test("a channel the agent is set in keeps its settings, and is refused where it is off or the bot is not in it", async () => {
    expect(await watch({ live: live() })).toEqual([null, "join"]);
    expect(await watch({ live: live({ mode: "off" }) })).toEqual([
      "channel_off",
    ]);
    expect(await watch({ live: live({ listen: "off" }) })).toEqual([
      "channel_off",
    ]);
    expect(
      await watch({ live: live({ membership: FAILED }), join: FAILED }),
    ).toEqual(["not_in_channel", "join"]);
    expect(
      await watch({ live: live({ status: "gone", membership: null }) }),
    ).toEqual(["not_in_channel"]);
  });

  test("a channel an emergency stop holds is not turned on again by picking it", async () => {
    expect(await watch({ stopped: true })).toEqual([
      "channel_off",
      "save on mention home=false",
    ]);
  });
});
