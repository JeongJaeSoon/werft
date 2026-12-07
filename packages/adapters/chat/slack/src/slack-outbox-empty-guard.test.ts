import { describe, expect, test } from "bun:test";
import type {
  SurfaceAiLabel,
  SurfaceOutboxClaim,
  SurfaceOutboxKind,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import {
  SLACK_GUARD_CLOSES_MAX,
  slackOutboxGuard,
} from "./slack-outbox-render.ts";
import {
  type SlackPrompt,
  slackPromptMessage,
  slackQuestionView,
  slackSettledCard,
} from "./slack-prompts.ts";

// A text the guard empties only by its closing cap: four closing reads leave
// a chain, so it comes out empty rather than as the one main would have.
const DEEP =
  "<!channel[<#<!subteam^](a<#".repeat(SLACK_GUARD_CLOSES_MAX) +
  "<C08AWAY22>" +
  ">)>>](2)>".repeat(SLACK_GUARD_CLOSES_MAX);
const DONE = "The answer is done. See it on the web";

type Call = { method: string; input: Record<string, unknown> };

const ok = (ts = "1700000000.000200"): SlackSendResponse => ({
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts },
});
const refused = (error: string): SlackSendResponse => ({
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: false, error },
});

// Slack's own refusals of an empty message: no text and no blocks is
// `no_text`; a section with no text is `invalid_blocks`.
function emptyRefusal(input: Record<string, unknown>) {
  const blocks = input.blocks as
    | { type: string; text?: { text: string } }[]
    | undefined;
  if (blocks === undefined || blocks.length === 0) {
    return String(input.text ?? "").trim() === "" ? "no_text" : null;
  }
  for (const block of blocks) {
    if (block.type === "section" && (block.text?.text ?? "").trim() === "") {
      return "invalid_blocks";
    }
  }
  return null;
}

function wired() {
  const calls: Call[] = [];
  const answer = (method: string) => async (_token: string, input: object) => {
    const record = input as Record<string, unknown>;
    calls.push({ method, input: record });
    const error = emptyRefusal(record);
    return error === null ? ok() : refused(error);
  };
  const delivery = createRowDelivery({
    slack: {
      postMessage: answer("chat.postMessage") as SlackBotSender["postMessage"],
      postEphemeral: answer(
        "chat.postEphemeral",
      ) as SlackBotSender["postEphemeral"],
      editMessage: answer("chat.update") as NonNullable<
        SlackBotSender["editMessage"]
      >,
      userImage: async () => null,
    },
    botToken: async () => "bot",
    consoleOrigin: null,
  });
  return { calls, delivery };
}

const row = (
  kind: SurfaceOutboxKind,
  body: SurfaceOutboxClaim["body"],
  over: Partial<SurfaceOutboxClaim> = {},
): SurfaceOutboxClaim => ({
  id: `row-${kind}`,
  claimToken: "token",
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "slack-app-1",
  installationId: "installation-1",
  kind,
  channelId: "C0ROOM1",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: "link-1",
  body,
  dedupeKey: `${kind}:1`,
  ...over,
});

const posted =
  (begun: object = { agentName: "Notes Agent", taskTitle: null }) =>
  async () =>
    begun as never;

async function send(claim: SurfaceOutboxClaim, begun?: object) {
  const { calls, delivery } = wired();
  const outcome = await delivery.direct({
    row: claim,
    attempts: 1,
    begin: posted(begun),
  });
  return { calls, outcome };
}

const LABEL: SurfaceAiLabel = { requestedBy: "Ada" };
const LABELLED = {
  agentName: "Notes Agent",
  taskTitle: null,
  aiLabel: LABEL,
};
const AI_LINE = "AI agent · Werft";

describe("a row the guard empties by its cap", () => {
  test("the cap empties the text the guard is given", () => {
    const { guard } = slackOutboxGuard({
      kind: "reply",
      channelId: "C0ROOM1",
      conversationScope: null,
    });
    expect(guard(DEEP)).toBe("");
  });

  // Each way a row goes out: Slack's refusal of an empty message (no_text,
  // invalid_blocks) never comes, so no retry or failure follows, and the
  // reader sees the done line.
  test.each([
    [
      "a reply's post",
      () => row("reply", { text: DEEP, locale: "en" }),
      undefined,
      ["chat.postMessage", DONE],
    ],
    [
      "a reply with a table",
      () =>
        row("reply", {
          text: `| a | b |\n|---|---|\n| ${DEEP} | x |`,
          locale: "en",
        }),
      undefined,
      ["chat.postMessage", DONE],
    ],
    [
      "a reply's post under the AI line, in blocks",
      () => row("reply", { text: DEEP, locale: "en" }),
      LABELLED,
      ["chat.postMessage", `${DONE}\n\n${AI_LINE}`],
    ],
    [
      "a progress update's edit",
      () => row("progress", { text: DEEP, locale: "en" }),
      {
        agentName: "Notes Agent",
        taskTitle: null,
        progress: { ts: "1700000000.000150", reposted: false },
      },
      ["chat.update", DONE],
    ],
    [
      "a notice's ephemeral",
      () =>
        row("notice", { text: DEEP, locale: "en" }, { surfaceUserId: "U0A" }),
      undefined,
      ["chat.postEphemeral", DONE],
    ],
    [
      "a notice's ephemeral while the AI line is on, which a notice goes without",
      () =>
        row("notice", { text: DEEP, locale: "en" }, { surfaceUserId: "U0A" }),
      LABELLED,
      ["chat.postEphemeral", DONE],
    ],
    [
      "a notice's post in the thread",
      () => row("notice", { text: DEEP, locale: "en" }),
      undefined,
      ["chat.postMessage", DONE],
    ],
    [
      "a failure notice's post",
      () => row("failure_notice", { text: DEEP, locale: "en" }),
      undefined,
      ["chat.postMessage", DONE],
    ],
  ] as const)("%s goes out as the done line", async (_, make, begun, sent) => {
    const { calls, outcome } = await send(make(), begun);
    expect(outcome).toEqual({ kind: "sent", ref: "1700000000.000200" });
    expect(calls.map((call) => [call.method, call.input.text])).toEqual([
      [...sent],
    ]);
  });

  test("the blocks of a labelled post carry the done line, not an empty text", async () => {
    const { calls } = await send(
      row("reply", { text: DEEP, locale: "en" }),
      LABELLED,
    );
    expect(calls[0]?.input.blocks).toEqual([
      {
        type: "section",
        text: { type: "mrkdwn", text: DONE, verbatim: true },
      },
      {
        type: "context",
        elements: [
          {
            type: "plain_text",
            text: "AI agent · Werft · Requested by Ada",
            emoji: false,
          },
        ],
      },
    ]);
  });
});

const CARD_GUARD = slackOutboxGuard({
  kind: "input_notice",
  channelId: "C0ROOM1",
  conversationScope: null,
}).guard;

// Every plain_text and mrkdwn text in a card's blocks, none of it empty.
const texts = (node: unknown): string[] => {
  if (Array.isArray(node)) return node.flatMap(texts);
  if (typeof node !== "object" || node === null) return [];
  const record = node as Record<string, unknown>;
  const own =
    (record.type === "plain_text" || record.type === "mrkdwn") &&
    typeof record.text === "string"
      ? [record.text]
      : [];
  return [...own, ...Object.values(record).flatMap(texts)];
};

describe("a card text the guard empties by its cap", () => {
  const QUESTION: SlackPrompt = {
    kind: "question",
    sessionId: "s-1",
    requestId: "q",
    questions: [
      {
        question_id: "q-1",
        prompt: DEEP,
        options: [
          { option_id: "o0", label: DEEP },
          { option_id: "o1", label: "plain" },
        ],
        multi_select: false,
        allow_free_text: false,
      },
    ],
    expiresAt: "2026-11-03T00:00:00Z",
  };

  test("a card first drawn keeps a mark in each text and its fallback line", () => {
    const card = slackPromptMessage(QUESTION, {
      locale: "en",
      requesterSlackUserId: "U0ASKER",
      guard: CARD_GUARD,
    });
    expect(texts(card.blocks).every((text) => text.trim() !== "")).toBe(true);
    expect(texts(card.blocks)).toContain("…");
    expect(card.text.trim()).not.toBe("");
  });

  test("the question modal keeps a mark in each text", () => {
    const view = slackQuestionView(
      QUESTION.questions as never,
      { s: "s-1", r: "q", c: "C0ROOM1", m: "1.1", t: "1.0" },
      "en",
      CARD_GUARD,
    );
    expect(texts(view).every((text) => text.trim() !== "")).toBe(true);
  });

  test("a settled card redrawn keeps a mark in each text", () => {
    const card = slackSettledCard(
      {
        locale: "en",
        linkUrl: "https://console.example/sessions/s-1",
        decidedVia: "slack",
        deciderSlackUserId: "U0DECIDER",
        display: {
          kind: "question",
          questions: QUESTION.questions,
          answers: [
            { question_id: "q-1", selected_option_ids: ["o0"], typed: false },
          ],
          state: "answered",
          decision: null,
          decidedByUserId: "019a0000-0000-7000-8000-00000000d0e1",
          closedReason: null,
          createdAt: "2026-11-03T00:00:00Z",
          expiresAt: "2026-11-03T01:00:00Z",
        } as never,
      },
      CARD_GUARD,
    );
    expect(card).not.toBeNull();
    expect(texts(card?.blocks).every((text) => text.trim() !== "")).toBe(true);
    expect(card?.text.trim()).not.toBe("");
  });
});
