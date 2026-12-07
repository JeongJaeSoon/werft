import { describe, expect, test } from "bun:test";
import type {
  ConversationThreadRead,
  ConversationThreadReader,
} from "./ports/conversation-read-tool-store.ts";
import {
  createSlackMessageTexts,
  SLACK_MESSAGE_TEXT_TIMING,
} from "./slack-message-texts.ts";
import type { SourcePlace } from "./source-sets.ts";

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
  author: { kind: "bot" as const },
  text,
});
const read = (
  messages: ReturnType<typeof person | typeof bot>[],
  withheld = 0,
): ConversationThreadRead => ({ outcome: "read", messages, withheld });

/** A reader whose every read answers with `answer()` once `hold` lets it. */
function setup(
  answer: () => ConversationThreadRead | Promise<ConversationThreadRead>,
  timing: Partial<typeof SLACK_MESSAGE_TEXT_TIMING> = {},
) {
  let clock = START;
  const asked: Parameters<ConversationThreadReader["read"]>[0][] = [];
  const warned: unknown[] = [];
  const threads: ConversationThreadReader = {
    async read(input) {
      asked.push(input);
      return answer();
    },
  };
  const texts = createSlackMessageTexts({
    threads,
    logger: { warn: (_message, fields) => warned.push(fields) },
    now: () => clock,
    timing: { ...SLACK_MESSAGE_TEXT_TIMING, ...timing },
  });
  const ask = (
    posts: { ts: string; sentAt?: string }[],
    thread: SourcePlace = THREAD,
  ) =>
    texts
      .texts({
        workspaceId: "w-1",
        agentId: "agent-1",
        thread,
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

describe("SLACK_MESSAGE_TEXT_TIMING", () => {
  test("holds a read 30 s, a failure 10 s, waits 1.5 s and keeps 1,000 threads", () => {
    expect(SLACK_MESSAGE_TEXT_TIMING).toEqual({
      freshMs: 30_000,
      failedMs: 10_000,
      waitMs: 1_500,
      entries: 1_000,
    });
  });
});

describe("createSlackMessageTexts", () => {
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

  test("reads from the earliest post asked, a page of 50", async () => {
    const { ask, asked } = setup(() => read([]));
    await ask([{ ts: "1765083605.000100" }, { ts: "1765083601.000900" }]);
    expect(asked).toEqual([
      {
        workspaceId: "w-1",
        agentId: "agent-1",
        thread: THREAD,
        limit: 50,
        oldest: "1765083601.000900",
      },
    ]);
  });

  test("a fresh read answers again without Slack; one past its time is read again", async () => {
    const { ask, asked, pass } = setup(() =>
      read([person("1765083600.000100", "from me")]),
    );
    await ask([{ ts: "1765083600.000100" }]);
    pass(SLACK_MESSAGE_TEXT_TIMING.freshMs - 1);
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
    pass(SLACK_MESSAGE_TEXT_TIMING.failedMs - 1);
    await ask([{ ts: "1765083600.000100" }]);
    expect(asked).toHaveLength(1);
    pass(1);
    await ask([{ ts: "1765083600.000100" }]);
    expect(asked).toHaveLength(2);
  });

  test("an unreadable thread, a shared one, or a read that throws is unavailable; the throw is logged without its text", async () => {
    for (const outcome of ["unavailable", "external_shared"] as const) {
      const { ask } = setup(() => ({ outcome }));
      expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
        "1765083600.000100": { state: "unavailable" },
      });
    }
    const { ask, warned } = setup(() => {
      throw new TypeError("socket hang up with secret detail");
    });
    expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
      "1765083600.000100": { state: "unavailable" },
    });
    expect(warned).toEqual([
      {
        event: "slack.message_texts.failed",
        agent_id: "agent-1",
        channel_id: "D0DM",
        error: "TypeError",
      },
    ]);
  });

  test("a post missing from a read is deleted only when the read reached past it with no one withheld", async () => {
    const cases: [ConversationThreadRead, string][] = [
      [read([person("1765083600.000300", "later")]), "deleted"],
      [read([], 0), "deleted"],
      [read([person("1765083600.000300", "later")], 1), "unavailable"],
      [
        read(
          Array.from({ length: 50 }, (_, i) =>
            person(`1765083500.${String(i).padStart(6, "0")}`, "earlier"),
          ),
        ),
        "unavailable",
      ],
    ];
    for (const [answer, state] of cases) {
      const { ask } = setup(() => answer);
      expect(await ask([{ ts: "1765083600.000100" }])).toEqual({
        "1765083600.000100": { state } as never,
      });
    }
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
