import { describe, expect, test } from "bun:test";
import type { WaitEndReason, WaitId } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import { SlackApiError } from "./slack-config-api.ts";

// The line telling a thread what its agent waits for, once the settle pass
// takes it up: what it says then, and that a failed edit is only tried again.

const claimOf = (): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: "slack-app-1",
  sessionId: crypto.randomUUID(),
  channelId: "C0ROOM1",
  messageTs: "1700000000.000300",
  dedupeKey: `wait-line:${crypto.randomUUID()}:armed:1`,
  body: {
    text: "waiting for CI",
    locale: "ko",
    wait_id: crypto.randomUUID() as WaitId,
  },
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  aiLabel: { requestedBy: "Ada Lovelace" },
});

/** One pass over the line, its wait ended for `endReason` (null: open). */
async function settleWith(
  endReason: WaitEndReason | null,
  edit: () => void = () => {},
) {
  const calls: unknown[][] = [];
  const batches = [[claimOf()], []];
  const told = (name: string) => async (_fence: unknown, input?: unknown) => {
    calls.push([name, input]);
    return true;
  };
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => batches.shift() ?? [],
    wait: async () => ({
      kind: "pr_checks",
      pullRequestNumber: 412,
      endReason,
    }),
    beginSend: async () => new Date(0),
    finish: told("finish"),
    skip: told("skip"),
    defer: told("defer"),
  } as unknown as SurfaceCardSettleStore;
  await settleSlackCards({
    store,
    slack: {
      updateMessage: async (_token: string, input: unknown) => {
        calls.push(["updateMessage", input]);
        edit();
      },
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return calls;
}

describe("the line of a wait in the card settle pass", () => {
  test.each([
    ["done", "PR #412의 CI 기다리기가 끝났어요."],
    ["cancelled_by_person", "PR #412의 CI 기다리기를 껐어요."],
  ] as const)(
    "once the wait ended as %s, the same post says so, with no button",
    async (endReason, text) => {
      expect(await settleWith(endReason)).toEqual([
        [
          "updateMessage",
          {
            channelId: "C0ROOM1",
            ts: "1700000000.000300",
            text,
            blocks: [
              {
                type: "context",
                elements: [
                  {
                    type: "mrkdwn",
                    text: `ℹ️ Werft 안내 · ${text}`,
                    verbatim: true,
                  },
                ],
              },
            ],
          },
        ],
        ["finish", expect.objectContaining({ rendered: "done" })],
      ]);
    },
  );

  test("while the wait is open the post is left as it is", async () => {
    expect((await settleWith(null)).map(([name]) => name)).toEqual(["skip"]);
  });

  test("an edit Slack refuses is owed again later", async () => {
    const calls = await settleWith("done", () => {
      throw new SlackApiError("chat.update", "internal_error", true);
    });
    expect(calls.map(([name]) => name)).toEqual(["updateMessage", "defer"]);
  });
});
