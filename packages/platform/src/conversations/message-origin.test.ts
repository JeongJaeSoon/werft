import { describe, expect, test } from "bun:test";
import type { SlackMessageRef } from "@werft-ai/contracts";
import { messageOrigin, readMessageOrigin } from "./message-origin.ts";

const MESSAGE: SlackMessageRef = {
  team_id: "T0A1",
  channel_id: "C0A1",
  ts: "1792800000.000200",
  thread_ts: "1792800000.000100",
  permalink: null,
};
const TOPIC = {
  topicId: "00000000-0000-4000-8000-0000000000c1",
  engagement: "bound",
} as never;
const SOURCES = {
  direct: [{ team_id: "T0A1", channel_id: "C0A1", ts: "1792800000.000300" }],
  inherited: [],
};

describe("a Slack input's origin", () => {
  test("reads back the message and the intake it was made of, the same objects", () => {
    const read = readMessageOrigin(
      messageOrigin(MESSAGE, { topic: TOPIC, sources: SOURCES }),
    );
    expect(read?.message).toBe(MESSAGE);
    expect(read?.intake.topic).toBe(TOPIC);
    expect(read?.intake.sources).toBe(SOURCES);
    expect(readMessageOrigin(messageOrigin(MESSAGE))?.intake).toEqual({});
  });

  test("is none that Slack reads when it is another surface's, or its message or intake cannot be read", () => {
    const origin = messageOrigin(MESSAGE, { topic: TOPIC });
    for (const unread of [
      { ...origin, surface: "web" },
      { ...origin, surface: "teams" },
      { ...origin, ref: { ...MESSAGE, ts: "" } as never },
      { ...origin, ref: { channel_id: "C0A1", ts: "1" } as never },
      { ...origin, intake: null },
      { ...origin, intake: [] },
      { ...origin, intake: { topic: TOPIC, who: "U0A1" } },
      { ...origin, intake: { topic: { topicId: TOPIC } } },
      { ...origin, intake: { sources: { direct: [] } } },
    ]) {
      expect(readMessageOrigin(unread)).toBeNull();
    }
  });
});
