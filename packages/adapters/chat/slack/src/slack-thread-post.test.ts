import { describe, expect, test } from "bun:test";
import {
  type SurfaceAiLabel,
  type SurfaceOutboxClaim,
  THREAD_POST_TEXT_MAX,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import {
  SLACK_TEXT_MAX,
  slackOutboxPresentation,
} from "./slack-outbox-render.ts";
import {
  slackPostedByBlocks,
  slackPostedBySuffix,
  slackPostedByText,
} from "./slack-posted-by.ts";

// A result a personal session posted to its thread goes out as the agent's
// words over one line: who posted it. The post knows no account and no
// server, so the line names neither.

const post = (
  body: Partial<SurfaceOutboxClaim["body"]> = {},
  over: Partial<SurfaceOutboxClaim> = {},
  // Left off the body: a row with no language, or with no one to name.
  without: readonly ("locale" | "posted_by")[] = [],
): SurfaceOutboxClaim => ({
  id: "row-1",
  claimToken: "token-1",
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "slack-app-1",
  installationId: "installation-1",
  kind: "thread_post",
  channelId: "C0ROOM",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: null,
  body: {
    text: "The summary.",
    ...(without.includes("posted_by") ? {} : { posted_by: "Minji Kim" }),
    ...(without.includes("locale") ? {} : { locale: "ko" as const }),
    ...body,
  },
  dedupeKey: "thread_post:C0ROOM:1700000000.000100:session-1:abc",
  ...over,
});

const line = (text: string) => ({
  type: "context",
  elements: [{ type: "plain_text", text, emoji: false }],
});

describe("the line under a thread post", () => {
  test("says who posted it, and nothing else, in the post's language", () => {
    expect(slackPostedByText(post())).toBe("Minji Kim님이 올림");
    expect(slackPostedByText(post({ locale: "en" }))).toBe(
      "Posted by Minji Kim",
    );
    expect(slackPostedByText(post({ locale: "ja" }))).toBe(
      "Minji Kimさんが投稿",
    );
    expect(slackPostedByText(post({}, {}, ["locale"]))).toBe(
      "Posted by Minji Kim",
    );
    // No account, no connection and no server is named in any language.
    for (const locale of ["ko", "en", "ja"] as const) {
      expect(slackPostedByText(post({ locale }))).not.toMatch(
        /계정|연결|서버|account|connect|server|アカウント|連携|サーバー/i,
      );
    }
  });

  test("is no line of any other row, and none without a name", () => {
    expect(slackPostedByText(post({}, { kind: "reply" }))).toBeNull();
    expect(slackPostedByText(post({}, {}, ["posted_by"]))).toBeNull();
    expect(slackPostedByText(post({ posted_by: "  " }))).toBeNull();
    expect(slackPostedByBlocks(post({}, { kind: "reply" }))).toEqual([]);
    expect(slackPostedBySuffix(post({}, { kind: "reply" }))).toBe("");
  });

  test("keeps a name to one short line, as plain text in its block and escaped in the text", () => {
    const name = "Eve <!channel> <@U0VICTIM>\n*boss*";
    expect(
      slackPostedByBlocks(post({ posted_by: name, locale: "en" })),
    ).toEqual([line("Posted by Eve <!channel> <@U0VICTIM> *boss*")]);
    const suffix = slackPostedBySuffix(post({ posted_by: name, locale: "en" }));
    expect(suffix).toStartWith("\n\nPosted by Eve ");
    expect(suffix).not.toContain("<!channel>");
    expect(suffix).not.toContain("<@U0VICTIM>");
    expect(slackPostedByText(post({ posted_by: "x".repeat(200) }))).toBe(
      `${"x".repeat(79)}…님이 올림`,
    );
  });
});

describe("a thread post as it is shown", () => {
  test("is the text, then who posted it; with the AI line last when the agent carries one", () => {
    expect(slackOutboxPresentation(post())).toEqual({
      kind: "blocks",
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: "The summary.", verbatim: true },
        },
        line("Minji Kim님이 올림"),
      ],
      fallback: true,
    });
    const label: SurfaceAiLabel = { requestedBy: null };
    expect(slackOutboxPresentation(post(), undefined, label)).toEqual({
      kind: "blocks",
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: "The summary.", verbatim: true },
        },
        line("Minji Kim님이 올림"),
        line("AI 에이전트 · Werft"),
      ],
      fallback: true,
    });
  });

  test("takes a text as long as the post tool takes", () => {
    expect(THREAD_POST_TEXT_MAX).toBe(SLACK_TEXT_MAX);
  });
});

describe("a thread post as it is sent", () => {
  type Sent = {
    method: "post" | "ephemeral";
    channelId?: string;
    threadTs?: string;
    text?: string;
    blocks?: unknown[];
    username?: string;
  };
  const OK: SlackSendResponse = {
    httpStatus: 200,
    retryAfterHeader: null,
    body: { ok: true, ts: "1700000000.000200" },
  };

  async function deliver(aiLabel?: SurfaceAiLabel, refuseBlocks = false) {
    const sent: Sent[] = [];
    let refused = refuseBlocks;
    const send =
      (method: Sent["method"]) => async (_token: string, input: object) => {
        sent.push({ method, ...(input as Omit<Sent, "method">) });
        if (!refused || !("blocks" in input)) return OK;
        refused = false;
        return { ...OK, body: { ok: false, error: "invalid_blocks" } };
      };
    const delivery = createRowDelivery({
      slack: {
        postMessage: send("post") as SlackBotSender["postMessage"],
        postEphemeral: send("ephemeral") as SlackBotSender["postEphemeral"],
        userImage: async () => null,
      },
      botToken: async () => "bot",
      consoleOrigin: "https://console.example",
    });
    const outcome = await delivery.direct({
      row: post(),
      attempts: 1,
      begin: async () => ({
        agentName: "Notes Agent",
        taskTitle: null,
        ...(aiLabel === undefined ? {} : { aiLabel }),
      }),
    });
    return { sent, outcome };
  }

  test("goes to its thread as a post everyone there reads, under the agent's name, with who posted it", async () => {
    const { sent, outcome } = await deliver({ requestedBy: null });
    expect(outcome.kind).toBe("sent");
    expect(sent).toEqual([
      {
        method: "post",
        channelId: "C0ROOM",
        threadTs: "1700000000.000100",
        text: "The summary.\n\nMinji Kim님이 올림\n\nAI 에이전트 · Werft",
        blocks: [
          {
            type: "section",
            text: { type: "mrkdwn", text: "The summary.", verbatim: true },
          },
          line("Minji Kim님이 올림"),
          line("AI 에이전트 · Werft"),
        ],
        username: "Notes Agent",
      },
    ]);
  });

  test("still says who posted it when Slack refuses the blocks and the text goes alone", async () => {
    const { sent } = await deliver(undefined, true);
    expect(
      sent.map((call) => [call.method, call.text, "blocks" in call]),
    ).toEqual([
      ["post", "The summary.\n\nMinji Kim님이 올림", true],
      ["post", "The summary.\n\nMinji Kim님이 올림", false],
    ]);
  });
});
