import { describe, expect, test } from "bun:test";
import { slackNoticeVersionSchema } from "@werft-ai/contracts";
import type { SurfaceOutboxEntry } from "@werft-ai/platform";
import { textLanguage } from "@werft-ai/system";
import {
  enqueueSlackChannelNotices,
  slackChannelNoticeDedupeKey,
  slackChannelNoticeLine,
  slackChannelNoticeText,
} from "./slack-channel-notice.ts";
import {
  slackOutboxPresentation,
  slackOutboxText,
} from "./slack-outbox-render.ts";

const TARGET = {
  workspaceId: "019a0000-0000-7000-8000-0000000000f1",
  agentId: "019A0000-0000-7000-8000-0000000000A1",
  slackAppId: "019a0000-0000-7000-8000-0000000000d1",
  installationId: "019a0000-0000-7000-8000-0000000000c1",
  teamId: "T0ACME",
  channelId: "C0GENERAL",
  noticeVersion: slackNoticeVersionSchema.parse(3),
  attempt: 0,
};

describe("channel notice", () => {
  test("one Korean line, then one Japanese line, that notifies no one", () => {
    const text = slackChannelNoticeText();
    expect(text.split("\n")).toEqual([
      slackChannelNoticeLine("ko"),
      slackChannelNoticeLine("ja"),
    ]);
    const sent = slackOutboxText({ text });
    for (const words of [text, sent, slackChannelNoticeLine("en")]) {
      expect(words).not.toMatch(/@(channel|here|everyone)|<!/);
    }
  });

  test.each(["ko", "en", "ja"] as const)(
    "under an introduction in %s, one line in it",
    (locale) => {
      const line = slackChannelNoticeLine(locale);
      expect(line).not.toContain("\n");
      expect(textLanguage(line)).toBe(locale);
    },
  );

  test("enqueues one row per channel found, keyed by agent, team, channel and version", async () => {
    const rows: SurfaceOutboxEntry[] = [];
    const limits: number[] = [];
    const found = await enqueueSlackChannelNotices({
      outbox: {
        unnoticedChannels: async (limit) => {
          limits.push(limit);
          return [TARGET];
        },
        enqueue: async (entry) => {
          rows.push(entry);
          return "enqueued";
        },
      },
      limit: 7,
    });
    expect(found).toBe(1);
    expect(limits).toEqual([7]);
    expect(rows).toEqual([
      {
        workspaceId: TARGET.workspaceId,
        agentId: TARGET.agentId.toLowerCase(),
        appId: TARGET.slackAppId,
        installationId: TARGET.installationId,
        kind: "channel_notice",
        channelId: "C0GENERAL",
        threadTs: "",
        surfaceUserId: null,
        sessionId: null,
        sessionLinkId: null,
        body: {
          tells: "channel.reads",
          text: slackChannelNoticeText(),
          locale: "ko",
        },
        dedupeKey:
          "channel-notice:019a0000-0000-7000-8000-0000000000a1:T0ACME:C0GENERAL:3",
      },
    ]);
    expect(slackChannelNoticeDedupeKey(TARGET)).toBe(rows[0]?.dedupeKey ?? "");
  });

  test("the grey line opens with one emoji, like the other notices", async () => {
    const rows: SurfaceOutboxEntry[] = [];
    await enqueueSlackChannelNotices({
      outbox: {
        unnoticedChannels: async () => [TARGET],
        enqueue: async (entry) => {
          rows.push(entry);
          return "enqueued";
        },
      },
      limit: 1,
    });
    const [row] = rows;
    if (row === undefined) throw new Error("no row enqueued");
    const presentation = slackOutboxPresentation({
      kind: row.kind,
      body: row.body,
    });
    expect(presentation).toEqual({
      kind: "blocks",
      fallback: true,
      blocks: [
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: "ℹ️ 이 채널의 글을 에이전트가 짧게 읽고 판단합니다. 관여한 것만 남깁니다.\nこのチャンネルのメッセージをエージェントが短く読んで判断します。関わったものだけを残します。",
              verbatim: true,
            },
          ],
        },
      ],
    });
  });

  test("a later attempt after failed rows takes a key of its own", () => {
    expect(slackChannelNoticeDedupeKey({ ...TARGET, attempt: 2 })).toBe(
      "channel-notice:019a0000-0000-7000-8000-0000000000a1:T0ACME:C0GENERAL:3:2",
    );
  });

  test("a store without the sweep enqueues nothing", async () => {
    expect(
      await enqueueSlackChannelNotices({
        outbox: {
          enqueue: async () => {
            throw new Error("not reached");
          },
        },
        limit: 5,
      }),
    ).toBe(0);
  });
});
