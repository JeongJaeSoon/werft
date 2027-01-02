import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type { HiddenWork, SurfaceInboundClaim } from "@werft-ai/platform";
import {
  adminHiddenLineKey,
  hiddenWorkLineKey,
  tellHiddenThread,
} from "./slack-hidden-work.ts";
import type {
  SlackNoticeRecord,
  SlackThreadNoticeRecord,
} from "./slack-notice-sink.ts";
import { createSlackSessionHandler } from "./slack-session-handler.ts";

describe("a post in a thread an owner hid", () => {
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
    const alone: SlackNoticeRecord[] = [];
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
        record: async (line: SlackNoticeRecord) => {
          alone.push(line);
        },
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
    return { receipt, lines, alone, asked };
  }

  test("a person who calls the agent there is asked alone for a new thread, by one line a hiding, and no turn is made", async () => {
    const { receipt, lines, alone, asked } = await receive({
      type: "app_mention",
      text: `<@${BOT}> go on`,
    });
    expect(receipt).toBeUndefined();
    expect(asked).toEqual([
      { installationId: "inst", channelId: "C1", threadTs: "1.0" },
    ]);
    expect(lines).toEqual([]);
    expect(alone).toMatchObject([
      {
        threadTs: "1.0",
        slackUserId: "U1",
        notice: { message: "writeInNewThread" },
        onceKey: adminHiddenLineKey(hiding, "U1"),
        // The one key the outbox lets go to a hidden thread.
        unlessThreadLine: true,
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
    for (const locale of ["ko", "en", "ja"] as const) {
      expect(SLACK_NOTICE_MESSAGES[locale].codeChannelHidden).not.toMatch(
        /[#<]|https?:|\{/,
      );
    }
  });

  test("a bot is told nothing", async () => {
    const { receipt, lines, alone, asked } = await receive({
      type: "app_mention",
      text: `<@${BOT}> go on`,
      user: "U0OTHERBOT",
      bot_id: "B0OTHER",
    });
    expect(asked).toHaveLength(1);
    expect({ receipt, lines, alone }).toEqual({
      receipt: undefined,
      lines: [],
      alone: [],
    });
  });
});

describe("a post in the thread of a session whose deletion is booked as unused", () => {
  const post = {
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    installationId: randomUUID(),
    slackAppId: "A0APP",
    teamId: "T0TEAM",
    channelId: "C0CHAN",
    threadTs: "100.000000",
    surfaceRef: "C0CHAN:100.000000",
    ts: "100.000300",
    slackUserId: "U0ALICE",
    fromBot: false,
  };
  const hidden: HiddenWork = {
    sessionId: randomUUID(),
    noticeId: randomUUID(),
    returnable: true,
  };

  /** What came of a post there: whether it ends here, its lines, its use. */
  async function told(
    options: {
      fromBot?: boolean;
      deleted?: boolean;
      returnable?: boolean;
      heard?: boolean;
      /** Its days ran out between the look and the use. */
      late?: boolean;
    } = {},
  ) {
    const lines: SlackNoticeRecord[] = [];
    const used: unknown[] = [];
    const ended = await tellHiddenThread(
      {
        boundReplies: {
          hiddenByAdmin: async () => null,
          hiddenWork: async () => ({
            ...hidden,
            returnable: options.returnable ?? true,
          }),
          deletedPosts: async (_place, tss) =>
            options.deleted === true ? [...tss] : [],
          useAgain: async (sessionId, who) => {
            used.push([sessionId, who.slackUserId]);
            return options.late !== true;
          },
        },
        audience: {
          unheardReason: async () =>
            options.heard === false ? "guest_author" : null,
        },
        botToken: async () => null,
        notices: {
          record: async (line) => {
            lines.push(line);
          },
          recordInThread: async () => {
            throw new Error("told the thread");
          },
        },
        logger: { info: () => {} },
      },
      {},
      { ...post, fromBot: options.fromBot ?? false },
    );
    return { ended, lines, used };
  }

  test("of a person the agent hears calls it off, and goes on as any other", async () => {
    expect(await told()).toEqual({
      ended: false,
      lines: [],
      used: [[hidden.sessionId, "U0ALICE"]],
    });
  });

  test("of a bot, of one the agent does not hear, and one deleted since, does nothing", async () => {
    for (const of of [{ fromBot: true }, { heard: false }, { deleted: true }]) {
      expect(await told(of)).toEqual({ ended: true, lines: [], used: [] });
    }
  });

  test.each([
    ["once its days are over", { returnable: false }, 0],
    ["as its days run out", { late: true }, 1],
  ] as const)(
    "%s is asked alone for a new thread, by one line a deletion",
    async (_when, options, uses) => {
      const { ended, lines, used } = await told(options);
      expect([ended, used.length]).toEqual([true, uses]);
      expect(lines).toMatchObject([
        {
          threadTs: post.threadTs,
          slackUserId: "U0ALICE",
          notice: { message: "writeInNewThread" },
          onceKey: hiddenWorkLineKey(
            { ...post, sessionId: hidden.sessionId },
            hidden.noticeId,
          ),
          unlessThreadLine: true,
        },
      ]);
    },
  );

  test("the line's key starts as the cleanup's do, so a muted thread is told it", () => {
    expect(hiddenWorkLineKey({ ...post, sessionId: "s" }, "n")).toBe(
      `session_cleanup_notice:${post.installationId}:${post.surfaceRef}:session_hidden:s:n:U0ALICE`,
    );
  });
});
