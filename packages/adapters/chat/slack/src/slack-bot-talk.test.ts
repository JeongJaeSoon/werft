import { describe, expect, test } from "bun:test";
import type {
  BotTalkFacts,
  BotTalkTurn,
  SessionLinkRecord,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { botTalkWaits } from "./slack-bot-talk.ts";
import type { SlackThreadNoticeRecord } from "./slack-notice-sink.ts";
import { slackThreadNoticeEntry } from "./slack-outbox-enqueue.ts";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";

const NOW = new Date("2026-12-12T10:00:00.000Z");

const claim = {
  id: "inbox-1",
  eventId: "Ev1",
  slackAppId: "app-row",
  teamId: "T0TEAM",
} as unknown as SurfaceInboundClaim;

const link: SessionLinkRecord = {
  id: "link-1",
  workspaceId: "ws",
  installationId: "inst",
  surfaceBindingId: "bind",
  surfaceRef: "C0CHAN:100.000100",
  channelId: "C0CHAN",
  threadId: "100.000100",
  openedByTs: "100.000100",
  agentId: "agent",
  releaseId: "rel",
  sessionId: "session-1",
  createdBy: null,
  revokedAt: null,
};

const thanks: BotTalkTurn = {
  sequence: 2,
  message: "thanks",
  reply: "you're welcome",
  tools: [],
};

/** The helper over facts a store gives, and the lines it asked for. */
async function waits(read: Partial<BotTalkFacts>) {
  const lines: SlackThreadNoticeRecord[] = [];
  const asked: unknown[] = [];
  const waited = await botTalkWaits(
    {
      botTalk: {
        facts: async (...args) => {
          asked.push(args);
          return {
            now: NOW,
            lastSequence: 7,
            talkSince: null,
            turns: [],
            ...read,
          };
        },
      },
      notices: {
        record: async () => {},
        recordInThread: async (line) => {
          lines.push(line);
        },
        threadEntry: async () => {
          throw new Error("not used");
        },
      },
      logger: { info: () => {}, warn: () => {} },
    },
    claim,
    link,
    "session-1",
  );
  return { waited, lines, asked };
}

describe("a bot's mention in a thread with a session", () => {
  test("bot talk that repeated itself waits, with one grey Werft line in the thread", async () => {
    const { waited, lines } = await waits({ turns: [thanks, thanks, thanks] });
    expect(waited).toBe(true);
    expect(lines).toEqual([
      {
        workspaceId: "ws",
        agentId: "agent",
        installationId: "inst",
        slackAppId: "app-row",
        teamId: "T0TEAM",
        channelId: "C0CHAN",
        threadTs: "100.000100",
        sessionId: "session-1",
        sessionLinkId: "link-1",
        notice: { message: "botTalkWaitsForPerson" },
        onceKey: "T0TEAM:C0CHAN:100.000100:bot_talk_wait:7",
      },
    ]);
    const [line] = lines;
    if (line === undefined) throw new Error("no line");
    const entry = slackThreadNoticeEntry(line, "ko");
    expect(entry.kind).toBe("failure_notice");
    expect(slackOutboxPresentation(entry)).toEqual({
      kind: "blocks",
      fallback: true,
      blocks: [
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: "ℹ️ Werft 안내 · 사람 없이 봇과 같은 말을 되풀이하거나 진전 없이 주고받고 있어 여기서 기다려요. 사람이 이 스레드에 글을 쓰면 이어 가요",
              verbatim: true,
            },
          ],
        },
      ],
    });
  });

  test("talk with no person and no progress for thirty minutes waits too", async () => {
    const { waited, lines } = await waits({
      turns: [thanks],
      talkSince: new Date("2026-12-12T09:30:00.000Z"),
    });
    expect(waited).toBe(true);
    expect(lines.map((line) => line.notice)).toEqual([
      { message: "botTalkWaitsForPerson" },
    ]);
  });

  test("every mention of one stop asks for the line under one key", async () => {
    const first = await waits({ turns: [thanks, thanks, thanks] });
    const again = await waits({ turns: [thanks, thanks, thanks] });
    expect(again.lines.map((line) => line.onceKey)).toEqual(
      first.lines.map((line) => line.onceKey),
    );
  });

  test("once a person wrote, no talk is read since: the mention goes on, with no line", async () => {
    const { waited, lines, asked } = await waits({ turns: [] });
    expect(waited).toBe(false);
    expect(lines).toEqual([]);
    expect(asked).toEqual([
      [
        "session-1",
        [
          "get_ci_status",
          "get_workflow_run",
          "get_push_request",
          "attach_repository",
          "mcp__github__get_ci_status",
          "mcp__github__get_workflow_run",
          "mcp__github__get_push_request",
          "mcp__github__attach_repository",
        ],
        12,
      ],
    ]);
  });
});
