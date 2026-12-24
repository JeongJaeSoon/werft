import { expect, test } from "bun:test";
import { createChannelReadAudience } from "./channel-read-audience.ts";
import type { ChannelGuests } from "./slack-channel-guests.ts";
import { SlackApiError } from "./slack-config-api.ts";

const CHANNEL = {
  workspaceId: "ws-1",
  agentId: "agent-1",
  installationId: "install-1",
  teamId: "T1",
  channelId: "C1",
};

function setup() {
  const state = {
    answers: [] as ChannelGuests[],
    connected: true,
    // Null: Slack does not answer.
    place: null as {
      kind: "public_channel" | "private_channel";
      sharing: "internal" | "external";
    } | null,
  };
  let clock = 0;
  const audience = createChannelReadAudience({
    guests: { guests: async () => state.answers.shift() ?? "unknown" },
    slack: {
      async channelPlace() {
        if (state.place === null) {
          throw new SlackApiError(
            "conversations.info",
            "channel_not_found",
            true,
          );
        }
        return state.place;
      },
    },
    botToken: async () => (state.connected ? "bot" : null),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return { state, audience, waited: () => clock };
}

test("waits a while for who is in the channel, then answers what it says", async () => {
  const s = setup();
  s.state.answers = ["unknown", "unknown", "absent"];
  expect(await s.audience.outsidersIn(CHANNEL)).toBe("absent");
  expect(s.waited()).toBeGreaterThan(0);
});

test("answers unknown once the wait is over", async () => {
  const s = setup();
  expect(await s.audience.outsidersIn(CHANNEL)).toBe("unknown");
  expect(s.waited()).toBe(5_000);
});

test("a channel is told of only as Slack shows it public", async () => {
  const s = setup();
  expect(await s.audience.publicChannel(CHANNEL)).toBeNull();
  s.state.place = { kind: "private_channel", sharing: "internal" };
  expect(await s.audience.publicChannel(CHANNEL)).toBeNull();
  s.state.place = { kind: "public_channel", sharing: "external" };
  expect(await s.audience.publicChannel(CHANNEL)).toEqual({
    sharing: "external",
  });
  s.state.connected = false;
  expect(await s.audience.publicChannel(CHANNEL)).toBeNull();
});
