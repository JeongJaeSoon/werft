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
    },
    botToken: async () => "bot",
    logger: { info: () => {}, warn: () => {} },
    limit: 10,
  });
  return { did, asked };
}

const asker = { ts: tsAfter(-60), user: "U1", text: "deploy?" };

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
