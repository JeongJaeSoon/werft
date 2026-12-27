import { describe, expect, test } from "bun:test";
import {
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import type {
  ChannelSwitches,
  SharedChannelSwitches,
  SharedChannelUse,
} from "../access-control/index.ts";
import { channelSharingNow } from "./channel-sharing-now.ts";

const NOW = Date.UTC(2026, 11, 27, 9);
const ALL = { calls: true, tools: true, files: true };
const NONE = { calls: false, tools: false, files: false };

function setup(options: {
  said?: SlackChannelSharing | null;
  heard?: { externalShared: boolean; ageMs: number };
  workspace?: SharedChannelSwitches;
  channel?: ChannelSwitches;
}) {
  const order: string[] = [];
  const sharingNow = channelSharingNow({
    now: () => NOW,
    sharing: {
      async sharingOf() {
        order.push("slack");
        return options.said ?? null;
      },
    },
    async switchesOf() {
      order.push("switches");
      return {
        workspace: options.workspace ?? ALL,
        channel: options.channel ?? ALL,
      };
    },
  });
  const heard = options.heard;
  return {
    order,
    ask: (use: SharedChannelUse) =>
      sharingNow(
        {
          workspaceId: "w",
          agentId: "a",
          channelId: "C1",
          externalShared: heard?.externalShared ?? false,
          sharingObservedAt:
            heard === undefined ? null : new Date(NOW - heard.ageMs),
        },
        use,
      ),
  };
}

describe("whether sharing keeps an agent from something in a channel", () => {
  test("a channel no one shares takes everything, whatever is turned off", async () => {
    const { ask, order } = setup({
      said: "internal",
      workspace: NONE,
      channel: NONE,
    });
    for (const use of ["call", "tools", "files", "listen", "recall"] as const) {
      expect(await ask(use)).toBe("internal");
    }
    expect(order).not.toContain("switches");
  });

  test.each([
    ["call", { calls: false }, {}, "external"],
    ["call", {}, { tools: false, files: false }, "internal"],
    ["tools", {}, {}, "internal"],
    ["tools", { tools: false }, {}, "external"],
    ["tools", { calls: false }, {}, "external"],
    ["tools", {}, { tools: false }, "external"],
    ["files", {}, {}, "internal"],
    ["files", { files: false }, {}, "external"],
    ["files", {}, { files: false }, "external"],
    ["listen", {}, {}, "external"],
    ["recall", {}, {}, "external"],
    ["own_account", {}, {}, "external"],
    ["hand_off", {}, {}, "external"],
  ] as const)(
    "shared, %s with the workspace's %p and the channel's %p: %s",
    async (use, workspace, channel, answer) => {
      const { ask } = setup({
        said: "external",
        workspace: { ...ALL, ...workspace },
        channel: { ...ALL, ...channel },
      });
      expect(await ask(use)).toBe(answer);
    },
  );

  test("one Slack does not tell about is taken as shared, and said to be unknown", async () => {
    const { ask } = setup({ said: null, channel: NONE });
    expect(await ask("call")).toBe("internal");
    expect(await ask("tools")).toBeNull();
    expect(await ask("recall")).toBeNull();
  });

  test("Slack is asked again past five minutes, shared or not, and the switches are read after it answers", async () => {
    for (const externalShared of [true, false]) {
      const fresh = setup({
        heard: { externalShared, ageMs: SLACK_CHANNEL_INTERNAL_FRESH_MS },
      });
      await fresh.ask("tools");
      expect(fresh.order).not.toContain("slack");
      const old = setup({
        said: "external",
        heard: { externalShared, ageMs: SLACK_CHANNEL_INTERNAL_FRESH_MS + 1 },
      });
      await old.ask("tools");
      expect(old.order).toEqual(["slack", "switches"]);
    }
  });

  test("one last heard shared stays so while Slack does not answer", async () => {
    const { ask } = setup({
      said: null,
      channel: NONE,
      heard: {
        externalShared: true,
        ageMs: SLACK_CHANNEL_INTERNAL_FRESH_MS + 1,
      },
    });
    expect(await ask("recall")).toBe("external");
    expect(await ask("tools")).toBe("external");
  });

  test("tools and files that are on go on for five minutes after Slack said who shares the channel, and no longer until it says so again", async () => {
    const answers = async (
      ageMs: number,
      said: SlackChannelSharing | null = null,
    ) => {
      const { ask } = setup({ said, heard: { externalShared: true, ageMs } });
      return [await ask("tools"), await ask("files"), await ask("call")];
    };
    const minute = 60_000;
    expect(await answers(minute)).toEqual(Array(3).fill("internal"));
    expect(await answers(60 * minute)).toEqual([null, null, "internal"]);
    expect(await answers(60 * minute, "external")).toEqual(
      Array(3).fill("internal"),
    );
  });

  test("what is on for a channel never heard of is not known", async () => {
    const { ask } = setup({ said: null });
    expect(await ask("tools")).toBeNull();
    expect(await ask("files")).toBeNull();
  });
});
