import { describe, expect, test } from "bun:test";
import {
  slackOutboxChannelRefused,
  slackOutboxDmThreadRefused,
} from "./slack-outbox-channel.ts";

describe("slackOutboxChannelRefused", () => {
  test("refuses a Slack user id as the channel, but for an approval wait's, an agent manager's, a publisher's and a bell's direct message", () => {
    for (const channelId of ["U0PERSON", "W0GRIDPERSON"]) {
      for (const kind of [
        "reply",
        "failure_notice",
        "model_notice",
        "notice",
      ]) {
        expect(slackOutboxChannelRefused({ kind, channelId })).toBe(true);
      }
      for (const kind of [
        "approval_dm",
        "agent_admin_dm",
        "publish_dm",
        "finish_dm",
      ]) {
        expect(slackOutboxChannelRefused({ kind, channelId })).toBe(false);
      }
    }
    for (const channelId of ["C0PUBLIC", "G0PRIVATE", "D0DIRECT"]) {
      expect(slackOutboxChannelRefused({ kind: "reply", channelId })).toBe(
        false,
      );
    }
  });
});

describe("slackOutboxDmThreadRefused", () => {
  const dm = { channelId: "D0OWNER", threadTs: "", body: {} };

  test("refuses an answer, a progress message or a report at the top of a DM", () => {
    for (const kind of [
      "reply",
      "conversation_reply",
      "progress",
      "failure_notice",
      "notice",
      "input_notice",
      "action_notice",
      "model_notice",
      "instruction",
      "reaction",
      "welcome",
      "channel_notice",
    ]) {
      expect(slackOutboxDmThreadRefused({ ...dm, kind })).toBe(true);
    }
  });

  test("lets a web input's mirror and the stop line stand at the top of a DM", () => {
    expect(slackOutboxDmThreadRefused({ ...dm, kind: "input_mirror" })).toBe(
      false,
    );
    expect(
      slackOutboxDmThreadRefused({ ...dm, kind: "emergency_stop_notice" }),
    ).toBe(false);
  });

  test("lets a line of the DM's own talk stand at its top", () => {
    const kind = "conversation_reply";
    expect(
      slackOutboxDmThreadRefused({ ...dm, kind, body: { in_talk: true } }),
    ).toBe(false);
  });

  test("takes any row in a DM thread, and leaves channels alone", () => {
    expect(
      slackOutboxDmThreadRefused({
        ...dm,
        threadTs: "100.000100",
        kind: "reply",
      }),
    ).toBe(false);
    for (const channelId of ["C0OPS", "G0PRIVATE"]) {
      expect(
        slackOutboxDmThreadRefused({ ...dm, channelId, kind: "reply" }),
      ).toBe(false);
    }
  });
});
