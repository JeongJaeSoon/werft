import { describe, expect, test } from "bun:test";
import { channelIntroductionStep } from "./channel-introduction.ts";
import type { ChannelIntroductionPlace } from "./ports/channel-introduction-store.ts";

const READY: ChannelIntroductionPlace = {
  home: false,
  mode: "on",
  listen: "free",
  status: "ready",
  rollout: "on",
  shadowDay: null,
};

describe("the step of a channel a person invited the agent to", () => {
  test.each<[string, Partial<ChannelIntroductionPlace>, string]>([
    ["a ready channel listening to every message", {}, "queued"],
    ["a ready channel listening for mentions", { listen: "mention" }, "queued"],
    [
      "a private channel waiting for approval",
      { status: "pending_approval" },
      "awaiting_approval",
    ],
    ["the home channel, which has its welcome", { home: true }, "home"],
    ["a channel turned off", { mode: "off" }, "binding_off"],
    ["a channel that listens to nothing", { listen: "off" }, "not_listening"],
    ["an agent whose rollout is off", { rollout: "off" }, "rollout_not_on"],
    [
      "an agent whose rollout is only shadow",
      { rollout: "shadow" },
      "rollout_not_on",
    ],
    [
      "a new agent waiting at off for its first invite",
      { rollout: "off", shadowDay: "awaits_invite" },
      "queued",
    ],
    [
      "a new agent in the shadow day its first invite began",
      { rollout: "shadow", shadowDay: "listening" },
      "queued",
    ],
    [
      "a new agent waiting at off, in a private channel waiting for approval",
      {
        rollout: "off",
        shadowDay: "awaits_invite",
        status: "pending_approval",
      },
      "awaiting_approval",
    ],
    ["a channel the bot left", { status: "left" }, "not_ready"],
    ["a channel Slack deleted", { status: "gone" }, "not_ready"],
  ])("%s", (_name, place, step) => {
    expect(channelIntroductionStep({ ...READY, ...place })).toBe(step as never);
  });

  test("a home channel turned off is skipped as the home, before anything else", () => {
    expect(
      channelIntroductionStep({
        ...READY,
        home: true,
        mode: "off",
        listen: "off",
        rollout: "off",
        status: "pending_approval",
      }),
    ).toBe("home");
  });

  test("a private channel waiting for approval that listens to nothing is not held for it", () => {
    expect(
      channelIntroductionStep({
        ...READY,
        listen: "off",
        status: "pending_approval",
      }),
    ).toBe("not_listening");
  });
});
