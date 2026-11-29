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
const TOPICS = TOPIC as object;
const SOURCES = {
  direct: [{ team_id: "T0A1", channel_id: "C0A1", ts: "1792800000.000300" }],
  inherited: [],
};

describe("a Slack input's origin", () => {
  test("reads back the message and the intake it was made of, the same objects", () => {
    const intake = { topic: TOPIC, sources: SOURCES };
    const read = readMessageOrigin(messageOrigin(MESSAGE, intake));
    expect(read?.message).toBe(MESSAGE);
    expect(read?.intake).toBe(intake);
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
      // More than the message's place.
      { ...origin, ref: { ...MESSAGE, text: "the post" } as never },
      { ...origin, intake: null },
      { ...origin, intake: [] },
      { ...origin, intake: { topic: TOPIC, who: "U0A1" } },
      { ...origin, intake: { topic: { topicId: TOPIC } } },
      { ...origin, intake: { sources: { direct: [] } } },
      { ...origin, intake: { sources: { direct: [null], inherited: [] } } },
      { ...origin, intake: { topic: { ...TOPICS, engagement: "heard" } } },
      { ...origin, intake: { topic: { ...TOPICS, topicId: "t1" } } },
      {
        ...origin,
        intake: { topic: { ...TOPICS, judgment: { rule: "reply" } } },
      },
      { ...origin, intake: { topic: { ...TOPICS, carried: [{ ts: "1.2" }] } } },
      { ...origin, intake: { topic: { ...TOPICS, ownInboundEventId: 7 } } },
    ]) {
      expect(readMessageOrigin(unread)).toBeNull();
    }
  });
});
