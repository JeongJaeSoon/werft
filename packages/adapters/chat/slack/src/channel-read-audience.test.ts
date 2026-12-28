import { expect, test } from "bun:test";
import { createChannelReadAudience } from "./channel-read-audience.ts";
import { SlackApiError } from "./slack-config-api.ts";

const CHANNEL = {
  workspaceId: "ws-1",
  agentId: "agent-1",
  installationId: "install-1",
  teamId: "T1",
  channelId: "C1",
};

type Place = {
  kind: "public_channel" | "private_channel";
  sharing: "internal" | "external";
};

function setup() {
  const state = {
    connected: true,
    // Null: Slack does not answer.
    place: null as Place | null,
    asked: [] as unknown[],
  };
  const audience = createChannelReadAudience({
    guests: {
      guestsWithin: (question, waitMs) => {
        state.asked.push([question, waitMs]);
        return Promise.resolve("present");
      },
    },
    slack: {
      channelPlace: () =>
        state.place === null
          ? Promise.reject(
              new SlackApiError(
                "conversations.info",
                "channel_not_found",
                true,
              ),
            )
          : Promise.resolve({ ...state.place, organizations: [] }),
    },
    botToken: () => Promise.resolve(state.connected ? "bot" : null),
  });
  return { state, audience };
}

test("who is in the channel is the guest check's word, waited for five seconds", async () => {
  const s = setup();
  expect(await s.audience.outsidersIn(CHANNEL)).toBe("present");
  expect(s.state.asked).toEqual([[CHANNEL, 5_000]]);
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
