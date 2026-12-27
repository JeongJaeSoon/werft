import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type { HiddenWork, SurfaceInboundClaim } from "@werft-ai/platform";
import {
  adminHiddenLineKey,
  earliestTs,
  hiddenWorkLineKey,
  hiddenWorkNotice,
  tellHiddenWork,
} from "./slack-hidden-work.ts";
import type { SlackThreadNoticeRecord } from "./slack-notice-sink.ts";
import { createSlackSessionHandler } from "./slack-session-handler.ts";

describe("a post in a thread an admin hid", () => {
  const hiding = randomUUID();
  const BOT = "U0BOT";

  /**
   * The handler with what it reads up to the hiding. It is given nothing to
   * judge, hold or start a turn with, so to go on past it throws.
   */
  async function receive(
    event: Record<string, unknown>,
    inCodeChannel = false,
  ) {
    const lines: SlackThreadNoticeRecord[] = [];
    const asked: unknown[] = [];
    const handler = createSlackSessionHandler({
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: "ws",
          agentId: "agent",
          identity: { id: "id", revision: 1 },
          installationId: "inst",
          botUserId: BOT,
          allowedBotUserIds: ["U0OTHERBOT"],
          werftBotUserIds: [],
        }),
      },
      sessionLinks: { closedSessions: async () => [] },
      threadSessions: { route: async () => ({ link: null, sessionId: null }) },
      inbox: { followers: async () => [] },
      bindings: {
        findLiveSlackChannel: async () => ({
          status: "ready",
          mode: "on",
          listen: "free",
          approvedAt: null,
          channelKind: "public_channel",
        }),
      },
      stops: { stoppedBefore: async () => false },
      boundReplies: {
        hiddenByAdmin: async (thread: unknown) => {
          asked.push(thread);
          return { id: hiding, inCodeChannel };
        },
      },
      notices: {
        recordInThread: async (line: SlackThreadNoticeRecord) => {
          lines.push(line);
        },
      },
      logger: { info: () => {}, warn: () => {} },
    } as never);
    const receipt = await handler({
      id: "row-1",
      eventId: "Ev1",
      appId: "A1",
      teamId: "T1",
      agentId: "agent",
      workspaceId: "ws",
      slackAppId: "sa",
      payload: {
        event: {
          channel: "C1",
          ts: "2.0",
          thread_ts: "1.0",
          user: "U1",
          channel_type: "channel",
          ...event,
        },
      },
    } as unknown as SurfaceInboundClaim);
    return { receipt, lines, asked };
  }

  test("a person who calls the agent there is asked for a new thread, by one line a hiding, and no turn is made", async () => {
    const { receipt, lines, asked } = await receive({
      type: "app_mention",
      text: `<@${BOT}> go on`,
    });
    expect(receipt).toBeUndefined();
    expect(asked).toEqual([
      { installationId: "inst", channelId: "C1", threadTs: "1.0" },
    ]);
    expect(lines).toMatchObject([
      {
        threadTs: "1.0",
        sessionId: null,
        notice: { message: "writeInNewThread" },
        onceKey: adminHiddenLineKey(hiding),
      },
    ]);
  });

  test("in a code channel of it the words are others and name no channel, once whatever thread it is asked in", async () => {
    const lines = [];
    for (const thread_ts of ["1.0", "5.0"]) {
      const told = await receive(
        { type: "app_mention", text: `<@${BOT}> go on`, thread_ts },
        true,
      );
      lines.push(...told.lines);
    }
    expect(lines.map((line) => line.notice)).toEqual([
      { message: "codeChannelHidden" },
      { message: "codeChannelHidden" },
    ]);
    const keys = new Set(lines.map((line) => line.onceKey));
    expect([...keys]).toEqual([adminHiddenLineKey(hiding, "C1")]);
    // The thread it came from is still told its own.
    expect(keys.has(adminHiddenLineKey(hiding))).toBe(false);
    for (const locale of ["ko", "en", "ja"] as const) {
      expect(SLACK_NOTICE_MESSAGES[locale].codeChannelHidden).not.toMatch(
        /[#<]|https?:|\{/,
      );
    }
  });

  test("a bot is told nothing", async () => {
    const { receipt, lines, asked } = await receive({
      type: "app_mention",
      text: `<@${BOT}> go on`,
      user: "U0OTHERBOT",
      bot_id: "B0OTHER",
    });
    expect(asked).toHaveLength(1);
    expect({ receipt, lines }).toEqual({ receipt: undefined, lines: [] });
  });
});

describe("a post in the thread of work the cleanup hides", () => {
  const purgeAfter = new Date("2026-12-20T09:30:41.500Z");
  const ids = {
    sessionId: randomUUID(),
    sessionLinkId: randomUUID(),
    noticeId: randomUUID(),
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    installationId: randomUUID(),
  };
  const hidden: HiddenWork = {
    sessionId: ids.sessionId,
    sessionLinkId: ids.sessionLinkId,
    noticeId: ids.noticeId,
    task: true,
    purgeAfter,
    turns: 3,
    language: null,
  };

  function told(options: { fromBot?: boolean; deleted?: boolean } = {}) {
    const lines: SlackThreadNoticeRecord[] = [];
    const holds: unknown[] = [];
    const run = tellHiddenWork(
      {
        boundReplies: {
          deletedPosts: async (_place, tss) =>
            options.deleted === true ? [...tss] : [],
          holdFrom: async (hold) => {
            holds.push(hold);
          },
        },
        notices: {
          recordInThread: async (line) => {
            lines.push(line);
          },
        },
      },
      {
        hidden,
        workspaceId: ids.workspaceId,
        agentId: ids.agentId,
        installationId: ids.installationId,
        slackAppId: "A0APP",
        teamId: "T0TEAM",
        channelId: "C0CHAN",
        threadTs: "100.000000",
        surfaceRef: "slack:T0TEAM:C0CHAN:100.000000",
        ts: "100.000300",
        batchTs: ["100.000400", "100.000200"],
        slackUserId: "U0ALICE",
        fromBot: options.fromBot ?? false,
      },
    );
    return run.then(() => ({ lines, holds }));
  }

  test("a person's post enqueues the deletion's one line, marked from the earliest post it goes with, as a hidden session's", async () => {
    const onceKey = `session_cleanup_notice:${ids.installationId}:slack:T0TEAM:C0CHAN:100.000000:session_hidden:${ids.sessionId}:${ids.noticeId}`;
    expect(
      hiddenWorkLineKey(
        {
          installationId: ids.installationId,
          surfaceRef: "slack:T0TEAM:C0CHAN:100.000000",
          sessionId: ids.sessionId,
        },
        ids.noticeId,
      ),
    ).toBe(onceKey);
    expect(await told()).toEqual({
      lines: [
        {
          workspaceId: ids.workspaceId,
          agentId: ids.agentId,
          installationId: ids.installationId,
          slackAppId: "A0APP",
          teamId: "T0TEAM",
          channelId: "C0CHAN",
          threadTs: "100.000000",
          sessionId: ids.sessionId,
          sessionLinkId: ids.sessionLinkId,
          notice: { message: "cleanupHiddenTask", time: purgeAfter },
          onceKey,
          readerSlackUserId: "U0ALICE",
          held: { fromTs: "100.000200", turns: 3, hidden: true },
        },
      ],
      holds: [
        {
          sessionId: ids.sessionId,
          // The outbox's key as it is: its start is what a muted thread's
          // claim lets through.
          dedupeKey: onceKey,
          ts: "100.000200",
          turns: 3,
          hidden: true,
        },
      ],
    });
  });

  test("a bot's post, and one with a delete mark, has nothing enqueued", async () => {
    expect(await told({ fromBot: true })).toEqual({ lines: [], holds: [] });
    expect(await told({ deleted: true })).toEqual({ lines: [], holds: [] });
  });

  test("a task is told as one, any other session as a session, with the last moment it may be restored", () => {
    expect(hiddenWorkNotice({ task: true, purgeAfter })).toEqual({
      message: "cleanupHiddenTask",
      time: purgeAfter,
    });
    expect(hiddenWorkNotice({ task: false, purgeAfter })).toEqual({
      message: "cleanupHiddenSession",
      time: purgeAfter,
    });
  });

  test("the earliest ts is read as Slack orders it, past a double's digits", () => {
    expect(earliestTs("100.000300", [])).toBe("100.000300");
    expect(earliestTs("100.000300", ["100.00001", "99.999999"])).toBe(
      "99.999999",
    );
    expect(earliestTs("1700000000.000002", ["1700000000.000001"])).toBe(
      "1700000000.000001",
    );
  });
});
