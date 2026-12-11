import { describe, expect, test } from "bun:test";
import type { TaskProposalState } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";

// A task proposal's post is a card the settle pass redraws: once its
// proposal expired, its words stay and the [Start] goes.

const WORDS = "The nightly build keeps failing. I can look into it.";

const proposalClaim = (): SurfaceCardClaim => ({
  id: "row-1",
  claimToken: "claim-1",
  workspaceId: "workspace-1",
  appId: "slack-app-1",
  sessionId: null,
  channelId: "C0ROOM1",
  messageTs: "1700000000.000300",
  dedupeKey: "task_proposal:turn-1",
  body: { text: WORDS, proposal_id: "proposal-1" as never, locale: "ko" },
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  aiLabel: { requestedBy: null },
});

async function settle(state: TaskProposalState | null) {
  const calls: unknown[] = [];
  const batches = [[proposalClaim()], []];
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => batches.shift() ?? [],
    proposalState: async () => state,
    turnWaits: async () => {
      throw new Error("a proposal's card is not a turn's notice");
    },
    beginSend: async () => new Date(0),
    finish: async (_fence: unknown, sent: { rendered: string }) => {
      calls.push(["finish", sent.rendered]);
      return true;
    },
    skip: async () => {
      calls.push(["skip"]);
      return true;
    },
    uncertain: async () => {},
    defer: async () => true,
    abandon: async (_fence: unknown, error: string) => {
      calls.push(["abandon", error]);
      return true;
    },
  } as unknown as SurfaceCardSettleStore;
  const pass = await settleSlackCards({
    store,
    slack: {
      updateMessage: async (token: string, input: unknown) => {
        calls.push(["updateMessage", token, input]);
      },
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return { calls, pass };
}

describe("a task proposal's post in the card settle pass", () => {
  test("an expired proposal's card is edited to its words and the expired line, with no [Start]", async () => {
    const { calls, pass } = await settle("expired");
    expect(calls).toEqual([
      [
        "updateMessage",
        "test-credential",
        {
          channelId: "C0ROOM1",
          ts: "1700000000.000300",
          text: "The nightly build keeps failing. I can look into it.\n\nAI 에이전트 · Werft",
          blocks: [
            {
              type: "section",
              text: {
                type: "plain_text",
                text: "The nightly build keeps failing. I can look into it.",
                emoji: false,
              },
            },
            {
              type: "context",
              elements: [
                {
                  type: "plain_text",
                  text: "이 제안은 기한이 지나 닫혔어요. 필요하면 저를 멘션해 다시 요청해 주세요",
                  emoji: false,
                },
              ],
            },
            {
              type: "context",
              elements: [
                {
                  type: "plain_text",
                  text: "AI 에이전트 · Werft",
                  emoji: false,
                },
              ],
            },
          ],
        },
      ],
      ["finish", "expired"],
    ]);
    expect(pass.sent).toBe(1);
  });

  test("a started proposal's card is not edited, and is released as it is", async () => {
    const { calls, pass } = await settle("started");
    expect(calls).toEqual([["skip"]]);
    expect(pass.skipped).toBe(1);
  });

  test("an open proposal's card is not edited either", async () => {
    const { calls } = await settle("open");
    expect(calls).toEqual([["skip"]]);
  });
});
