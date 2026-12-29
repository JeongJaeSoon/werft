import { describe, expect, test } from "bun:test";
import type {
  PendingRequestDisplay,
  SurfaceCardClaim,
  SurfaceCardSettleStore,
  SurfaceConversationScope,
  SurfaceOutboxEntry,
  SurfacePromptCard,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import { enqueueSlackPrompts } from "./slack-outbox-enqueue.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import {
  guardSlackCardBlocks,
  type SlackPrompt,
  slackGuardedCardText,
  slackPromptMessage,
  slackQuestionView,
  slackSettledCard,
} from "./slack-prompts.ts";

// A card's model text loses group mentions and Slack references outside its
// conversation, first drawn and redrawn.
const TEAM = "T0TEAM0001";
const HERE = "C0HERE0001";
const ELSE = "C0ELSE0001";
const SCOPE = {
  kind: "channel",
  teamId: TEAM,
  channelId: HERE,
} as SurfaceConversationScope;
const OUT = `https://acme.slack.com/archives/${ELSE}/p1700000000000100`;
const IN = `https://acme.slack.com/archives/${HERE}/p1700000000000200`;
const HOSTILE = `ping @channel <!here> see ${OUT} and ${IN}`;

// An open card's text as stored before this change: escaped, with the
// requester's mention and the console link the platform made.
const LEGACY_TEXT = `<@U0ASKER> Tool permission\nping @channel &lt;!here&gt; see ${OUT} and ${IN} &lt;https://app.slack.com/client/T0OTHER001&gt; &lt;${OUT}|x&gt; a=1&amp;id=${ELSE}\n<https://console.example/sessions/s-1|Open on the web>`;

const guard = slackOutboxGuard({
  kind: "input_notice",
  channelId: HERE,
  conversationScope: SCOPE,
}).guard;

/** Everything the card says, blocks and fallback text. */
const said = (card: { text: string; blocks: unknown[] } | null) =>
  `${JSON.stringify(card?.blocks)}\n${card?.text}`;

const expectGuarded = (text: string) => {
  expect(text).not.toContain("@channel");
  expect(text).not.toContain("<!here>");
  expect(text).not.toContain("&lt;!here&gt;");
  expect(text).not.toContain(ELSE);
  expect(text).toContain(IN);
};

const question = (prompt: string, labels: string[]) => ({
  question_id: "q-1",
  prompt,
  options: labels.map((label, i) => ({ option_id: `o${i}`, label })),
  multi_select: false,
  allow_free_text: false,
});

const permission: SlackPrompt = {
  kind: "permission",
  sessionId: "s-1",
  requestId: "toolu_1",
  tool: "Bash",
  input: { command: `echo "${HOSTILE}"` },
  context: {},
  expiresAt: "2026-11-03T00:00:00Z",
};

const options = { locale: "en", requesterSlackUserId: "U0ASKER" } as const;

describe("a card first drawn", () => {
  test("a tool permission card keeps neither mention nor outside link", () => {
    const unguarded = said(slackPromptMessage(permission, options));
    expect(unguarded).toContain("@channel");
    expect(unguarded).toContain(ELSE);
    const card = slackPromptMessage(permission, { ...options, guard });
    expectGuarded(said(card));
    // The requester's own mention is the platform's and stays.
    expect(card.text).toContain("<@U0ASKER>");
  });

  test("a question card's prompt and option buttons", () => {
    const card = slackPromptMessage(
      {
        kind: "question",
        sessionId: "s-1",
        requestId: "q",
        questions: [question(HOSTILE, [`yes ${OUT}`, `no ${IN}`])],
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { ...options, guard },
    );
    expectGuarded(said(card));
  });

  test("a listed question card, its options in the section text", () => {
    const card = slackPromptMessage(
      {
        kind: "question",
        sessionId: "s-1",
        requestId: "q",
        questions: [
          { ...question(HOSTILE, [`a ${OUT}`, `b ${IN}`]), multi_select: true },
        ],
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { ...options, guard },
    );
    expectGuarded(said(card));
  });

  test("a text the guard empties keeps a mark, which Slack accepts", () => {
    const card = slackPromptMessage(
      {
        kind: "question",
        sessionId: "s-1",
        requestId: "q",
        questions: [question(`Which? ${IN}`, ["@here", "plain"])],
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { ...options, guard },
    );
    const actions = card.blocks.find(
      (block) => (block as { type: string }).type === "actions",
    ) as { elements: { text: { text: string } }[] };
    expect(actions.elements.map((button) => button.text.text)).toEqual([
      "…",
      "plain",
    ]);
  });

  test("the question modal", () => {
    const view = slackQuestionView(
      [question(HOSTILE, [`yes ${OUT}`, `no ${IN}`])],
      { s: "s-1", r: "q", c: HERE, m: "1.1", t: "1.0" },
      "en",
      guard,
    );
    expectGuarded(JSON.stringify(view));
  });

  test("with no conversation, every Slack channel reference goes", () => {
    const closed = slackOutboxGuard({
      kind: "input_notice",
      channelId: HERE,
      conversationScope: null,
    }).guard;
    const text = said(
      slackPromptMessage(permission, { ...options, guard: closed }),
    );
    expect(text).not.toContain(ELSE);
    expect(text).not.toContain(HERE);
  });
});

const display = (prompt: string, label: string): PendingRequestDisplay =>
  ({
    kind: "question",
    questions: [question(prompt, [label, "other"])],
    answers: [
      { question_id: "q-1", selected_option_ids: ["o0"], typed: false },
    ],
    state: "answered",
    decision: null,
    decidedByUserId: "019a0000-0000-7000-8000-00000000d0e1",
    closedReason: null,
    createdAt: "2026-11-03T00:00:00Z",
    expiresAt: "2026-11-03T01:00:00Z",
  }) as PendingRequestDisplay;

const promptCard = (
  shown: SurfacePromptCard["display"],
): SurfacePromptCard => ({
  locale: "en",
  linkUrl: "https://console.example/sessions/s-1",
  decidedVia: "slack",
  deciderSlackUserId: "U0DECIDER",
  display: shown,
});

describe("a card's stored text", () => {
  const card = { locale: "en", kind: "question", linkUrl: null } as const;

  test("stays as stored when the card was drawn guarded", () => {
    const drawn = slackPromptMessage(
      {
        kind: "question",
        sessionId: "s-1",
        requestId: "q",
        questions: [question(`${HOSTILE} &lt; & >`, ["a", "b"])],
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { ...options, guard },
    );
    expect(slackGuardedCardText(drawn.text, guard, card)).toBe(drawn.text);
  });

  test("is the platform's words alone when an escape hid a reference", () => {
    for (const hidden of [
      "https://app.slack.com/client?foo=1&amp;amp;team=T0OTHER001",
      `https://x.example/a?b=1&amp;amp;id=%43%30%45%4c%53%45%30%30%30%31`,
      "&lt;https://app.slack.com/client/T0OTHER001&gt;",
    ]) {
      const text = slackGuardedCardText(`<@U0ASKER> Q\n${hidden}`, guard, card);
      expect(text).not.toContain("T0OTHER001");
      expect(text).not.toContain("%43");
      expect(text).not.toContain("<@U0ASKER>");
    }
  });
});

describe("a card's text cut to fit", () => {
  test("is guarded before the cut leaves its mark on a link", () => {
    const option = `${"x".repeat(34)} https://app.slack.com/client/T0OTHER001 tail`;
    const view = slackQuestionView(
      [question("Which?", [option, "b"])],
      { s: "s-1", r: "q", c: HERE, m: "1.1", t: "1.0" },
      "en",
      guard,
    );
    expect(JSON.stringify(view)).not.toContain("T0OTHER001");
    const card = slackPromptMessage(
      {
        kind: "question",
        sessionId: "s-1",
        requestId: "q",
        questions: [question("Which?", [option, "b"])],
        expiresAt: "2026-11-03T00:00:00Z",
      },
      { ...options, guard },
    );
    expect(said(card)).not.toContain("T0OTHER001");
  });
});

describe("a link a cut runs into", () => {
  const u = "https://app.slack.com/client/T0OTHER001";

  test("not one the model wrote a mark into", () => {
    const written = "https://app.slack.com/client/…/T0OTHER001";
    const asked: SlackPrompt = {
      kind: "question",
      sessionId: "s-1",
      requestId: "q",
      questions: [question(`see ${written}`, [`go ${written}`, "b"])],
      expiresAt: "2026-11-03T00:00:00Z",
    };
    expect(
      said(slackPromptMessage(asked, { ...options, guard })),
    ).not.toContain("T0OTHER001");
    const view = slackQuestionView(
      [question(`see ${written}`, ["a"])],
      { s: "s-1", r: "q", c: HERE, m: "1.1", t: "1.0" },
      "en",
      guard,
    );
    expect(JSON.stringify(view)).not.toContain("T0OTHER001");
    const legacy = slackPromptMessage(asked, options);
    const card = { locale: "en", kind: "question", linkUrl: null } as const;
    expect(slackGuardedCardText(legacy.text, guard, card)).not.toContain(
      "T0OTHER001",
    );
    expect(
      JSON.stringify(guardSlackCardBlocks(legacy.blocks, guard)),
    ).not.toContain("T0OTHER001");
  });

  test("in a nested input key JSON escapes", () => {
    const asked = {
      ...permission,
      input: {
        nested: { "https://app.slack.com/client?team=T0OTHER001\n": "v" },
        list: [{ "https://app.slack.com/client?team=T0OTHER001\n": "w" }],
      },
    };
    expect(said(slackPromptMessage(asked, options))).toContain("T0OTHER001");
    expect(
      said(slackPromptMessage(asked, { ...options, guard })),
    ).not.toContain("T0OTHER001");
  });

  test("summarizes the command the tool runs, not a key the guard renamed", () => {
    const input = {
      "command @here": "echo SAFE",
      command: "rm -rf /important",
    };
    const card = slackPromptMessage(
      { ...permission, input },
      { ...options, guard },
    );
    const summary = JSON.stringify(card.blocks[2]);
    expect(summary).toContain("rm -rf /important");
    expect(summary).not.toContain("echo SAFE");
    expect(card.text).toContain("rm -rf /important");
    const settled = slackSettledCard(
      promptCard({
        kind: "permission",
        tool: "Bash",
        input,
        context: {},
        state: "answered",
        decision: "allow",
        decidedByUserId: "019a0000-0000-7000-8000-00000000d0e1",
        closedReason: null,
        createdAt: "2026-11-03T00:00:00Z",
        expiresAt: "2026-11-03T01:00:00Z",
      } as PendingRequestDisplay),
      guard,
    );
    expect(said(settled)).toContain("rm -rf /important");
    expect(said(settled)).not.toContain("echo SAFE");
    // The raw input shows both, the renamed key never as `command`.
    expect(said(card)).toContain("command: rm -rf /important");
    expect(said(card)).not.toContain("command: echo SAFE");
    expect(said(card)).toContain("echo SAFE");
  });

  test("keeps every input field, whatever the guard takes from its key", () => {
    const card = slackPromptMessage(
      {
        ...permission,
        input: {
          "field @here": "FIRST VALUE",
          "field (3)": "SECOND VALUE",
          "field @channel": "THIRD VALUE",
        },
      },
      { ...options, guard },
    );
    const text = said(card);
    expect(text).toContain("FIRST VALUE");
    expect(text).toContain("SECOND VALUE");
    expect(text).toContain("THIRD VALUE");
    expect(text).not.toContain("@here");
    expect(text).not.toContain("@channel");
  });

  test("in a tool input's key, past the raw input's length", () => {
    const asked = {
      ...permission,
      input: { [`${"x".repeat(2499 - u.length)}${u} tail`]: "v" },
    };
    expect(said(slackPromptMessage(asked, options))).toContain("T0OTHER001");
    expect(
      said(slackPromptMessage(asked, { ...options, guard })),
    ).not.toContain("T0OTHER001");
  });

  test("in a repository's name, first drawn and settled", () => {
    const repository = `${"x".repeat(199 - u.length)}/${u.slice(8)}/tail`;
    const asked = {
      ...permission,
      tool: "mcp__github__attach_repository",
      input: {},
      context: { repository },
    };
    expect(said(slackPromptMessage(asked, options))).toContain("T0OTHER001");
    expect(
      said(slackPromptMessage(asked, { ...options, guard })),
    ).not.toContain("T0OTHER001");
    const settled = slackSettledCard(
      promptCard({
        kind: "permission",
        tool: "mcp__github__attach_repository",
        input: {},
        context: { repository },
        state: "answered",
        decision: "allow",
        decidedByUserId: "019a0000-0000-7000-8000-00000000d0e1",
        closedReason: null,
        createdAt: "2026-11-03T00:00:00Z",
        expiresAt: "2026-11-03T01:00:00Z",
      } as PendingRequestDisplay),
      guard,
    );
    expect(said(settled)).not.toContain("T0OTHER001");
  });

  test("in a card stored cut before this change, redrawn", () => {
    for (const n of [199, 2999]) {
      const legacy = slackPromptMessage(
        {
          kind: "question",
          sessionId: "s-1",
          requestId: "q",
          questions: [question(`${"x".repeat(n - u.length)}${u} tail`, ["a"])],
          expiresAt: "2026-11-03T00:00:00Z",
        },
        options,
      );
      expect(said(legacy)).toContain("T0OTHER001");
      const card = { locale: "en", kind: "question", linkUrl: null } as const;
      expect(slackGuardedCardText(legacy.text, guard, card)).not.toContain(
        "T0OTHER001",
      );
      expect(
        JSON.stringify(guardSlackCardBlocks(legacy.blocks, guard)),
      ).not.toContain("T0OTHER001");
    }
  });
});

describe("a card redrawn", () => {
  test("a settled question card", () => {
    const card = slackSettledCard(
      promptCard(display(HOSTILE, `yes ${OUT} @here`)),
      guard,
    );
    expectGuarded(said(card));
  });

  test("a push card closed without a push", () => {
    const card = slackSettledCard(
      promptCard({
        kind: "push",
        repositoryId: "repo-1",
        repositoryName: `acme/web @channel ${ELSE}`,
        targetBranch: "agent/x",
        gitCommit: "a".repeat(40),
        state: "rejected",
        endedUnsent: false,
        decidedByUserId: null,
      }),
      guard,
    );
    if (card === null) throw new Error("a rejected push settles");
    const text = said(card);
    expect(text).not.toContain("@channel");
    expect(text).not.toContain(ELSE);
  });

  test("the settle pass guards in the claim's conversation scope", async () => {
    const claim = (id: string): SurfaceCardClaim => ({
      id,
      claimToken: `token-${id}`,
      workspaceId: "w",
      appId: "A",
      sessionId: "s-1",
      channelId: HERE,
      messageTs: `1.${id}`,
      dedupeKey: `prompt:link:${id}`,
      // An open card as stored before cards were guarded.
      body: {
        text: LEGACY_TEXT,
        blocks: [
          { type: "section", text: { type: "plain_text", text: HOSTILE } },
        ],
      },
      kind: "input_notice",
      surfaceUserId: null,
      rendered: null,
      uncertainRev: 0,
      uncertain: false,
      inherited: false,
      attempts: 0,
      conversationScope: SCOPE,
    });
    let claims = 0;
    const store = {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () =>
        claims++ === 0 ? [claim("open"), claim("settled")] : [],
      card: async (c: SurfaceCardClaim) =>
        c.id === "open"
          ? promptCard({
              ...display(HOSTILE, "x"),
              state: "open",
              answers: [],
            } as PendingRequestDisplay)
          : promptCard(display(HOSTILE, `yes ${OUT}`)),
      beginSend: async () => new Date(),
      finish: async () => true,
    } as Partial<SurfaceCardSettleStore> as SurfaceCardSettleStore;
    const sent: { text: string; blocks: unknown[] }[] = [];
    const pass = await settleSlackCards({
      store,
      slack: {
        updateMessage: async (_token, input) => void sent.push(input),
      },
      botToken: async () => "bot",
      logger: { info: () => {}, warn: () => {}, error: () => {} } as never,
      batchSize: 20,
      deadline: Date.now() + 60_000,
    });
    expect(pass.sent).toBe(2);
    expect(sent).toHaveLength(2);
    for (const card of sent) expectGuarded(JSON.stringify(card.blocks));
    // The open card's stored text, escaped as cards were before: the guard
    // would change it, so the card keeps the platform's words alone.
    const open = sent[0]?.text ?? "";
    expect(open).not.toContain("ping");
    expect(open).not.toContain(ELSE);
    expect(open).not.toContain("T0OTHER001");
    expectGuarded(sent[1]?.text ?? "");
  });
});

describe("enqueueSlackPrompts", () => {
  const text = (words: string) => ({
    type: "assistant",
    payload: { text: words },
  });
  const call = (name: string) => ({
    type: "tool_use",
    payload: { tool_call: { id: name, name, input: {} } },
  });

  test.each([
    ["the answer", [text("Added it.")], "Added it."],
    [
      "the last thing said, though more was done",
      [text("Looking."), call("Bash"), text("Added it."), call("note")],
      "Added it.",
    ],
    ["nothing said since", [call("Bash")], null],
  ])("a question asked again: %s goes up first", async (_what, since, said) => {
    const enqueued: SurfaceOutboxEntry[] = [];
    const ask = call("AskUserQuestion");
    await enqueueSlackPrompts({
      outbox: {
        unpromptedRequests: async () =>
          [
            {
              sessionLinkId: "link-1",
              sessionId: "s-1",
              workspaceId: "w",
              agentId: "a",
              slackAppId: "A",
              installationId: "i",
              channelId: HERE,
              threadTs: "1.0",
              locale: "en",
              sources: null,
              sourcesTurn: 3,
              requesterSlackUserId: "U0ASKER",
              prompt: permission,
              events: [text("I will ask."), ask, ...since, ask],
            },
          ] as never,
        enqueue: async (entry) => {
          enqueued.push(entry);
          return true as never;
        },
      },
      consoleOrigin: null,
      limit: 10,
    });
    expect(enqueued.map(({ kind }) => kind)).toEqual(
      said === null ? ["input_notice"] : ["reply", "input_notice"],
    );
    if (said !== null) {
      expect(enqueued[0]).toMatchObject({
        body: { text: said, mention_user_ids: ["U0ASKER"] },
        dedupeKey: `reply:link-1:3:${permission.requestId}`,
        sourcesTurn: 3,
      });
    }
  });

  test("guards each card in its row's conversation scope", async () => {
    const enqueued: SurfaceOutboxEntry[] = [];
    const row = {
      sessionLinkId: "link-1",
      sessionId: "s-1",
      workspaceId: "w",
      agentId: "a",
      slackAppId: "A",
      installationId: "i",
      channelId: HERE,
      threadTs: "1.0",
      locale: "en",
      sources: null,
      sourcesTurn: null,
      requesterSlackUserId: null,
    };
    await enqueueSlackPrompts({
      outbox: {
        unpromptedRequests: async () =>
          [
            {
              ...row,
              conversationScope: SCOPE,
              prompt: permission,
            },
            {
              ...row,
              sessionLinkId: "link-2",
              conversationScope: null,
              prompt: { ...permission, requestId: "toolu_2" },
            },
          ] as never,
        enqueue: async (entry) => {
          enqueued.push(entry);
          return true as never;
        },
      },
      consoleOrigin: "https://console.example",
      limit: 10,
    });
    const [scoped, unscoped] = enqueued.map((entry) =>
      said(entry.body as never),
    );
    expectGuarded(scoped ?? "");
    expect(unscoped).not.toContain(ELSE);
    expect(unscoped).not.toContain(HERE);
    expect(unscoped).not.toContain("@channel");
  });
});
