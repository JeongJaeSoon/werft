import { describe, expect, test } from "bun:test";
import type {
  SurfaceOutboxEntry,
  SurfaceOwnerPrompt,
} from "@werft-ai/platform";
import { enqueueSlackOwnerPrompts } from "./slack-outbox-enqueue.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import type { SlackPrompt } from "./slack-prompts.ts";
import {
  slackThreadPostCard,
  THREAD_POST_CARD_TEXT_MAX,
  THREAD_POST_REQUEST_TOOL,
} from "./slack-thread-post-card.ts";

// [Security] An allow of the post tool posts that very input. So the card
// that carries [Allow] shows the whole text, as written; a text it cannot
// show whole gets no button and is answered on the web.

const SESSION = "019a0000-0000-7000-8000-0000000000a5";
const VALUE = JSON.stringify({ s: SESSION, r: "toolu_1" });
const WEB = `https://console.example/sessions/${SESSION}`;

const asked = (
  input: unknown,
  over: Partial<Extract<SlackPrompt, { kind: "permission" }>> = {},
  // Held by auto mode's classifier, or asked as any tool is.
  held = true,
): SlackPrompt => ({
  kind: "permission",
  sessionId: SESSION,
  requestId: "toolu_1",
  tool: "mcp__werft__post_to_thread",
  input,
  context: {},
  ...(held
    ? { classifier: { verdict: "blocked", reason: "Names a person's salary" } }
    : {}),
  expiresAt: "2026-11-03T00:00:00Z",
  ...over,
});
const options = {
  locale: "en",
  requesterSlackUserId: "U0OWNER",
  linkUrl: WEB,
} as const;

type Block = {
  type: string;
  text?: { type: string; text: string };
  elements?: { action_id?: string; url?: string; text?: unknown }[];
};
const cardOf = (
  prompt: SlackPrompt,
  given: Parameters<typeof slackThreadPostCard>[1] = options,
) => {
  const card = slackThreadPostCard(prompt, given);
  if (card === null) throw new Error("no card");
  const blocks = card.blocks as Block[];
  return {
    card,
    blocks,
    /** The plain texts between the label and what follows the post's text. */
    shown: blocks
      .filter((block) => block.text?.type === "plain_text")
      .map((block) => block.text?.text),
    actions: blocks
      .filter((block) => block.type === "actions")
      .flatMap((block) => block.elements ?? [])
      .map((element) => element.action_id),
  };
};

describe("the card of a call of the post tool", () => {
  test("names the tool as a request names it", () => {
    expect(THREAD_POST_REQUEST_TOOL).toBe("mcp__werft__post_to_thread");
  });

  test("shows the whole text over [Allow] and [Deny], with why auto mode held it", () => {
    const text = "Dana's offer:\n- base 180k\n- start in March";
    const { card } = cardOf(asked({ text }));
    expect(card.blocks).toEqual([
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "<@U0OWNER> *Auto mode blocked a tool call*",
        },
      },
      {
        type: "section",
        text: {
          type: "plain_text",
          text: "Text to post to the thread",
          emoji: false,
        },
      },
      { type: "section", text: { type: "plain_text", text, emoji: false } },
      {
        type: "section",
        text: {
          type: "plain_text",
          text: "Auto mode's reason: Names a person's salary",
          emoji: false,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "plain_text",
            text: "If allowed, the agent may run the same call once more in this turn",
            emoji: false,
          },
        ],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "permission.allow",
            text: { type: "plain_text", text: "Allow", emoji: false },
            value: VALUE,
            style: "primary",
          },
          {
            type: "button",
            action_id: "permission.deny",
            text: { type: "plain_text", text: "Deny", emoji: false },
            value: VALUE,
            style: "danger",
          },
        ],
      },
      {
        type: "context",
        block_id: "prompt.meta",
        elements: [
          {
            type: "mrkdwn",
            text: `Expires at <!date^1793664000^{date_short_pretty} {time}|2026-11-03T00:00:00Z> if no one answers · <${WEB}|Open on the web>`,
          },
        ],
      },
    ]);
  });

  test("carries a long text whole, in pieces cut at line ends, up to its limit", () => {
    expect(THREAD_POST_CARD_TEXT_MAX).toBe(12_000);
    const line = `${"x".repeat(99)}\n`;
    const text = line.repeat(120).slice(0, -1);
    expect(text).toHaveLength(11_999);
    const { shown, actions } = cardOf(asked({ text }));
    const pieces = shown.slice(1, -1);
    expect(pieces.length).toBe(4);
    expect(pieces.join("\n")).toBe(text);
    expect(actions).toEqual(["permission.allow", "permission.deny"]);
    // A text with no line end to cut at is cut where a piece is full.
    const solid = "y".repeat(12_000);
    const whole = cardOf(asked({ text: solid }));
    expect(whole.shown.slice(1, -1).join("")).toBe(solid);
    expect(whole.actions).toEqual(["permission.allow", "permission.deny"]);
  });

  test("a text past what the card carries gets no button: it is answered on the web, where all of it is shown", () => {
    const { blocks, shown, actions } = cardOf(
      asked({ text: "y".repeat(12_001) }),
    );
    expect(actions).toEqual(["prompt.open_web"]);
    expect(shown).toEqual([
      "Text to post to the thread",
      "This text is too long, or cannot be shown here as it is, to answer in Slack. Read the whole text on the web and answer there",
      "Auto mode's reason: Names a person's salary",
    ]);
    expect(JSON.stringify(blocks)).not.toContain("yyyy");
    expect(
      blocks.find((block) => block.type === "actions")?.elements?.[0]?.url,
    ).toBe(WEB);
  });

  test("with no safe link to the web, such a card has no button at all", () => {
    const { actions } = cardOf(asked({ text: "y".repeat(12_001) }), {
      ...options,
      linkUrl: "javascript:alert(1)",
    });
    expect(actions).toEqual([]);
  });

  test("a text the guard would change is not shown as something else under [Allow]", () => {
    const { guard } = slackOutboxGuard({
      kind: "notice",
      channelId: "C0ROOM",
      conversationScope: null,
    });
    const text = "Heads up <!channel>: the numbers are in";
    expect(guard(text)).not.toBe(text);
    const { actions, blocks } = cardOf(asked({ text }), { ...options, guard });
    expect(actions).toEqual(["prompt.open_web"]);
    expect(JSON.stringify(blocks)).not.toContain("the numbers are in");
    // The same guard leaves a plain text alone, and its card has the buttons.
    expect(
      cardOf(asked({ text: "The numbers are in" }), { ...options, guard })
        .actions,
    ).toEqual(["permission.allow", "permission.deny"]);
  });

  test("a text the guard changes only as a whole, or only once it is cut into pieces, gets no button either", () => {
    const { guard } = slackOutboxGuard({
      kind: "notice",
      channelId: "C0ROOM",
      conversationScope: null,
    });
    // A mention the cut between two pieces runs through: each piece reads
    // as written, and the post, which goes whole, would lose the mention.
    const across = `${"y".repeat(2995)}<!channel> tail`;
    expect(guard(across)).not.toBe(across);
    expect(guard(across.slice(0, 3000))).toBe(across.slice(0, 3000));
    expect(guard(across.slice(3000))).toBe(across.slice(3000));
    expect(
      cardOf(asked({ text: across }), { ...options, guard }).actions,
    ).toEqual(["prompt.open_web"]);
    // Words that are a mention only at the head of a piece: the post keeps
    // them, and the card would show the piece without them.
    const cut = `${"y".repeat(3000)}@here now`;
    expect(guard(cut)).toBe(cut);
    expect(guard(cut.slice(3000))).not.toBe(cut.slice(3000));
    expect(cardOf(asked({ text: cut }), { ...options, guard }).actions).toEqual(
      ["prompt.open_web"],
    );
  });

  test("an input that is not one text gets no button", () => {
    for (const input of [
      {},
      { text: 7 },
      { text: "hello", thread_ts: "1.0" },
      "hello",
      null,
      { text: "  \n " },
    ]) {
      expect(cardOf(asked(input)).actions).toEqual(["prompt.open_web"]);
    }
  });

  test("is never allowed for the session, whatever the run offers to keep", () => {
    const { actions, blocks } = cardOf(
      asked(
        { text: "The summary." },
        { rememberOffer: [{ toolName: "mcp__werft__post_to_thread" }] },
        false,
      ),
    );
    expect(actions).toEqual(["permission.allow", "permission.deny"]);
    expect(blocks[0]?.text?.text).toBe(
      "<@U0OWNER> *A tool needs your permission*",
    );
    // Nor the line that says what an allow for the session would keep.
    expect(blocks.map((block) => block.type)).toEqual([
      "section",
      "section",
      "section",
      "actions",
      "context",
    ]);
  });

  test("is the post tool's alone: any other request keeps its own card", () => {
    expect(
      slackThreadPostCard(asked({ text: "x" }, { tool: "Bash" }), options),
    ).toBeNull();
    expect(
      slackThreadPostCard(
        asked({ text: "x" }, { tool: "mcp__docs__post_to_thread" }),
        options,
      ),
    ).toBeNull();
    expect(
      slackThreadPostCard(
        {
          kind: "question",
          sessionId: SESSION,
          requestId: "q_1",
          questions: [],
          expiresAt: "2026-11-03T00:00:00Z",
        },
        options,
      ),
    ).toBeNull();
  });
});

describe("an attached session's card for the post tool, as it is enqueued", () => {
  const owned = (tool: string, input: unknown): SurfaceOwnerPrompt => ({
    sessionId: SESSION,
    workspaceId: "workspace-1",
    agentId: "agent-1",
    slackAppId: "app-1",
    installationId: "installation-1",
    channelId: "C0ROOM",
    threadTs: "100.000100",
    locale: "en",
    sources: null,
    sourcesTurn: null,
    requesterSlackUserId: "U0OWNER",
    prompt: {
      kind: "permission",
      requestId: "toolu_1",
      tool,
      input,
      context: {},
      classifier: { verdict: "blocked", reason: "Names a person's salary" },
      expiresAt: "2026-11-03T00:00:00Z",
    },
  });
  async function rowOf(prompt: SurfaceOwnerPrompt) {
    const rows: SurfaceOutboxEntry[] = [];
    await enqueueSlackOwnerPrompts({
      outbox: {
        unpromptedOwnerRequests: async () => [prompt],
        enqueue: async (entry) => {
          rows.push(entry);
          return "enqueued";
        },
      },
      consoleOrigin: "https://console.example",
      limit: 10,
    });
    const [row] = rows;
    if (row === undefined) throw new Error("no row");
    return {
      row,
      actions: (row.body.blocks as Block[])
        .filter((block) => block.type === "actions")
        .flatMap((block) => block.elements ?? [])
        .map((element) => element.action_id),
    };
  }

  test("goes to its requester alone with the whole text, and with no button when the text is too long", async () => {
    const short = await rowOf(
      owned("mcp__werft__post_to_thread", { text: "The summary." }),
    );
    expect([short.row.kind, short.row.surfaceUserId]).toEqual([
      "notice",
      "U0OWNER",
    ]);
    expect(short.row.body).not.toHaveProperty("thread_if_refused");
    expect(short.actions).toEqual(["permission.allow", "permission.deny"]);
    expect(JSON.stringify(short.row.body.blocks)).toContain(
      "Text to post to the thread",
    );
    const long = await rowOf(
      owned("mcp__werft__post_to_thread", { text: "y".repeat(12_001) }),
    );
    expect(long.actions).toEqual(["prompt.open_web"]);
    expect(long.row.surfaceUserId).toBe("U0OWNER");
  });

  test("any other tool's card is the one it was", async () => {
    const other = await rowOf(owned("Bash", { command: "ls" }));
    expect(other.actions).toEqual(["permission.allow", "permission.deny"]);
    expect(JSON.stringify(other.row.body.blocks)).not.toContain(
      "Text to post to the thread",
    );
  });
});
