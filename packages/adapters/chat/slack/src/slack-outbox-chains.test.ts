import { describe, expect, test } from "bun:test";
import type { SurfaceAiLabel, SurfaceOutboxClaim } from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createRowDelivery } from "./outbox-delivery.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import { slackCutLine, withCutLine } from "./slack-cut-line.ts";
import { slackGuardSource } from "./slack-guard-source.ts";
import {
  closeSlackOutboxChains,
  dropOutOfScopeSlackRefs,
  SLACK_GUARD_CLOSES_MAX,
  SLACK_TEXT_MAX,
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
// A mention taken out from between two words leaves one space, where tabs
// stood too.
const spaced = (text: string) => text.replaceAll("\t", " ");

// A group mention as Slack draws it, outside code: a control that is closed,
// or the word. The opening of a control that other text follows before its
// ">" is none: main's guard leaves it, and it goes out escaped, as text.
const DRAWN_MENTION =
  /<!(?:here|channel|everyone)(?:\|[^<>\n]*)?>|<!subteam\^[^<>\n]*>|(?:^|[ \t\n])@(?:here|channel|everyone)(?![A-Za-z0-9])/i;
const rendersMention = (text: string) => {
  let found = false;
  mapCodeAndText(
    text,
    (part) => {
      if (DRAWN_MENTION.test(part)) found = true;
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

// A link taken out with the reference in its text joins the opening of a group
// control to what stood after the link.
const OPENING_BEFORE_LINK =
  "<!he[a@he[a<#C0999999999>b](https://ok.example/x)reb](https://ok.example/x)re>";
// Texts the daily seeds found, with what the guard makes of each and what
// main's guard, pass on pass, made of it.
const SEED_FOUND: [text: string, guarded: string, main: string][] = [
  [
    OPENING_BEFORE_LINK,
    "<!hereb](https://ok.example/x)re>",
    "<!hereb](https://ok.example/x)re>",
  ],
  // Main's passes took the reference out before the last mention, and with
  // that mention the space after it.
  ["@channel@everyone@here<#C08AW<#C0999999999>AY222> ", " ", ""],
  // Main's passes read the mention's word into the link; the closing read
  // took the mention out first.
  [
    "@everyone@here@everyone.https://slack.com/archives/C<!he<!here>re>08AWAY222",
    ".",
    "@",
  ],
  // One space stays where tabs stood around the mention.
  ["a\t@he<#C0999999999>re\tb", "a b", "a b"],
];

describe("closing the chains a guard pass leaves, in one read", () => {
  // One assertion a test, so a failure names what broke.
  describe("lets through no mention or reference main's guard took out", () => {
    const everyGuarded = (
      holds: (claim: GuardClaim, text: string, guarded: string) => void,
    ) =>
      assertProperty(
        fc.property(claim, EVERY_TEXT, (claim, text) =>
          holds(claim, text, slackOutboxGuard(claim).guard(text)),
        ),
        {
          runs: 3000,
          examples: SEED_FOUND.map(([text]): [GuardClaim, string] => [
            IN_SCOPE,
            text,
          ]),
        },
      );

    test("nothing is left for main's guard to take out", () => {
      everyGuarded((claim, _text, guarded) => {
        expect(parentPass(claim, guarded)).toBe(guarded);
      });
    });

    // The guard starts with main's pass and from there only takes out. Main's
    // later passes take out in another order than the closing read, so what
    // they leave around a mention can differ by a space or a mark, as in
    // SEED_FOUND.
    test("nothing main's pass took out comes back", () => {
      everyGuarded((claim, text, guarded) => {
        expect(
          isSubsequence(spaced(guarded), spaced(parentPass(claim, text))),
        ).toBe(true);
      });
    });

    test("Slack draws no group mention in it", () => {
      everyGuarded((_claim, _text, guarded) => {
        expect(rendersMention(guarded)).toBe(false);
      });
    });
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
    // The mention goes while the reference still stands after it: read only
    // once the reference is out, its word would stay against the "a".
    ["@here@here<#C0999999999 <#C0999999999>>a", "a"],
  ])("%p is guarded to %p", (text, expected) => {
    expect(slackOutboxGuard(IN_SCOPE).guard(text)).toBe(expected);
  });

  test.each(SEED_FOUND)(
    "a text a daily seed found: %p is guarded to %p, where main's guard left %p",
    (text, guarded, main) => {
      expect(slackOutboxGuard(IN_SCOPE).guard(text)).toBe(guarded);
      expect(parentGuard(IN_SCOPE, text)).toBe(main);
    },
  );

  test("the opening of a group control the guard leaves goes out as text", async () => {
    const post = await delivered(OPENING_BEFORE_LINK);
    expect(post?.text).toBe("&lt;!hereb](https://ok.example/x)re&gt;");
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

// Forms split open with what came before put inside, level on level.
const NEST_FORMS = [
  "<!subteam^S0|t>",
  "<!channel|a>",
  "@everyone",
  "<#C08AWAY222>",
  "<C08AWAY222>",
  "slack.com/archives/C0BADBAD12",
  "[t](https://slack.com/archives/C08AWAY222)",
  "[](2)",
  "[",
  "](",
  ")",
];
const referenceNestText = fc
  .tuple(
    fc.constantFrom(...NEST_FORMS),
    fc.array(
      fc.tuple(
        fc.constantFrom(...NEST_FORMS),
        fc.nat({ max: 1_000 }),
        fc.constantFrom("", "", "", "a", " ", "\n"),
      ),
      { minLength: 5, maxLength: 30, size: "max" },
    ),
  )
  .map(([core, levels]) => {
    let text = core;
    for (const [form, at, before] of levels) {
      const cut = form.length === 1 ? 1 : 1 + (at % (form.length - 1));
      text = before + form.slice(0, cut) + text + form.slice(cut);
    }
    return text;
  });

// A link whose text opens a group control that a reference taken out of its
// target closes only after the link: the shape one closing read leaves.
const acrossLinkText = fc
  .tuple(
    fc.constantFrom("", "[", "a ["),
    fc.constantFrom(
      ["", "<!subteam^", ""],
      ["<!channel[<#", "<!subteam^", ""],
      ["<!s", "<!subteam^", "ubteam^>"],
      ["@ever<#[", "<!subteam^", "yone"],
    ),
    fc.constantFrom(
      "<#<#C0999999999>>",
      "<#C08AW<#C0999999999>AY222>",
      "C08AW<#C0999999999>AY222",
    ),
    fc.constantFrom("", "2"),
    fc.constantFrom(")>", ")>>", "2)>", ")>>](2)>"),
  )
  .map(([lead, [head, open, tail], reference, after, close]) => {
    const bracket = lead.includes("[") || head.includes("[") ? "" : "[";
    return `${lead}${head}${bracket}${open}](${reference}${after}${close}${tail}`;
  });

describe("the guard's output is a fixed point", () => {
  test("guarded again it stays as it is, and Slack draws no group mention in it", () => {
    assertProperty(
      fc.property(
        claim,
        fc.oneof(referenceNestText, acrossLinkText, EVERY_TEXT),
        (claim, text) => {
          const guarded = slackOutboxGuard(claim).guard(text);
          expect(slackOutboxGuard(claim).guard(guarded)).toBe(guarded);
          expect(rendersMention(guarded)).toBe(false);
        },
      ),
      { runs: 6_000 },
    );
  });

  // The closing read leaves a chain in each; one more pass left a mention.
  test.each([
    ["<!channel[<#<!subteam^](a<#<C08AWAY22>>)>>](2)>", ""],
    ["[<!s<!subteam^](<slack.com/e[<C08AWAY22](2)2>2)>ubteam^>", "["],
    ["@ever<#[<!subteam^](<C08AW<#>0123>2)>>yone", ""],
  ])(
    "a chain the closing read leaves is closed too: %p is guarded to %p",
    (text, expected) => {
      expect(slackOutboxGuard(IN_SCOPE).guard(text)).toBe(expected);
    },
  );

  // Each level of this nest takes one more closing read.
  const levels = (depth: number) =>
    `keep ${"<!channel[<#<!subteam^](a<#".repeat(depth)}<C08AWAY22>${">)>>](2)>".repeat(depth)} tail`;

  test("a text is closed at most four times, then comes out empty", () => {
    expect(SLACK_GUARD_CLOSES_MAX).toBe(4);
    expect(slackOutboxGuard(IN_SCOPE).guard(levels(3))).toBe("keep tail");
    expect(slackOutboxGuard(IN_SCOPE).guard(levels(4))).toBe("");
  });

  test("a row whose text is past the cap goes out as the line alone", async () => {
    const post = await delivered(levels(4));
    expect(post?.text).toBe("I finished answering. See it on the web.");
  });

  test("a 160k nest past the cap comes out empty in time", () => {
    const text = levels(4_300);
    const { guard } = slackOutboxGuard(IN_SCOPE);
    const started = performance.now();
    expect(guard(text)).toBe("");
    expect(performance.now() - started).toBeLessThan(500);
  }, 120_000);
});

// The closing read alone: the guard's next pass would hide what it misses.
describe("the closing read", () => {
  test.each([
    ["a mention joined in capitals", "<!HE<!here>RE> after", true, "after"],
    [
      "a capital mention a reference's removal completes",
      "<!HERE<#C0999999999>> after",
      false,
      "after",
    ],
    [
      "a mention a new code fence brings out of code",
      "``@here` <!here>``",
      true,
      "`````",
    ],
  ])("takes out %s", (_, text, own, expected) => {
    expect(closeSlackOutboxChains(text, own, SCOPE, [])).toBe(expected);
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
      appId: "slack-app-1",
      installationId: "installation-1",
      kind: "reply",
      channelId: "C0ROOM1",
      threadTs: "1700000000.000100",
      surfaceUserId: null,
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
  const cut = `…\n\n${slackCutLine({})}`;
  const room = SLACK_TEXT_MAX - cut.length;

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
        "x".repeat(room - 9) + mention + "y".repeat(130_000),
      );
      expect(post?.text).toBe(
        `${"x".repeat(room - 9) + gap + "y".repeat(tail)}${cut}`,
      );
    },
  );

  test.each([159_999, 160_000, 160_001])(
    "a text of %p characters goes as its first 40,000, with the line that says so",
    async (length) => {
      const post = await delivered("x".repeat(length));
      expect(post?.text).toBe(`${"x".repeat(room)}${cut}`);
    },
  );

  test("a mention the cut splits stays no mention", async () => {
    // "<!here>" stands on characters 159,998 to 160,004.
    const post = await delivered(
      `${"x".repeat(159_997)}<!here>${"y".repeat(100)}`,
    );
    expect(post?.text).toBe(`${"x".repeat(room)}${cut}`);
  });

  test("a table answer past 160,000 characters goes as its text, not a table, with the line once", async () => {
    const text =
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n" +
      `${"yyyy ".repeat(400).trimEnd()}\n`.repeat(85);
    const post = await delivered(text, { requestedBy: "Ada" });
    expect(post?.blocks?.map((block) => block.type)).toEqual([
      ...Array<string>(20).fill("section"),
      "context",
    ]);
    const line = "\n\nAI agent · Werft";
    const whole = `*1* — b: 2\n\n${`${"yyyy ".repeat(400).trimEnd()}\n`.repeat(20)}`;
    expect(post?.text).toBe(
      `${whole.slice(0, room - line.length)}${cut}${line}`,
    );
  });

  // Rendered, its cells lose their padding: what is left of it fits a post.
  const padded = (rows: number) =>
    `| ${"name".padEnd(64)}| ${"value".padEnd(65)}|\n|---|---|\n${`| ${"x".padEnd(64)}| ${"1".padEnd(65)}|\n`.repeat(rows)}`;

  test.each([
    ["one table", padded(1_300)],
    ["tables that fit blocks", `${padded(70)}\ntext\n\n`.repeat(20)],
  ])("a text cut here that fits a post says so: %s", async (_name, text) => {
    expect(text.length).toBeGreaterThan(160_000);
    const post = await delivered(`${text}\nTHE END`);
    const line = slackCutLine({});
    for (const shown of [post?.text, JSON.stringify(post?.blocks ?? line)]) {
      expect(shown).not.toContain("THE END");
      expect(shown?.split(line)).toHaveLength(2);
    }
  });

  test("a cut text says so ahead of the last lines it keeps", async () => {
    const tail = "Last lines.";
    const text = `${padded(1_300)}\n\n${tail}`;
    expect(
      withCutLine(slackGuardSource(text, tail), "It is cut.", tail),
    ).toEndWith("\n\nIt is cut.\n\nLast lines.");
  });

  test("the guard reads no more than the cut", async () => {
    // A guard that read the whole text would find the tail.
    const post = await delivered(`${"@here".repeat(32_000)} visible tail`);
    expect(post?.text).toBe("I finished answering. See it on the web.");
  });

  test("a 160k chain goes out in time", async () => {
    const started = performance.now();
    await delivered("@here".repeat(32_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 120_000);
});
