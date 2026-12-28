import { describe, expect, test } from "bun:test";
import { slackMessageUrl } from "@werft-ai/contracts";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import { slackAiLabelBlock, slackAiLabelText } from "./slack-ai-label.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import { slackCutLine } from "./slack-cut-line.ts";
import { SLACK_TEXT_MAX } from "./slack-outbox-render.ts";

const CUT = `…\n\n${slackCutLine({})}`;

// A conversation turn's answer, posted in its thread under the agent's name,
// ending with the AI line.

type Posted = Parameters<SlackBotSender["postMessage"]>[1];

const row = (
  body: SurfaceOutboxClaim["body"],
  over: Partial<SurfaceOutboxClaim> = {},
): SurfaceOutboxClaim => ({
  id: "row-conversation-reply",
  claimToken: "claim",
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "slack-app-1",
  installationId: "installation-1",
  kind: "conversation_reply",
  channelId: "C0ROOM1",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: null,
  sessionLinkId: null,
  body,
  dedupeKey: "conversation_reply:turn-1",
  conversationTurnId: null,
  conversationScope: {
    kind: "channel",
    teamId: "T0ACME",
    channelId: "C0ROOM1",
  },
  ...over,
});

function deliveryAnswering(answers: SlackSendResponse["body"][]) {
  const posted: Posted[] = [];
  const delivery = createRowDelivery({
    slack: {
      postMessage: async (_token, input) => {
        posted.push(input);
        return {
          httpStatus: 200,
          retryAfterHeader: null,
          body: answers.shift() ?? { ok: true, ts: "1700000000.000200" },
        };
      },
      postEphemeral: async () => {
        throw new Error("a conversation reply is never ephemeral");
      },
      userImage: async () => null,
    },
    botToken: async () => "bot",
    consoleOrigin: null,
  });
  const deliver = (claim: SurfaceOutboxClaim) =>
    delivery.direct({
      row: claim,
      attempts: 1,
      begin: async () => ({ agentName: "Notes Agent", taskTitle: null }),
    });
  return { deliver, posted };
}

const contextOf = (input: Posted | undefined): unknown =>
  (input?.blocks as unknown[] | undefined)?.at(-1);

describe("a conversation reply row", () => {
  test("posts in its thread as the agent, ending with the AI line", async () => {
    const { deliver, posted } = deliveryAnswering([]);
    expect(
      await deliver(
        row({ text: "The plan is set.", locale: "ko", requested_by: "Ada" }),
      ),
    ).toEqual({ kind: "sent", ref: "1700000000.000200" });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      channelId: "C0ROOM1",
      threadTs: "1700000000.000100",
      username: "Notes Agent",
      text: "The plan is set.\n\nAI 에이전트 · Werft",
    });
    expect(posted[0]?.blocks).toEqual([
      {
        type: "section",
        text: { type: "mrkdwn", text: "The plan is set.", verbatim: true },
        expand: true,
      },
      slackAiLabelBlock("ko", "Ada"),
    ]);
  });

  test("what the agent says unasked is left for Slack to fold, whatever its kind", async () => {
    const { deliver, posted } = deliveryAnswering([]);
    const text = "By the way. ".repeat(100);
    await deliver(row({ text, unasked: true }));
    await deliver(row({ text }, { kind: "look_around_post" }));
    expect(posted).toHaveLength(2);
    expect(JSON.stringify(posted)).not.toContain("expand");
  });

  test("a section reads no name as a link, and a bare URL stays one", async () => {
    const { deliver, posted } = deliveryAnswering([]);
    await deliver(
      row({ text: "see #general and https://example.com/a?x=1", locale: "en" }),
    );
    const [first] = posted[0]?.blocks as {
      text: { text: string; verbatim?: boolean };
    }[];
    expect(first?.text.verbatim).toBe(true);
    expect(first?.text.text).toBe(
      "see #general and <https://example.com/a?x=1>",
    );
  });

  test.each([
    ["ko", "이 버그를 고치는 작업이 이미 있습니다"],
    ["en", "A task for this is already under way"],
    ["ja", "この不具合を直すタスクがすでにあります"],
  ] as const)(
    "an answer that points to a task's thread links it in %s, however it wrote the link",
    async (locale, said) => {
      const { deliver, posted } = deliveryAnswering([]);
      const url = slackMessageUrl("C0ROOM1", "1700000000.000300");
      for (const [written, shown] of [
        [`${said}: ${url}`, `${said}: <${url}>`],
        [`[${said}](${url})`, `${said} (<${url}>)`],
        [`<${url}|${said}>`, `${said} (<${url}>)`],
      ] as const) {
        posted.length = 0;
        await deliver(row({ text: written, locale }));
        const [first] = posted[0]?.blocks as { text: { text: string } }[];
        expect(first?.text.text).toBe(shown);
      }
    },
  );

  test("a line past a section and a long code block still end with the AI line and the requester", async () => {
    const { deliver, posted } = deliveryAnswering([]);
    const code = `\`\`\`\n${"code line\n".repeat(700)}\`\`\``;
    await deliver(
      row({
        text: `${"x".repeat(3_500)}\n\n${code}`,
        locale: "en",
        requested_by: "Ada",
      }),
    );
    const blocks = posted[0]?.blocks as {
      type: string;
      text?: { text: string; verbatim?: boolean };
    }[];
    expect(blocks.length).toBeGreaterThan(2);
    expect<unknown>(blocks.at(-1)).toEqual(slackAiLabelBlock("en", "Ada"));
    expect(JSON.stringify(blocks.at(-1))).toContain("Requested by Ada");
    for (const block of blocks.slice(0, -1)) {
      expect(block.type).toBe("section");
      expect(block.text?.verbatim).toBe(true);
      const text = block.text?.text ?? "";
      expect(text.length).toBeLessThanOrEqual(3_000);
      expect(text.split("```").length % 2).toBe(1);
    }
  });

  test("a table in the answer keeps its table block, and refused blocks fall back to the row list", async () => {
    const answer = [
      "Repos:",
      "",
      "| repo | state |",
      "| --- | --- |",
      "| acme/web | default |",
    ].join("\n");
    const { deliver, posted } = deliveryAnswering([
      { ok: false, error: "invalid_blocks" },
    ]);
    await deliver(row({ text: answer, locale: "en", requested_by: "Ada" }));
    const types = (posted[0]?.blocks as { type: string }[]).map((b) => b.type);
    expect(types).toEqual(["section", "table", "context"]);
    expect(posted).toHaveLength(2);
    expect(posted[1]?.blocks).toBeUndefined();
    expect(posted[1]?.text).toBe(
      "Repos:\n\n*acme/web* — state: default\n\nAI agent · Werft",
    );
  });

  test("a name never becomes a mention or a link", async () => {
    const name = "<@U0BOSS> & <!here> <https://evil.example|click>";
    const { deliver, posted } = deliveryAnswering([]);
    await deliver(row({ text: "Done.", locale: "en", requested_by: name }));
    // Plain text in the block: Slack reads no control there.
    expect(contextOf(posted[0])).toEqual({
      type: "context",
      elements: [
        {
          type: "plain_text",
          text: `AI agent · Werft · Requested by ${name}`,
          emoji: false,
        },
      ],
    });
    // Slack parses the text: the name stays out of it.
    expect(posted[0]?.text).toBe("Done.\n\nAI agent · Werft");
  });

  test("a bare URL as a name stays out of the text Slack links", async () => {
    const name = "https://evil.example";
    const { deliver, posted } = deliveryAnswering([
      { ok: false, error: "invalid_blocks" },
    ]);
    await deliver(row({ text: "Done.", locale: "en", requested_by: name }));
    expect(JSON.stringify(posted[0]?.blocks)).toContain(name);
    expect(posted).toHaveLength(2);
    expect(posted[1]?.blocks).toBeUndefined();
    expect(posted[1]?.text).toBe("Done.\n\nAI agent · Werft");
  });

  test("an answer cut to Slack's limit keeps the AI line whole", async () => {
    const { deliver, posted } = deliveryAnswering([]);
    // Allowed in length, past the limit once each & is escaped.
    await deliver(row({ text: "&".repeat(16_000), locale: "en" }));
    const text = posted[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    expect(text.endsWith(`${CUT}\n\nAI agent · Werft`)).toBe(true);
  });

  test.each([
    ["plain text", "word ".repeat(9_000)],
    ["a table", `| a | b |\n|---|---|\n| 1 | 2 |\n\n${"word ".repeat(9_000)}`],
    ["more than the guard reads", "word ".repeat(33_000)],
  ])(
    "a long answer of %s is cut ahead of its blocked-address line, which goes whole before the link",
    async (_name, answer) => {
      const { deliver, posted } = deliveryAnswering([]);
      const tail = "Blocked addresses: `example.com:443`";
      await deliver(
        row({
          text: `${answer}\n\n${tail}`,
          tail,
          link_url: "https://app.example/sessions/x",
          locale: "en",
        }),
      );
      const text = posted[0]?.text ?? "";
      expect(text.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
      expect(text).toContain(
        `${CUT}\n\n${tail}\n\n<https://app.example/sessions/x|`,
      );
    },
  );

  test("the answer loses group mentions and channels outside its conversation", async () => {
    const { deliver, posted } = deliveryAnswering([]);
    await deliver(
      row({ text: "@here see <#C0OTHER9> and <#C0ROOM1>", locale: "en" }),
    );
    const text = posted[0]?.text ?? "";
    expect(text).not.toContain("@here");
    expect(text).not.toContain("C0OTHER9");
    expect(text).toContain("C0ROOM1");
    expect(JSON.stringify(posted[0]?.blocks)).not.toContain("C0OTHER9");
  });
});

describe("a row that takes a line's post down", () => {
  const removal = row(
    { text: "cannot answer now", locale: "en", remove_post: true },
    { kind: "progress" },
  );

  function deleting(answer: unknown) {
    const deleted: { channelId: string; ts: string }[] = [];
    const delivery = createRowDelivery({
      slack: {
        postMessage: async () => {
          throw new Error("a removal posts nothing");
        },
        postEphemeral: async () => {
          throw new Error("a removal posts nothing");
        },
        userImage: async () => null,
        deleteMessage: async (_token, input) => {
          deleted.push(input);
          return { httpStatus: 200, retryAfterHeader: null, body: answer };
        },
      },
      botToken: async () => "bot",
      consoleOrigin: null,
    });
    const deliver = (ts: string | null) =>
      delivery.direct({
        row: removal,
        attempts: 1,
        begin: async () => ({
          agentName: "Notes Agent",
          taskTitle: null,
          progress: { ts, reposted: true },
        }),
      });
    return { deliver, deleted };
  }

  const TS = "1700000000.000300";

  test("deletes that post and nothing else", async () => {
    const { deliver, deleted } = deleting({ ok: true, ts: TS });
    expect(await deliver(TS)).toEqual({ kind: "sent", ref: TS });
    expect(deleted).toEqual([{ channelId: "C0ROOM1", ts: TS }]);
  });

  test("a post already gone is what was asked", async () => {
    const { deliver } = deleting({ ok: false, error: "message_not_found" });
    expect(await deliver(TS)).toEqual({ kind: "sent", ref: TS });
  });

  test("a delete Slack refuses is tried again as any send, with no post in its place", async () => {
    const { deliver } = deleting({ ok: false, error: "cant_delete_message" });
    expect(await deliver(TS)).toMatchObject({
      kind: "retry",
      code: "cant_delete_message",
    });
  });

  test("with no post to name, nothing is asked of Slack", async () => {
    const { deliver, deleted } = deleting({ ok: true });
    expect((await deliver(null)).kind).toBe("failed");
    expect(deleted).toEqual([]);
  });
});

describe("the AI line", () => {
  test("is worded in the row's language, the requester only when known", () => {
    expect(slackAiLabelText("ja", "Ada")).toBe(
      "AIエージェント · Werft · Ada さんの依頼",
    );
    expect(slackAiLabelText(undefined)).toBe("AI agent · Werft");
    expect(slackAiLabelText("ko", "  ")).toBe("AI 에이전트 · Werft");
  });

  test("cuts a long name", () => {
    const line = slackAiLabelText("en", "x".repeat(200));
    expect(line).toBe(`AI agent · Werft · Requested by ${"x".repeat(79)}…`);
  });
});
