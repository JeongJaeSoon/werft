import { describe, expect, test } from "bun:test";
import {
  finalReplyText,
  SLACK_NOTICE_MESSAGES,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
  SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import { slackCutLine } from "./slack-cut-line.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import {
  createOutboxSlackNoticeSink,
  slackPromptDedupeKey,
  slackTurnDedupeKey,
} from "./slack-outbox-enqueue.ts";
import {
  SLACK_OUTBOX_MESSAGES,
  SLACK_TEXT_MAX,
  slackOutboxText,
} from "./slack-outbox-render.ts";

describe("settleSlackCards", () => {
  test("a claim reached after the deadline goes back unsent, keeping its error", async () => {
    const claim = (id: string) =>
      ({
        id,
        claimToken: `token-${id}`,
        workspaceId: "w",
        appId: "A",
        sessionId: "s",
        channelId: "C",
        messageTs: `1.${id}`,
        dedupeKey: `prompt:s:${id}`,
        body: { text: "card" },
        rendered: "open",
        uncertainRev: 0,
        uncertain: false,
        inherited: false,
        attempts: 0,
      }) as SurfaceCardClaim;
    const deferred: unknown[] = [];
    let claims = 0;
    const store = {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => (claims++ === 0 ? [claim("1"), claim("2")] : []),
      defer: async (fence, input) => {
        deferred.push([fence.id, input]);
        return true;
      },
    } as Partial<SurfaceCardSettleStore> as SurfaceCardSettleStore;
    let clock = 0;
    const sent: unknown[] = [];
    const pass = await settleSlackCards({
      store,
      slack: { updateMessage: async (_token, input) => void sent.push(input) },
      botToken: async () => "xoxb-test",
      logger: { info: () => {}, warn: () => {}, error: () => {} } as never,
      batchSize: 20,
      deadline: 1000,
      // The loop's own check passes; the clock then runs out mid-batch.
      now: () => (clock++ === 0 ? 0 : 1000),
    });
    expect(sent).toEqual([]);
    expect(deferred).toEqual([
      ["1", { retryInMs: 0, failed: false, error: null }],
      ["2", { retryInMs: 0, failed: false, error: null }],
    ]);
    expect(pass).toMatchObject({ claimed: 2, deferred: 2, sent: 0 });
  });
});

describe("createOutboxSlackNoticeSink", () => {
  const record = async (locale: UserLocale | null) => {
    const enqueued: SurfaceOutboxEntry[] = [];
    const asked: unknown[] = [];
    const sink = createOutboxSlackNoticeSink({
      async enqueue(entry) {
        enqueued.push(entry);
        return "enqueued";
      },
      async readerLocale(reader) {
        asked.push(reader);
        return locale;
      },
    });
    await sink.record({
      workspaceId: "ws-1",
      agentId: "agent-1",
      installationId: "installation-1",
      slackAppId: "slack-app-1",
      teamId: "T0ACME",
      channelId: "C0OPS",
      threadTs: "100.000100",
      slackUserId: "U0A",
      reason: "unlinked",
      notice: { message: "connect", link_url: "https://console.example/l" },
      onceKey: "installation-1:C0OPS:100.000100:U0A",
    });
    expect(asked).toEqual([
      {
        workspaceId: "ws-1",
        teamId: "T0ACME",
        surfaceUserId: "U0A",
        agentId: "agent-1",
      },
    ]);
    return enqueued[0]?.body;
  };

  test("writes the notice in the reader's language, English without one", async () => {
    expect(await record("en")).toEqual({
      tells: "connect",
      text: SLACK_NOTICE_MESSAGES.en.connect,
      locale: "en",
      under_stop: "goes",
      link_url: "https://console.example/l",
    });
    expect(await record("ja")).toMatchObject({
      text: SLACK_NOTICE_MESSAGES.ja.connect,
      locale: "ja",
    });
    expect(await record(null)).toMatchObject({
      text: SLACK_NOTICE_MESSAGES.en.connect,
      locale: "en",
    });
  });

  test("a thread line fills in its count, and the count goes nowhere else", async () => {
    const enqueued: SurfaceOutboxEntry[] = [];
    const sink = createOutboxSlackNoticeSink({
      async enqueue(entry) {
        enqueued.push(entry);
        return "enqueued";
      },
      readerLocale: async () => null,
    });
    await sink.recordInThread({
      workspaceId: "ws-1",
      agentId: "agent-1",
      installationId: "installation-1",
      slackAppId: "slack-app-1",
      teamId: "T0ACME",
      channelId: "C0OPS",
      threadTs: "100.000100",
      sessionId: "session-1",
      sessionLinkId: "link-1",
      notice: { message: "sessionStoppedQueued", count: 2 },
      onceKey: "T0ACME:C0OPS:100.000100:stop:100.000300",
    });
    expect(enqueued[0]?.body).toEqual({
      tells: "sessionStoppedQueued",
      text: SLACK_NOTICE_MESSAGES.en.sessionStoppedQueued.replace(
        "{count}",
        "2",
      ),
      locale: "en",
      under_stop: "goes",
    });
  });

  const stopLine = async (
    locale: UserLocale | null,
    message: "sessionStopped" | "taskStoppedBeforeStart",
    readerSlackUserId?: string,
  ) => {
    const enqueued: SurfaceOutboxEntry[] = [];
    const asked: unknown[] = [];
    const sink = createOutboxSlackNoticeSink({
      async enqueue(entry) {
        enqueued.push(entry);
        return "enqueued";
      },
      async readerLocale(reader) {
        asked.push(reader);
        return locale;
      },
    });
    await sink.recordInThread({
      workspaceId: "ws-1",
      agentId: "agent-1",
      installationId: "installation-1",
      slackAppId: "slack-app-1",
      teamId: "T0ACME",
      channelId: "C0OPS",
      threadTs: "100.000100",
      sessionId: "session-1",
      sessionLinkId: "link-1",
      notice: { message },
      onceKey: "installation-1:C0OPS:100.000100:stop:100.000300",
      ...(readerSlackUserId === undefined ? {} : { readerSlackUserId }),
    });
    return { row: enqueued[0], asked };
  };

  test.each(["ko", "ja", "en"] as const)(
    "a stop's lines are in the %s of the person who stopped, posted as a thread notice",
    async (locale) => {
      for (const message of [
        "sessionStopped",
        "taskStoppedBeforeStart",
      ] as const) {
        const { row, asked } = await stopLine(locale, message, "U0A");
        expect(asked).toEqual([
          {
            workspaceId: "ws-1",
            teamId: "T0ACME",
            surfaceUserId: "U0A",
            agentId: "agent-1",
          },
        ]);
        expect(row).toMatchObject({
          kind: "failure_notice",
          surfaceUserId: null,
          body: { text: SLACK_NOTICE_MESSAGES[locale][message], locale },
        });
      }
    },
  );

  test("a thread line with no reader, or one no user is linked to, is in English", async () => {
    const unnamed = await stopLine("ja", "sessionStopped");
    expect(unnamed.asked).toEqual([]);
    expect(unnamed.row?.body).toMatchObject({ locale: "en" });
    const unlinked = await stopLine(null, "taskStoppedBeforeStart", "U0A");
    expect(unlinked.row?.body).toEqual({
      tells: "taskStoppedBeforeStart",
      text: SLACK_NOTICE_MESSAGES.en.taskStoppedBeforeStart,
      locale: "en",
      under_stop: "goes",
    });
  });
});

// One event per block, as the runtime's codec gives them.
const said = (fields: Record<string, unknown>) => ({
  type: "assistant",
  payload: { type: "assistant", ...fields },
});
const text = (value: string) => said({ text: value });
const tool = said({
  tool_call: { id: "tu_1", name: "Read", input: {} },
});

describe("finalReplyText", () => {
  test("keeps what came after the last tool call, across events", () => {
    expect(
      finalReplyText([
        text("Looking."),
        tool,
        text("Found it."),
        said({ thinking: "hm" }),
        text("Here it is."),
        // The engine's own message is not read.
        said({ message: { content: [{ type: "text", text: "not shown" }] } }),
      ]),
    ).toBe("Found it.\n\nHere it is.");
  });

  test("joins the parts of a long answer with nothing between, and keeps one whose start is gone", () => {
    const more = (value: string) => said({ text: value, continues: true });
    expect(
      finalReplyText([text("One."), text("Two, "), more("three"), more(".")]),
    ).toBe("One.\n\nTwo, three.");
    expect(finalReplyText([tool, more("the end.")])).toBe("the end.");
  });

  test("is empty when the turn ended on a tool call or said nothing", () => {
    expect(finalReplyText([text("Looking."), tool])).toBe("");
    expect(finalReplyText([{ payload: null }])).toBe("");
  });
});

describe("slackOutboxText", () => {
  const cut = `…\n\n${slackCutLine({})}`;
  const link = `\n\n<https://console.example/sessions/s1|${SLACK_OUTBOX_MESSAGES.en.link}>`;

  test("labels the link in the body's language, English without one", () => {
    const url = "https://console.example/sessions/s1";
    expect(slackOutboxText({ text: "Done", link_url: url })).toBe(
      `Done\n\n<${url}|Open on the web>`,
    );
    expect(slackOutboxText({ text: "Done", link_url: url, locale: "ko" })).toBe(
      `Done\n\n<${url}|웹에서 열기>`,
    );
    expect(slackOutboxText({ text: "完了", link_url: url, locale: "ja" })).toBe(
      `完了\n\n<${url}|Webで開く>`,
    );
  });

  test("every language has every word the outbox adds", () => {
    const keys = Object.keys(SLACK_OUTBOX_MESSAGES.ko).sort();
    for (const messages of Object.values(SLACK_OUTBOX_MESSAGES)) {
      expect(Object.keys(messages).sort()).toEqual(keys);
      for (const text of Object.values(messages)) {
        expect(text.trim()).not.toBe("");
      }
    }
  });

  test("escapes every control and appends the link unescaped", () => {
    expect(
      slackOutboxText({
        text: "<!channel> <@U1> <#C1> <!subteam^S1>",
        link_url: "https://console.example/sessions/s1",
      }),
    ).toBe(
      `&lt;!channel&gt; &lt;@U1&gt; &lt;#C1&gt; &lt;!subteam^S1&gt;${link}`,
    );
  });

  test("writes a masked link out so its label cannot hide the address", () => {
    expect(
      slackOutboxText({ text: "<https://evil.example/login|웹에서 승인>" }),
    ).toBe("웹에서 승인 (https://evil.example/login)");
  });

  test("writes Markdown as mrkdwn, still expanding links and escaping mentions", () => {
    expect(
      slackOutboxText({
        text: "- **브랜치:** `<@U2>`\n[웹에서 승인](https://evil.example/login) [<@U2>](https://a.test)",
      }),
    ).toBe(
      "• *브랜치:* `&lt;@U2&gt;`\n웹에서 승인 (https://evil.example/login) &lt;@U2&gt; (https://a.test)",
    );
  });

  test.each([
    [
      "<!date^1793600000^{date}^https://evil.example/login|웹에서 승인>",
      "&lt;!date^1793600000^{date}^https://evil.example/login|웹에서 승인&gt;",
    ],
    [
      "<!here> <!subteam^S1|@oncall>",
      "&lt;!here&gt; &lt;!subteam^S1|@oncall&gt;",
    ],
    ["<@U1> <#C1|general>", "&lt;@U1&gt; &lt;#C1|general&gt;"],
    [
      "<https://evil.example|웹에서 승인>",
      "웹에서 승인 (https://evil.example)",
    ],
    [
      "[웹에서 승인](https://evil.example)",
      "웹에서 승인 (https://evil.example)",
    ],
    [
      "<!date^1793600000^{date_short}|2026-11-02>",
      "<!date^1793600000^{date_short}|2026-11-02>",
    ],
    [
      "<!date^1793600000^{date}&#94;https://evil.example|x>",
      "<!date^1793600000^{date}&amp;#94;https://evil.example|x>",
    ],
  ])("a model's %s reaches Slack as %s", (text, posted) => {
    expect(slackOutboxText({ text })).toBe(posted);
  });

  test("lets through only the mentions the body names", () => {
    expect(
      slackOutboxText({
        text: "<@U1> <@U2> <!here>",
        mention_user_ids: ["U1"],
      }),
    ).toBe("<@U1> &lt;@U2&gt; &lt;!here&gt;");
  });

  test("drops a link Slack would read as more than a link", () => {
    expect(
      slackOutboxText({ text: "hi", link_url: "https://x.example/a|b>" }),
    ).toBe("hi");
    expect(slackOutboxText({ text: "hi", link_url: "" })).toBe("hi");
    expect(slackOutboxText({ text: "hi", link_url: "javascript:x" })).toBe(
      "hi",
    );
  });

  test("cuts to Slack's limit, never inside an escape or a surrogate pair", () => {
    // chat.postMessage truncates text past 40,000 characters.
    expect(SLACK_TEXT_MAX).toBe(40_000);
    const room = SLACK_TEXT_MAX - link.length - cut.length + 1;
    const url = "https://console.example/sessions/s1";
    const entity = slackOutboxText({
      text: `${"a".repeat(room - 3)}${"&".repeat(40)}`,
      link_url: url,
    });
    expect(entity.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    expect(entity).toEndWith(`aa${cut}${link}`);

    const emoji = slackOutboxText({
      text: `${"a".repeat(room - 2)}${"😀".repeat(60)}`,
      link_url: url,
    });
    expect(emoji.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    expect(emoji).toEndWith(`a${cut}${link}`);
    // Throws on a lone surrogate.
    expect(() => encodeURIComponent(emoji)).not.toThrow();

    // A body already past the limit leaves room for its link too.
    const over = slackOutboxText({
      text: "a".repeat(SLACK_TEXT_MAX + 10),
      link_url: url,
    });
    expect(over.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    expect(over).toEndWith(`a${cut}${link}`);
  });

  test.each([
    ["ko", "답이 길어 앞부분만 올렸습니다.", "웹에서 열기"],
    [
      "en",
      "The answer is long, so only its first part is posted here.",
      "Open on the web",
    ],
    ["ja", "回答が長いため、最初の部分だけを投稿しました。", "Webで開く"],
  ] as const)(
    "says in the reader's language (%s) that a long answer was cut, and links to all of it",
    (locale, words, open) => {
      const url = "https://console.example/sessions/s1";
      const post = (length: number) =>
        slackOutboxText({ text: "가".repeat(length), link_url: url, locale });
      expect(post(20_000)).toBe(`${"가".repeat(20_000)}\n\n<${url}|${open}>`);
      expect(post(60_000)).toEndWith(`가…\n\n${words}\n\n<${url}|${open}>`);
      expect(post(60_000).length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    },
  );

  test("one that leads on to its progress message links to the web only where it was cut", () => {
    const url = "https://console.example/sessions/s1";
    const post = (length: number) =>
      slackOutboxText({
        text: "a".repeat(length),
        link_url: url,
        link_when_cut: true,
      });
    expect(post(SLACK_TEXT_MAX)).toBe("a".repeat(SLACK_TEXT_MAX));
    expect(post(SLACK_TEXT_MAX + 1)).toEndWith(
      `${cut}\n\n<${url}|Open on the web>`,
    );
    expect(post(SLACK_TEXT_MAX + 1).length).toBe(SLACK_TEXT_MAX);
  });

  test.each([
    ["ko", "글이 길어 앞부분만 올렸습니다."],
    ["en", "The message is long, so only its first part is posted here."],
    ["ja", "文章が長いため、最初の部分だけを投稿しました。"],
  ] as const)(
    "calls what a person wrote on the web no answer (%s)",
    (locale, words) => {
      const post = slackOutboxText({
        text: "가".repeat(60_000),
        locale,
        sender: { username: "Ada (web)" },
      });
      expect(post).toEndWith(`가…\n\n${words}`);
    },
  );

  test("a cut that leaves a code fence open escapes what the fence held", () => {
    const post = slackOutboxText({
      text: `\`\`\`\n<!channel> <@U2> <@U1>\n${"a".repeat(SLACK_TEXT_MAX)}\n\`\`\``,
      mention_user_ids: ["U1"],
    });
    expect(post.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    expect(post).toStartWith("```\n&lt;!channel&gt; &lt;@U2&gt; &lt;@U1&gt;\n");
    expect(post).toEndWith(`a${cut}`);
    // A fence still closed after the cut shows its control as written.
    expect(
      slackOutboxText({ text: `\`<!here>\` ${"b".repeat(SLACK_TEXT_MAX)}` }),
    ).toStartWith("`&lt;!here&gt;` b");
  });

  test("leaves text that fits alone", () => {
    const fits = "b".repeat(SLACK_TEXT_MAX);
    expect(slackOutboxText({ text: fits })).toBe(fits);
  });
});

test("a drain of what is queued only sends it, after the closing of what may not go, and writes nothing else", async () => {
  const asked: string[] = [];
  const left = [
    { id: "1", kind: "conversation_reply", channelId: "C", body: {} },
  ];
  const answers: Record<string, () => unknown> = {
    expireSending: () => [],
    closeUnaddressed: () => [],
    claim: () => left.splice(0),
    settle: () => true,
  };
  const outbox = new Proxy(
    {},
    {
      // Told when looked up: the status step swallows what its store throws.
      get: (_, name: string) => {
        asked.push(name);
        return answers[name];
      },
    },
  );
  const drain = await drainSlackOutbox({
    outbox,
    slack: {},
    botToken: async () => null,
    delivery: { direct: async () => ({ kind: "sent", ref: "1.1" }) },
    sharingOf: async () => "internal",
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 1_000,
    deadline: Date.now() + 10_000,
    queuedOnly: true,
  } as never);
  expect(drain.sent).toBe(1);
  expect(asked).toEqual([
    "expireSending",
    "closeUnaddressed",
    "claim",
    "settle",
    "claim",
  ]);
});

test("one dedupe key per turn and kind", () => {
  expect(slackTurnDedupeKey("completed", "l1", 2)).toBe("reply:l1:2");
  expect(slackTurnDedupeKey("failed", "l1", 2)).toBe("failure:l1:2");
});

test("one dedupe key per request and thread, the request id last and whole", () => {
  expect(slackPromptDedupeKey("l1", "r:1")).toBe("prompt:l1:r:1");
  expect(slackPromptDedupeKey("l1", "r2")).toBe("prompt:l1:r2");
});
