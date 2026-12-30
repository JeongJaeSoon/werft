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
const CARRIED = {
  ts: "1792800000.000300",
  requester: { kind: "slack_user", id: "U0A2" },
  inboundEventId: "00000000-0000-4000-8000-0000000000e1",
};
const SOURCES = {
  direct: [{ team_id: "T0A1", channel_id: "C0A1", ts: "1792800000.000300" }],
  inherited: [],
};
const STANDING = {
  kind: "slack_user" as const,
  teamId: "T0A1",
  id: "U0A2",
  standing: "member" as const,
};
const WRITTEN = {
  place: { teamId: "T0A1", channelId: "C0A1", ts: "1792800000.000300" },
  writer: { kind: "slack_user" as const, id: "U0A2" },
};

describe("a Slack input's origin", () => {
  test("reads back the message and the intake it was made of, the same objects", () => {
    const intake = {
      topic: {
        ...TOPICS,
        judgment: { rule: { decision: "reply", reason: "default_reply" } },
        carried: [CARRIED, { ...CARRIED, inboundEventId: null }],
        ownInboundEventId: "00000000-0000-4000-8000-0000000000e2",
      } as never,
      sources: SOURCES,
      standings: [STANDING, { ...STANDING, kind: "bot" as const, id: null }],
      written: [
        WRITTEN,
        {
          ...WRITTEN,
          writer: { kind: "bot" as const, id: "B1", userId: "U1" },
        },
        { ...WRITTEN, writer: { kind: "unknown" as const } },
      ],
      talkBefore: { text: "the talk before", direct: SOURCES.direct },
    };
    const read = readMessageOrigin(messageOrigin(MESSAGE, intake));
    expect(read?.message).toBe(MESSAGE);
    expect(read?.intake).toBe(intake);
    expect(read?.intake.topic).toBe(intake.topic);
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
      { ...origin, intake: { sources: { direct: [] }, standings: [] } },
      {
        ...origin,
        intake: { sources: { direct: [null], inherited: [] }, standings: [] },
      },
      { ...origin, intake: { talkBefore: { text: "the talk before" } } },
      { ...origin, intake: { talkBefore: { text: "", direct: [] } } },
      {
        ...origin,
        intake: { talkBefore: { text: "the talk before", direct: [null] } },
      },
      // What the posts' authors are goes with the posts.
      { ...origin, intake: { sources: SOURCES } },
      { ...origin, intake: { standings: [STANDING] } },
      {
        ...origin,
        intake: {
          sources: SOURCES,
          standings: [{ ...STANDING, standing: "admin" }],
        },
      },
      {
        ...origin,
        intake: { written: [{ ...WRITTEN, writer: { kind: "slack_user" } }] },
      },
      // Never the post's text.
      { ...origin, intake: { written: [{ ...WRITTEN, text: "the post" }] } },
      { ...origin, intake: { topic: { ...TOPICS, engagement: "heard" } } },
      { ...origin, intake: { topic: { ...TOPICS, topicId: "t1" } } },
      {
        ...origin,
        intake: { topic: { ...TOPICS, judgment: { rule: "reply" } } },
      },
      { ...origin, ref: { ...MESSAGE, ts: "a while ago" } as never },
      { ...origin, ref: { ...MESSAGE, thread_ts: "root" } as never },
      { ...origin, ref: { ...MESSAGE, channel_id: "C 0A1" } as never },
      { ...origin, ref: { ...MESSAGE, team_id: "T/0A1" } as never },
      ...[
        { ...CARRIED, ts: "a while ago" },
        { ...CARRIED, requester: { kind: "member", id: "U0A2" } },
        { ...CARRIED, requester: { kind: "slack_user", id: "" } },
        { ...CARRIED, inboundEventId: "row-1" },
        { ts: CARRIED.ts, requester: CARRIED.requester },
      ].map((post) => ({
        ...origin,
        intake: { topic: { ...TOPICS, carried: [post] } },
      })),
      {
        ...origin,
        intake: {
          topic: {
            ...TOPICS,
            judgment: { rule: { decision: "none", reason: "default_reply" } },
          },
        },
      },
      {
        ...origin,
        intake: {
          topic: {
            ...TOPICS,
            judgment: { rule: { decision: "reply", reason: "stray_reply" } },
          },
        },
      },
      { ...origin, intake: { topic: { ...TOPICS, ownInboundEventId: 7 } } },
      {
        ...origin,
        intake: { topic: { ...TOPICS, ownInboundEventId: "row-1" } },
      },
    ]) {
      expect(readMessageOrigin(unread)).toBeNull();
    }
  });
});
