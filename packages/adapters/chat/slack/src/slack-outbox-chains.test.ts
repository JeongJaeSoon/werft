import { describe, expect, test } from "bun:test";
import type { SurfaceAiLabel, SurfaceOutboxClaim } from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createRowDelivery } from "./outbox-delivery.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import {
  closeSlackOutboxChains,
  dropOutOfScopeSlackRefs,
  slackGuardSource,
  slackOutboxGuard,
  stripSlackGroupMentions,
} from "./slack-outbox-render.ts";
import { mapCodeAndText } from "./slack-presentation.ts";

type GuardClaim = Pick<
  SurfaceOutboxClaim,
  "kind" | "channelId" | "conversationScope"
>;

const SCOPE = { teamId: "T08TEAM111", channelId: "C08HERE111" };
const IN_SCOPE = {
  kind: "reply",
  channelId: SCOPE.channelId,
  conversationScope: { kind: "channel", ...SCOPE },
} as GuardClaim;
const CLAIMS: GuardClaim[] = [
  IN_SCOPE,
  { kind: "reply", channelId: "C08HERE111", conversationScope: null },
  {
    kind: "instruction",
    channelId: SCOPE.channelId,
    conversationScope: { kind: "channel", ...SCOPE },
  } as GuardClaim,
];
const own = (claim: GuardClaim) =>
  claim.kind === "instruction" || claim.kind === "input_mirror";
const scopeOf = (claim: GuardClaim) =>
  claim.conversationScope == null ? null : SCOPE;

// One pass of the guard main ran, and main's guard: that pass again until
// the text stops changing.
const parentPass = (claim: GuardClaim, text: string) => {
  const stripped = stripSlackGroupMentions(text);
  return own(claim)
    ? stripped
    : dropOutOfScopeSlackRefs(stripped, scopeOf(claim)).text;
};
const parentGuard = (claim: GuardClaim, text: string) => {
  let current = text;
  for (;;) {
    const next = parentPass(claim, current);
    if (next === current) return current;
    current = next;
  }
};

const isSubsequence = (part: string, whole: string) => {
  let at = 0;
  for (const char of whole) if (part[at] === char) at += 1;
  return at === part.length;
};

// What Slack would draw as a group mention, outside code.
const RENDERED_MENTION =
  /<!(?:here|channel|everyone|subteam\^)|(?:^|[ \t\n])@(?:here|channel|everyone)(?![A-Za-z0-9])/i;
const rendersMention = (text: string) => {
  let found = false;
  mapCodeAndText(
    text,
    (part) => {
      if (RENDERED_MENTION.test(part)) found = true;
      return part;
    },
    (code) => code,
  );
  return found;
};

const piece = (...pieces: string[]) =>
  fc
    .array(fc.constantFrom(...pieces), { maxLength: 30 })
    .map((p) => p.join(""));

const groupText = piece(
  " ",
  "  ",
  "\t",
  "\n",
  "a",
  ".",
  "@",
  "`",
  "```",
  "<!here>",
  "<!channel|all>",
  "<!everyone>",
  "<!subteam^S0|team>",
  "@here",
  "@channel",
  "@everyone",
  "x@here",
  "<",
  ">",
  "!",
  "|",
);
const referenceText = piece(
  "[",
  "]",
  "(",
  ")",
  "](",
  "<",
  ">",
  "|",
  "#",
  " ",
  "\n",
  ".",
  "-",
  "_",
  ":",
  "/",
  "://",
  "a",
  "C",
  "1",
  "https",
  "slack.com/",
  ".slack.com/",
  "archives/",
  "C08AWAY222",
  "c08away222",
  "T08TEAM111",
  "C08HERE111",
  "<#C08AWAY222|x>",
  "<#C08HERE111>",
  "`",
);
// Mentions written one against the next, a pass taking out one at a time.
const runText = fc
  .tuple(
    fc.constantFrom(
      "@here",
      "@channel",
      "@EVERYONE",
      "<!here>",
      "<!channel|all>",
    ),
    fc.integer({ min: 1, max: 12 }),
    fc.constantFrom("", "a", "Hi ", " ", "\n", ". ", "x@"),
    fc.constantFrom("", "a", " done", " ", "\n", ".", "@"),
  )
  .map(
    ([mention, times, before, after]) => before + mention.repeat(times) + after,
  );
// One kind of chain inside itself: a removal inside makes the one around it.
const SAME_NESTS: [string, string, string][] = [
  ["<!he", "<!here>", "re>"],
  ["<!ch", "<!channel>", "annel>"],
  ["@he", "<!here>", "re"],
  ["<#C08AW", "<#C0999999999>", "AY222>"],
  ["C08AW", "<#C0999999999>", "AY222"],
];
const nestedText = fc
  .tuple(
    fc.constantFrom(...SAME_NESTS),
    fc.integer({ min: 1, max: 8 }),
    fc.constantFrom("", "a", "Hi ", " ", "\n", ". "),
    fc.constantFrom("", "a", " done", " ", "\n", "."),
  )
  .map(
    ([[open, core, close], depth, before, after]) =>
      before + open.repeat(depth) + core + close.repeat(depth) + after,
  );
// Chains of every kind inside each other, mentions and references in turn.
const WRAPS: [string, string][] = [
  ["<!he", "re>"],
  ["<#C08AW", "AY222>"],
  ["@he", "re"],
  ["<!ch", "annel>"],
  ["C08AW", "AY222"],
  ["<#C0999999999 ", ">"],
  ["[x](https://slack.com/archives/C08AW", "AY222)"],
  ["[a", "b](https://ok.example/x)"],
  ["https://slack.com/archives/C", "08AWAY222"],
  ["x ", " y"],
  ["@here", ""],
];
const alternatingText = fc
  .tuple(
    fc.array(fc.constantFrom(...WRAPS), { minLength: 1, maxLength: 6 }),
    fc.constantFrom("<!here>", "<#C0999999999>", "@here", "C0999999999"),
    groupText,
    referenceText,
  )
  .map(([wraps, core, before, after]) => {
    let text = core;
    for (const [open, close] of wraps) text = open + text + close;
    return before + text + after;
  });
// Words with mentions and references among them, as an answer has them.
const ordinaryText = fc
  .array(
    fc.constantFrom(
      "Deploy",
      "is done",
      "see",
      "@here",
      "<!channel>",
      "@channel,",
      "<#C08HERE111>",
      "<#C08AWAY222|elsewhere>",
      "https://acme.slack.com/archives/C08AWAY222",
      "https://acme.slack.com/archives/C08HERE111",
      "[the doc](https://example.com/a)",
      "C08AWAY222",
      "`@here`",
      "x@here.com",
    ),
    { maxLength: 20 },
  )
  .map((words) => words.join(" "));

const EVERY_TEXT = fc.oneof(
  groupText,
  referenceText,
  runText,
  nestedText,
  alternatingText,
  ordinaryText,
);
const claim = fc.constantFrom(...CLAIMS);

describe("closing the chains a guard pass leaves, in one read", () => {
  test("lets through no mention or reference main's guard took out", () => {
    assertProperty(
      fc.property(claim, EVERY_TEXT, (claim, text) => {
        const guarded = slackOutboxGuard(claim).guard(text);
        // Nothing left for main's guard to take out.
        expect(parentPass(claim, guarded)).toBe(guarded);
        // Nothing main's guard took out comes back.
        expect(isSubsequence(guarded, parentGuard(claim, text))).toBe(true);
        expect(rendersMention(guarded)).toBe(false);
      }),
      { runs: 3000 },
    );
  });

  test("the last pass finds nothing the closing read left", () => {
    assertProperty(
      fc.property(claim, EVERY_TEXT, (claim, text) => {
        const once = parentPass(claim, text);
        const closed = closeSlackOutboxChains(
          once,
          own(claim),
          scopeOf(claim),
          [],
        );
        expect(parentPass(claim, closed)).toBe(closed);
      }),
      { runs: 3000 },
    );
  });

  test("a text whose chains do not hang on the order of passes comes out as main's guard had it", () => {
    assertProperty(
      fc.property(
        claim,
        fc.oneof(groupText, referenceText, runText, nestedText, ordinaryText),
        (claim, text) => {
          expect(slackOutboxGuard(claim).guard(text)).toBe(
            parentGuard(claim, text),
          );
        },
      ),
      { runs: 3000 },
    );
  });

  test.each([
    // A reference taken out between passes leaves a letter before the second.
    ["a<#C08AWAY222>@here@here", "a@here"],
    ["a @here @here", "a "],
    ["a <!here> @here", "a"],
    ["@here@channel@everyone after", "after"],
    ["<!he<!he<!here>re>re> after", "after"],
    ["<#C08AW<#C08AW<#C0999999999>AY222>AY222> after", " after"],
    ["<!he<#C08AW<!here>AY222>re> after", "after"],
    ["see https://slack.com/archives/C<#C0999999999>08AWAY222 now", "see  now"],
  ])("%p is guarded to %p", (text, expected) => {
    expect(slackOutboxGuard(IN_SCOPE).guard(text)).toBe(expected);
  });

  test("a reference far into a long text is dropped", () => {
    const words = "word ".repeat(2_000);
    expect(slackOutboxGuard(IN_SCOPE).guard(`${words}<#C08AWAY222>`)).toBe(
      words,
    );
    expect(dropOutOfScopeSlackRefs(`${words}C08AWAY222`, SCOPE).text).toBe(
      words,
    );
    expect(
      dropOutOfScopeSlackRefs(
        `${words}https://acme.slack.com/archives/C08AWAY222`,
        SCOPE,
      ).text,
    ).toBe(words);
  });
});

const nest = (open: string, core: string, close: string, length: number) => {
  const depth = Math.floor(
    (length - core.length) / (open.length + close.length),
  );
  return open.repeat(depth) + core + close.repeat(depth);
};
const alternate = (length: number) => {
  let text = "<!here>";
  for (let layer = 0; text.length + 13 <= length; layer += 1) {
    text = layer % 2 === 0 ? `<#C08AW${text}AY222>` : `<!he${text}re>`;
  }
  return text;
};

// A model's answer can be built so each removal makes the next. The slack
// role's one event loop sends every row, so a guard that took a pass per
// link held back every Slack post meanwhile.
describe("a chain is guarded in time linear in its length", () => {
  const LIMIT_MS = 500;
  const chains: [string, string, string][] = [
    ["@here written 8000 times, 40k", "@here".repeat(8_000), ""],
    [
      "@channel and @everyone in turn, 40k",
      "@channel@everyone".repeat(2_352),
      "",
    ],
    [
      "group controls inside each other, 40k",
      nest("<!he", "<!here>", "re>", 40_000),
      "",
    ],
    [
      "channel links inside each other, 40k",
      nest("<#C08AW", "<#C0999999999>", "AY222>", 40_000),
      "",
    ],
    ["group controls and channel links in turn, 40k", alternate(40_000), ""],
    ["@here written 20000 times, 100k", "@here".repeat(20_000), ""],
    [
      "@here 8000 times in a URL, 40k",
      `http://x/${"@here".repeat(8_000)}`,
      "http://x/",
    ],
  ];
  for (const [name, text, expected] of chains) {
    test(name, () => {
      const { guard } = slackOutboxGuard(IN_SCOPE);
      const started = performance.now();
      expect(guard(text)).toBe(expected);
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    }, 120_000);
  }
});

const OK: SlackSendResponse = {
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "1700000000.000200" },
};

type Post = { text?: string; blocks?: { type: string }[] };

async function delivered(
  text: string,
  aiLabel?: SurfaceAiLabel,
): Promise<Post | undefined> {
  const sent: Post[] = [];
  const post = async (_token: string, input: object) => {
    sent.push(input as Post);
    return OK;
  };
  const delivery = createRowDelivery({
    slack: {
      postMessage: post as SlackBotSender["postMessage"],
      postEphemeral: post as SlackBotSender["postEphemeral"],
      userImage: async () => null,
    },
    botToken: async () => "bot",
    consoleOrigin: null,
  });
  const outcome = await delivery.direct({
    row: {
      id: "row-1",
      claimToken: "claim-1",
      attempts: 1,
      workspaceId: "ws-1",
      agentId: "agent-1",
      slackAppId: "slack-app-1",
      installationId: "installation-1",
      kind: "reply",
      channelId: "C0ROOM1",
      threadTs: "1700000000.000100",
      slackUserId: null,
      sessionId: "session-1",
      sessionLinkId: "link-1",
      body: { text, locale: "en" },
      dedupeKey: "reply:1",
    },
    attempts: 1,
    begin: async () => ({
      agentName: "Notes Agent",
      taskTitle: null,
      ...(aiLabel === undefined ? {} : { aiLabel }),
    }),
  });
  expect(outcome.kind).toBe("sent");
  return sent[0];
}

describe("the guard reads a row's text cut to 160,000 characters", () => {
  test("the cut is at 160,000 characters, never inside a surrogate pair", () => {
    expect(slackGuardSource("x".repeat(159_999))).toHaveLength(159_999);
    expect(slackGuardSource("x".repeat(160_000))).toHaveLength(160_000);
    expect(slackGuardSource("x".repeat(160_001))).toHaveLength(160_000);
    expect(slackGuardSource(`${"x".repeat(159_999)}🚀y`)).toBe(
      "x".repeat(159_999),
    );
  });

  // A post's text shows 40,000 characters and its blocks 150,000, so the
  // guard cutting at 160,000 sends the post the guard reading all did.
  test.each([
    // A group mention leaves one space between the words around it.
    ["a group control", " <!here> ", " ", 8],
    ["a group word", " @here ", " ", 8],
    // A reference leaves both.
    ["a channel link outside", " <#C08AWAY222> ", "  ", 7],
    [
      "a Markdown link outside",
      " [x](https://slack.com/archives/C08AWAY222) ",
      "  ",
      7,
    ],
  ] as const)(
    "%s across the text's end goes as before",
    async (_name, mention, gap, tail) => {
      const post = await delivered(
        "x".repeat(39_990) + mention + "y".repeat(130_000),
      );
      expect(post?.text).toBe(
        `${"x".repeat(39_990) + gap + "y".repeat(tail)}…`,
      );
    },
  );

  test.each([159_999, 160_000, 160_001])(
    "a text of %p characters goes as its first 40,000",
    async (length) => {
      const post = await delivered("x".repeat(length));
      expect(post?.text).toBe(`${"x".repeat(39_999)}…`);
    },
  );

  test("a mention the cut splits stays no mention", async () => {
    // "<!here>" stands on characters 159,998 to 160,004.
    const post = await delivered(
      `${"x".repeat(159_997)}<!here>${"y".repeat(100)}`,
    );
    expect(post?.text).toBe(`${"x".repeat(39_999)}…`);
  });

  test("a table answer past 160,000 characters goes as its text, not a table, with the line once", async () => {
    const text =
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n" +
      `${"yyyy ".repeat(400).trimEnd()}\n`.repeat(85);
    const post = await delivered(text, { requestedBy: "Ada" });
    // As main's guard, reading all of it, sent it.
    expect(post?.blocks?.map((block) => block.type)).toEqual([
      ...Array<string>(20).fill("section"),
      "context",
    ]);
    expect(post?.text).toBe(
      "*1* — b: 2\n\n" +
        `${"yyyy ".repeat(400).trimEnd()}\n`.repeat(19) +
        "yyyy ".repeat(393) +
        "yyyy…\n\nAI agent · Werft",
    );
  });

  test("the guard reads no more than the cut", async () => {
    // A guard that read the whole text would find the tail.
    const post = await delivered(`${"@here".repeat(32_000)} visible tail`);
    expect(post?.text).toBe("The answer is done. See it on the web");
  });

  test("a 160k chain goes out in time", async () => {
    const started = performance.now();
    await delivered("@here".repeat(32_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 120_000);
});
