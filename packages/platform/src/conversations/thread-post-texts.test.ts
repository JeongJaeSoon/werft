import { describe, expect, test } from "bun:test";
import { SLACK_CHANNEL_THREAD_TS } from "@werft-ai/contracts";
import type {
  ConversationThreadRead,
  ConversationThreadReader,
} from "./ports/conversation-read-tool-store.ts";
import type { SourcePlace } from "./source-sets.ts";
import {
  createThreadPostTexts,
  THREAD_POST_TEXT_PAGES,
  THREAD_POST_TEXT_TIMING,
} from "./thread-post-texts.ts";

type ReadInput = Parameters<ConversationThreadReader["read"]>[0];

const THREAD: SourcePlace = {
  teamId: "T0DM",
  channelId: "D0DM",
  ts: "1765083600.000100",
};
const START = Date.parse("2026-12-07T00:00:10.000Z");
const SENT = "2026-12-07T00:00:05.000Z";

const person = (ts: string, text: string) => ({
  ts,
  author: { kind: "person" as const, slackUserId: "U0ME" },
  text,
});
const bot = (ts: string, text: string) => ({
  ts,
  author: { kind: "bot" as const, botId: "B1" },
  text,
});
const read = (
  messages: ReturnType<typeof person | typeof bot>[],
  withheld = 0,
): Extract<ConversationThreadRead, { outcome: "read" }> => ({
  outcome: "read",
  messages,
  withheld,
});

/**
 * A thread as Slack pages it: the posts within `oldest`..`latest`, `limit`
 * a page, `next` the index the following page starts at.
 */
const paged =
  (posts: ReturnType<typeof person | typeof bot>[]) =>
  (input: ReadInput): ConversationThreadRead => {
    const inRange = posts.filter(
      (post) =>
        (input.oldest === undefined || post.ts >= input.oldest) &&
        (input.latest === undefined || post.ts <= input.latest),
    );
    const start = input.cursor === undefined ? 0 : Number(input.cursor);
    const end = start + input.limit;
    return {
      ...read(inRange.slice(start, end)),
      ...(end < inRange.length ? { next: String(end) } : {}),
    };
  };

// The i-th second of the thread: a person's post, then the agent's answer.
const at = (i: number, fraction: string) =>
  `${1765083600 + i}.${fraction.padStart(6, "0")}`;
const talk = (people: number) =>
  Array.from({ length: people }, (_, i) => [
    person(at(i, "100"), `mine ${i}`),
    bot(at(i, "200"), `answer ${i}`),
  ]).flat();

/** A reader whose every read answers with `answer()` once `hold` lets it. */
function setup(
  answer: (
    input: ReadInput,
  ) => ConversationThreadRead | Promise<ConversationThreadRead>,
  timing: Partial<typeof THREAD_POST_TEXT_TIMING> = {},
) {
  let clock = START;
  const asked: ReadInput[] = [];
  const warned: unknown[] = [];
  const threads: ConversationThreadReader = {
    async read(input) {
      asked.push(input);
      return answer(input);
    },
  };
  const texts = createThreadPostTexts({
    threads,
    logger: { warn: (_message, fields) => warned.push(fields) },
    now: () => clock,
    timing: { ...THREAD_POST_TEXT_TIMING, ...timing },
  });
  const ask = (
    posts: { ts: string; sentAt?: string }[],
    thread: SourcePlace = THREAD,
    ids: { workspaceId: string; agentId: string } = {
      workspaceId: "w-1",
      agentId: "agent-1",
    },
    dm = true,
  ) =>
    texts
      .texts({
        ...ids,
        thread,
        dm,
        posts: posts.map((post) => ({
          ts: post.ts,
          sentAt: post.sentAt ?? SENT,
        })),
      })
      .then((map) => Object.fromEntries(map));
  return {
    ask,
    asked,
    warned,
    pass: (ms: number) => {
      clock += ms;
    },
  };
}

describe("THREAD_POST_TEXT_TIMING", () => {
  test("holds a read 30 s, a failure 10 s, waits 1.5 s and keeps 1,000 threads", () => {
    expect(THREAD_POST_TEXT_TIMING).toEqual({
      freshMs: 30_000,
      failedMs: 10_000,
      waitMs: 1_500,
      entries: 1_000,
    });
  });
});

describe("createThreadPostTexts", () => {
  test("gives a person's post its text, and never a bot's", async () => {
    const { ask } = setup(() =>
      read([
        person("1765083600.000100", "from me"),
        bot("1765083600.000200", "the agent's answer"),
      ]),
    );
    expect(
      await ask([{ ts: "1765083600.000100" }, { ts: "1765083600.000200" }]),
    ).toEqual({
      "1765083600.000100": { state: "read", text: "from me" },
      "1765083600.000200": { state: "deleted" },
    });
  });

  test("reads from the earliest post asked to the newest, a page of 50", async () => {
    const { ask, asked } = setup(() => read([]));
    await ask([
      { ts: "1765083605.000100" },
      { ts: "1765083601.000900" },
      { ts: "1765083603.000100" },
    ]);
    expect(asked).toEqual([
      {
        workspaceId: "w-1",
        agentId: "agent-1",
        thread: THREAD,
        dm: true,
        limit: 50,
        oldest: "1765083601.000900",
        latest: "1765083605.000100",
      },
    ]);
  });

  test("a thread not held to be a DM is read as none", async () => {
    const { ask, asked } = setup(() => read([]));
    await ask(
      [{ ts: "1765083601.000100" }],
      THREAD,
      { workspaceId: "w-1", agentId: "agent-1" },
      false,
    );
    expect(asked.map((input) => input.dm)).toEqual([false]);
  });

  test("a thread past 50 posts is read page by page to the newest post asked: every post asked is read or deleted", async () => {
    // 30 posts of mine, each followed by the agent's answer: 60 in all.
    const thread = talk(30).filter((post) => post.ts !== at(12, "100"));
    const { ask, asked, pass } = setup(paged(thread));
    const mine = Array.from({ length: 30 }, (_, i) => ({ ts: at(i, "100") }));
    const expected = Object.fromEntries(
      mine.map(({ ts }, i) => [
        ts,
        i === 12
          ? ({ state: "deleted" } as const)
          : ({ state: "read", text: `mine ${i}` } as const),
      ]),
    );
    expect(await ask(mine)).toEqual(expected);
    expect(asked.map((input) => input.cursor)).toEqual([undefined, "50"]);
    expect(
      asked.every(
        (input) =>
          input.oldest === at(0, "100") && input.latest === at(29, "100"),
      ),
    ).toBe(true);
    pass(THREAD_POST_TEXT_TIMING.freshMs);
    expect(await ask(mine)).toEqual(expected);
  });

  test("a read goes through 4 pages at most: a post past them is not_loaded, one within them read or deleted", async () => {
    expect(THREAD_POST_TEXT_PAGES).toBe(4);
    // 150 posts of mine and their answers: 300, six pages.
    const thread = talk(150).filter((post) => post.ts !== at(3, "100"));
    const { ask, asked } = setup(paged(thread));
    const answer = await ask([
      { ts: at(0, "100") },
      { ts: at(3, "100") },
      { ts: at(100, "100") },
      { ts: at(101, "100") },
      { ts: at(149, "100") },
    ]);
    expect(answer).toEqual({
      [at(0, "100")]: { state: "read", text: "mine 0" },
      [at(3, "100")]: { state: "deleted" },
      // The 200th post the four pages give, the one deleted aside.
      [at(100, "100")]: { state: "read", text: "mine 100" },
      [at(101, "100")]: { state: "not_loaded" },
      [at(149, "100")]: { state: "not_loaded" },
    });
    expect(asked.map((input) => input.cursor)).toEqual([
      undefined,
      "50",
      "100",
      "150",
    ]);
  });

  test("a read its pages ran out on answers an ask from the same post; one from a later post reads again", async () => {
    const { ask, asked } = setup(paged(talk(150)));
    await ask([{ ts: at(0, "100") }, { ts: at(149, "100") }]);
    expect(asked).toHaveLength(THREAD_POST_TEXT_PAGES);
    expect(await ask([{ ts: at(0, "100") }, { ts: at(149, "100") }])).toEqual({
      [at(0, "100")]: { state: "read", text: "mine 0" },
      [at(149, "100")]: { state: "not_loaded" },
    });
    expect(await ask([{ ts: at(50, "100") }])).toEqual({
      [at(50, "100")]: { state: "read", text: "mine 50" },
    });
    expect(asked).toHaveLength(THREAD_POST_TEXT_PAGES);
    expect(await ask([{ ts: at(140, "100") }, { ts: at(149, "100") }])).toEqual(
      {
        [at(140, "100")]: { state: "read", text: "mine 140" },
        [at(149, "100")]: { state: "read", text: "mine 149" },
      },
    );
    expect(asked).toHaveLength(THREAD_POST_TEXT_PAGES + 1);
  });

  test("a read stops once every post asked is read, though the range goes on", async () => {
    const { ask, asked } = setup(() => ({
      ...read([person("1765083600.000100", "from me")]),
      next: "more",
    }));
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "read", text: "from me" },
    });
    expect(asked).toHaveLength(1);
  });

  test("a page that came short, posts that are no one's writing left out, but goes on is not the thread's end", async () => {
    // Slack paged 50; the reader left out joins and the like, giving three.
    const { ask, asked } = setup((input) =>
      input.cursor === undefined
        ? {
            ...read([
              person("1765083600.000100", "first"),
              bot("1765083600.000200", "answer"),
              person("1765083601.000100", "second"),
            ]),
            next: "page-2",
          }
        : read([person("1765083660.000100", "after the joins")]),
    );
    expect(
      await ask([{ ts: "1765083600.000100" }, { ts: "1765083660.000100" }]),
    ).toEqual({
      "1765083600.000100": { state: "read", text: "first" },
      "1765083660.000100": { state: "read", text: "after the joins" },
    });
    expect(asked.map((input) => input.cursor)).toEqual([undefined, "page-2"]);
  });

  test("a 429 while paging leaves every post unavailable, and Slack is not asked again for as long as it said", async () => {
    const { ask, asked, pass } = setup((input) =>
      input.cursor === undefined
        ? { ...read([person("1765083600.000100", "from me")]), next: "2" }
        : { outcome: "rate_limited", retryAfterMs: 30_000 },
    );
    const posts = [{ ts: "1765083600.000100" }, { ts: "1765083700.000100" }];
    expect(await ask(posts)).toEqual({
      "1765083600.000100": { state: "unavailable" },
      "1765083700.000100": { state: "unavailable" },
    });
    expect(asked.map((input) => input.cursor)).toEqual([undefined, "2"]);
    pass(30_000 - 1);
    await ask(posts);
    expect(asked).toHaveLength(2);
    pass(1);
    await ask(posts);
    expect(asked.map((input) => input.cursor)).toEqual([
      undefined,
      "2",
      undefined,
      "2",
    ]);
  });

  test("a held read answers only a newest post it reached up to; a later one is read again", async () => {
    const { ask, asked } = setup(paged(talk(3)));
    await ask([{ ts: at(0, "100") }]);
    expect(await ask([{ ts: at(0, "100") }, { ts: at(2, "100") }])).toEqual({
      [at(0, "100")]: { state: "read", text: "mine 0" },
      [at(2, "100")]: { state: "read", text: "mine 2" },
    });
    expect(asked.map((input) => input.latest)).toEqual([
      at(0, "100"),
      at(2, "100"),
    ]);
  });

  test("a read is held for its own workspace and agent: another's ask of the same thread reads Slack", async () => {
    const { ask, asked } = setup(() =>
      read([person("1765083600.000100", "from me")]),
    );
    const post = [{ ts: "1765083600.000100" }];
    await ask(post, THREAD, { workspaceId: "w-1", agentId: "agent-1" });
    await ask(post, THREAD, { workspaceId: "w-1", agentId: "agent-2" });
    await ask(post, THREAD, { workspaceId: "w-2", agentId: "agent-1" });
    await ask(post, THREAD, { workspaceId: "w-1", agentId: "agent-1" });
    expect(
      asked.map((input) => `${input.workspaceId} ${input.agentId}`),
    ).toEqual(["w-1 agent-1", "w-1 agent-2", "w-2 agent-1"]);
  });

  test("a fresh read answers again without Slack; one past its time is read again", async () => {
    const { ask, asked, pass } = setup(() =>
      read([person("1765083600.000100", "from me")]),
    );
    await ask([{ ts: "1765083600.000100" }]);
    pass(THREAD_POST_TEXT_TIMING.freshMs - 1);
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "read", text: "from me" },
    });
    expect(asked).toHaveLength(1);
    pass(1);
    await ask([{ ts: "1765083600.000100" }]);
    expect(asked).toHaveLength(2);
  });

  test("a post Werft took after the last read is read again from Slack", async () => {
    let messages = [person("1765083600.000100", "first")];
    const { ask, asked, pass } = setup(() => read(messages));
    await ask([{ ts: "1765083600.000100" }]);
    pass(1_000);
    messages = [...messages, person("1765083611.000100", "second")];
    expect(
      await ask([
        { ts: "1765083600.000100" },
        { ts: "1765083611.000100", sentAt: "2026-12-07T00:00:10.500Z" },
      ]),
    ).toEqual({
      "1765083600.000100": { state: "read", text: "first" },
      "1765083611.000100": { state: "read", text: "second" },
    });
    expect(asked).toHaveLength(2);
  });

  test("a post earlier than a read began from is read again, never called deleted", async () => {
    const all = [
      person("1765083601.000100", "earlier"),
      person("1765083605.000100", "later"),
    ];
    let from = "";
    const { ask, asked } = setup(() =>
      read(all.filter((post) => post.ts >= from)),
    );
    from = "1765083605.000100";
    await ask([{ ts: "1765083605.000100" }]);
    from = "1765083601.000100";
    expect(await ask([{ ts: "1765083601.000100" }])).toEqual({
      "1765083601.000100": { state: "read", text: "earlier" },
    });
    expect(asked.map((input) => input.oldest)).toEqual([
      "1765083605.000100",
      "1765083601.000100",
    ]);
  });

  test("asks of one thread at once share one read", async () => {
    let release: (value: ConversationThreadRead) => void = () => {};
    const { ask, asked } = setup(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const both = Promise.all([
      ask([{ ts: "1765083600.000100" }]),
      ask([{ ts: "1765083600.000100" }]),
    ]);
    release(read([person("1765083600.000100", "from me")]));
    expect(await both).toEqual([
      { "1765083600.000100": { state: "read", text: "from me" } },
      { "1765083600.000100": { state: "read", text: "from me" } },
    ]);
    expect(asked).toHaveLength(1);
  });

  test("a slow read says loading, goes on, and answers the next ask", async () => {
    let release: (value: ConversationThreadRead) => void = () => {};
    const { ask, asked } = setup(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      { waitMs: 5 },
    );
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "loading" },
    });
    release(read([person("1765083600.000100", "from me")]));
    await Bun.sleep(0);
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "read", text: "from me" },
    });
    expect(asked).toHaveLength(1);
  });

  test("a rate limited read is unavailable and Slack is not asked again for 10 s", async () => {
    const { ask, asked, pass } = setup(() => ({ outcome: "rate_limited" }));
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "unavailable" },
    });
    pass(THREAD_POST_TEXT_TIMING.failedMs - 1);
    await ask([{ ts: "1765083600.000100" }]);
    expect(asked).toHaveLength(1);
    pass(1);
    await ask([{ ts: "1765083600.000100" }]);
    expect(asked).toHaveLength(2);
  });

  test("a 429 asking for 30 s is not asked again for 30 s; one asking for 0 s for 10 s", async () => {
    for (const [retryAfterMs, standsMs] of [
      [30_000, 30_000],
      [0, THREAD_POST_TEXT_TIMING.failedMs],
    ] as const) {
      const { ask, asked, pass } = setup(() => ({
        outcome: "rate_limited",
        retryAfterMs,
      }));
      await ask([{ ts: "1765083600.000100" }]);
      pass(standsMs - 1);
      await ask([{ ts: "1765083600.000100" }]);
      expect(asked).toHaveLength(1);
      pass(1);
      await ask([{ ts: "1765083600.000100" }]);
      expect(asked).toHaveLength(2);
    }
  });

  test("an unreadable thread, a shared one, or a read that throws is unavailable; the throw is logged without its text", async () => {
    const unread = setup(() => ({ outcome: "unavailable" }));
    expect(await unread.ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "unavailable" },
    });
    const { ask, warned } = setup(() => {
      throw new TypeError("socket hang up with secret detail");
    });
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "unavailable" },
    });
    expect(warned).toEqual([
      {
        event: "conversation.thread_post_texts.failed",
        agent_id: "agent-1",
        channel_id: "D0DM",
        error: "TypeError",
      },
    ]);
  });

  test("a post in a channel the app can no longer read says so", async () => {
    const ts = "1765083600.000100";
    const { ask } = setup(() => ({ outcome: "unavailable", noAccess: true }));
    expect(await ask([{ ts }])).toEqual({
      [ts]: { state: "unavailable", why: "no_access" },
    });
  });

  test("a post missing from a read is deleted only when the read reached past it with no one withheld", async () => {
    const cases: [ConversationThreadRead, string][] = [
      [read([person("1765083600.000300", "later")]), "deleted"],
      [read([], 0), "deleted"],
      [read([person("1765083600.000300", "later")], 1), "unavailable"],
      [
        {
          ...read(
            Array.from({ length: 50 }, (_, i) =>
              person(`1765083500.${String(i).padStart(6, "0")}`, "earlier"),
            ),
          ),
          next: "more",
        },
        "not_loaded",
      ],
    ];
    for (const [answer, state] of cases) {
      const { ask } = setup(() => answer);
      expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
        "1765083600.000100": { state } as never,
      });
    }
  });

  test("a whole channel's pages come from the newest: a post they did not reach is not taken for deleted", async () => {
    const newest = talk(1_000).reverse();
    const { ask } = setup(paged(newest));
    const first = at(0, "100");
    const last = at(999, "100");
    expect(
      await ask([{ ts: first }, { ts: last }], {
        ...THREAD,
        ts: SLACK_CHANNEL_THREAD_TS,
      }),
    ).toEqual({
      [first]: { state: "not_loaded" },
      [last]: { state: "read", text: "mine 999" },
    });
  });

  test("past its number of threads the one read longest ago is read again", async () => {
    const { ask, asked } = setup(() => read([]), { entries: 2 });
    const at = (ts: string): SourcePlace => ({ ...THREAD, ts });
    await ask([{ ts: "1.1" }], at("1.0"));
    await ask([{ ts: "2.1" }], at("2.0"));
    await ask([{ ts: "1.1" }], at("1.0"));
    expect(asked).toHaveLength(2);
    await ask([{ ts: "3.1" }], at("3.0"));
    await ask([{ ts: "2.1" }], at("2.0"));
    await ask([{ ts: "1.1" }], at("1.0"));
    expect(asked.map((input) => input.thread.ts)).toEqual([
      "1.0",
      "2.0",
      "3.0",
      "1.0",
    ]);
  });

  test("no posts asked reads nothing", async () => {
    const { ask, asked } = setup(() => read([]));
    expect(await ask([])).toEqual({});
    expect(asked).toEqual([]);
  });
});
