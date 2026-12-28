import { expect, test } from "bun:test";
import { SLACK_CHANNEL_THREAD_TS } from "@werft-ai/contracts";
import { wireOwnAccountWork } from "./slack-account-asks.ts";

// The post the work was asked with is read where it stands in Slack, not where
// the question about it was asked.
const TS = "1700000000.000200";
const ROOT = "1700000000.000100";

async function read(message: Record<string, string>) {
  const asked: Record<string, unknown>[] = [];
  let judged = 0;
  const db = {
    execute: async () => ({
      rows: [
        {
          id: "a",
          workspaceId: "w",
          agentId: "g",
          slackAppId: "s",
          channelId: "C0CODE",
          threadTs: SLACK_CHANNEL_THREAD_TS,
          requesterSlackUserId: "U0MINJI",
          teamId: "T0ACME",
          choice: "allow",
          waitedMs: 0,
          message,
          attachedSessionId: null,
        },
      ],
    }),
  };
  const work = wireOwnAccountWork({
    db,
    secrets: () => ({ get: async () => crypto.randomUUID() }),
    botApi: {
      threadReplies: async (_token: string, input: Record<string, unknown>) => {
        asked.push(input);
        return {
          messages: [{ ts: TS, user: "U0MINJI", text: "내 일정 알려 줘" }],
          nextCursor: null,
        };
      },
      userInfo: async () => {
        judged++;
        throw new Error("judged");
      },
    },
    consoleOrigin: "https://werft.example.test",
    logger: { warn() {} },
  } as unknown as Parameters<typeof wireOwnAccountWork>[0]);
  await expect(work("a")).rejects.toThrow("judged");
  // It went on past the read: the post was found.
  expect(judged).toBe(1);
  return asked;
}

test.each([
  [
    "a reply in the thread it left",
    { channel_id: "C0ROOM", ts: TS, thread_ts: ROOT },
    "C0ROOM",
    ROOT,
  ],
  ["the thread's first post", { channel_id: "C0ROOM", ts: TS }, "C0ROOM", TS],
  [
    "a post in the code channel",
    { channel_id: "C0CODE", ts: TS, thread_ts: SLACK_CHANNEL_THREAD_TS },
    "C0CODE",
    TS,
  ],
] as const)(
  "the request is read where it was written: %s",
  async (_name, message, channelId, threadTs) => {
    const [post, ...earlier] = await read({ ...message });
    expect(post).toMatchObject({ channelId, threadTs, oldest: TS, latest: TS });
    // What they wrote before it is read in a thread alone.
    expect(earlier).toEqual(
      threadTs === ROOT
        ? [expect.objectContaining({ channelId, threadTs, latest: TS })]
        : [],
    );
  },
);
