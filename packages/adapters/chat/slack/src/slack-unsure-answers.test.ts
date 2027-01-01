import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { UnsureAnswer } from "@werft-ai/platform";
import {
  SlackApiError,
  SlackRateLimitedError,
  type SlackThreadMessage,
} from "./slack-config-api.ts";
import { settleUnsureAnswers } from "./slack-unsure-answers.ts";

const queuedAt = new Date("2026-12-24T01:00:00Z");
const tsAfter = (seconds: number) =>
  `${queuedAt.getTime() / 1000 + seconds}.000100`;

/** What one look at `messages` (or a refusal) does to the answer. */
async function lookedUp(
  thread: SlackThreadMessage[] | Error,
  over: Partial<UnsureAnswer> = {},
  next: string | null = null,
) {
  const did: unknown[] = [];
  let asked = 0;
  await settleUnsureAnswers({
    store: {
      due: async () => [
        {
          outboxId: randomUUID(),
          attempts: 1,
          workspaceId: randomUUID(),
          appId: "A1",
          botUserId: "UBOT",
          channelId: "C1",
          threadTs: tsAfter(-60),
          queuedAt,
          late: false,
          ...over,
        },
      ],
      settle: async (_answer, found) => void did.push(found),
      putOff: async (_answer, ms) => void did.push(ms),
    },
    slack: {
      threadReplies: async () => {
        asked += 1;
        if (thread instanceof Error) throw thread;
        return { messages: thread, nextCursor: next };
      },
      botUserOf: async (_token, botId) =>
        ({ B1: "UBOT", B2: "UOTHER" })[botId] ?? null,
    },
    botToken: async () => "bot",
    logger: { info: () => {}, warn: () => {} },
    limit: 10,
  });
  return { did, asked };
}

const asker = { ts: tsAfter(-60), user: "U1", text: "deploy?" };

describe("a session's answer Slack never confirmed", () => {
  const said =
    "**끝났어요** ✅ 바뀐 파일은 `a < b`와 [PR](https://x.test/1)이에요.";
  /** As Slack gives it back: marks, links and emoji its own, a foot under it. */
  const posted =
    "*끝났어요* :white_check_mark: 바뀐 파일은 `a &lt; b`와 PR (<https://x.test/1>)이에요.\n\nAI 에이전트 · Werft · <https://w.test|웹에서 열기>";
  const reply = (known: string[] = [], text = said, ...others: string[]) => ({
    reply: {
      body: { text, locale: "ko" as const },
      known,
      others: others.map((other) => ({ text: other, locale: "ko" as const })),
    },
  });
  /** What a look makes of `text`, `posts` being in its thread since. */
  const found = async (
    text: string,
    posts: (string | { botId: string; text: string })[],
    { others = [] as string[], next = null as string | null } = {},
  ) => {
    const thread = posts.map((post, index) => ({
      ts: tsAfter(10 + index),
      ...(typeof post === "string" ? { user: "UBOT", text: post } : post),
    }));
    const over = reply([], text, ...others);
    const [did] = (await lookedUp([asker, ...thread], over, next)).did;
    return thread.findIndex(
      ({ ts }) => ts === (did as { ts?: string } | undefined)?.ts,
    );
  };
  const NONE = -1;

  test("went where the agent's own bot says all of it, and nothing else", async () => {
    const foot = "\n\nAI 에이전트 · Werft";
    for (const post of [
      "확인했습니다.",
      `확인했습니다.${foot}`,
      `확인했습니다.${foot} · <https://w.test|웹에서 열기>`,
      "확인했습니다.\n\nWerft · <https://w.test|웹에서 열기>",
      `&gt; 배포됐어요?\n\n확인했습니다.${foot} · 기다림`,
      `확인했습니다.\n\n읽은 곳: <#C2>(지난 3일)${foot.slice(1)}`,
    ]) {
      expect(await found("확인했습니다.", ["다른 말", post])).toBe(1);
    }
    for (const post of [
      "확인했습니다. 배포는 3시에 시작합니다.",
      "먼저 확인했습니다.",
      "확인했습니다!",
      "확인했습니다.\n\n그리고 더 있어요.",
      { botId: "B2", text: "확인했습니다." },
      { botId: "B9", text: "확인했습니다." },
    ]) {
      expect(await found("확인했습니다.", [post])).toBe(NONE);
    }
  });

  test("is told from another by its end and by its marks, however long both are", async () => {
    const start = "가나다 ".repeat(200);
    expect(await found(`${start}하나`, [`${start}둘`])).toBe(NONE);
    expect(await found(`${start}하나`, [`${start}둘`, `${start}하나`])).toBe(1);
    expect(await found("속도 -5%", ["속도 +5%"])).toBe(NONE);
    expect(await found("속도 -5%", ["속도 +5%", "속도 -5%"])).toBe(1);
  });

  test("is no one's to say of when two posts say it, another answer may have, or there is more to read", async () => {
    expect(await found("네.", ["네.", "네."])).toBe(NONE);
    expect(await found("네.", ["네."], { others: ["네."] })).toBe(NONE);
    expect(await found("네.", ["네."], { others: ["아니요."] })).toBe(0);
    expect(await found("네.", ["네."], { next: "more" })).toBe(NONE);
    // Slack gives an emoji back in its own way, so which it was is not known.
    const thread = ["배포 :x:"];
    expect(await found("배포 ✅", thread, { others: ["배포 ❌"] })).toBe(NONE);
    // So one of nothing else is matched with no post, its own kind or another.
    for (const text of [":x:", ":white_check_mark: :tada:"]) {
      const post = { ts: tsAfter(2), user: "UBOT", text };
      expect((await lookedUp([asker, post], reply([], "✅"))).did).toEqual([
        "unconfirmed",
      ]);
    }
  });

  test("went when its thread has a post that says it, whichever way Slack names its bot", async () => {
    for (const by of [{ user: "UBOT" }, { botId: "B1" }]) {
      const post = { ts: tsAfter(40), text: posted, ...by };
      expect((await lookedUp([asker, post], reply())).did).toEqual([
        { ts: post.ts },
      ]);
    }
  });

  test("goes again when its thread has only posts known to be others, until its tries are spent", async () => {
    const progress = { ts: tsAfter(2), user: "UBOT", text: posted };
    const person = { ts: tsAfter(3), user: "U1", text: posted };
    const over = reply([progress.ts]);
    const thread = [asker, progress, person];
    expect((await lookedUp(thread, over)).did).toEqual(["not_sent"]);
    expect((await lookedUp(thread, { ...over, attempts: 5 })).did).toEqual([
      "unconfirmed",
    ]);
  });

  test("is no one's to say of when a post of the agent's may be it, or its words are none", async () => {
    const other = { ts: tsAfter(2), user: "UBOT", text: "다른 말이에요." };
    expect((await lookedUp([asker, other], reply())).did).toEqual([
      "unconfirmed",
    ]);
    expect((await lookedUp([asker, other], reply([], "✅"))).did).toEqual([
      "unconfirmed",
    ]);
  });

  test("is asked about again while Slack gives no thread, and given up once that took long", async () => {
    const refused = new SlackApiError("conversations.replies", "fatal", true);
    expect(await lookedUp(refused, reply())).toEqual({
      did: [30_000],
      asked: 1,
    });
    expect(await lookedUp(refused, { ...reply(), late: true })).toEqual({
      did: ["unconfirmed"],
      asked: 1,
    });
  });
});

describe("an unasked answer Slack never confirmed", () => {
  test("goes again when its thread holds no post of the agent since", async () => {
    const older = { ts: tsAfter(-30), user: "UBOT", text: "earlier" };
    const person = { ts: tsAfter(3), user: "U2", text: "me too" };
    const other = { ts: tsAfter(4), user: "UOTHER", botId: "B2", text: "ok" };
    const { did } = await lookedUp([asker, older, person, other]);
    expect(did).toEqual(["not_sent"]);
  });

  test("does not when the thread may hold it, or was not read to its end", async () => {
    const own = { ts: tsAfter(2), user: "UBOT", text: "the answer" };
    const nameless = { ts: tsAfter(2), botId: "B1", text: "the answer" };
    expect((await lookedUp([asker, own])).did).toEqual(["unconfirmed"]);
    expect((await lookedUp([asker, nameless])).did).toEqual(["unconfirmed"]);
    expect((await lookedUp([asker], {}, "more")).did).toEqual(["unconfirmed"]);
  });

  test("is looked up again later while Slack gives no thread, a 429 for as long as it says", async () => {
    const refused = new SlackApiError("conversations.replies", "fatal", true);
    expect((await lookedUp(refused)).did).toEqual([30_000]);
    const limited = new SlackRateLimitedError("conversations.replies", 90);
    expect((await lookedUp(limited)).did).toEqual([90_000]);
  });

  test("is given up unasked once too late, or with no user of the agent known", async () => {
    expect(await lookedUp([asker], { late: true })).toEqual({
      did: ["unconfirmed"],
      asked: 0,
    });
    expect(await lookedUp([asker], { botUserId: null })).toEqual({
      did: ["unconfirmed"],
      asked: 0,
    });
  });
});
