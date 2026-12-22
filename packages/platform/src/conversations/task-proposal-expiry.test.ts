import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  ConversationTopicId,
  ConversationTurnId,
  TaskProposalId,
} from "@werft-ai/contracts";
import type { ClosedTaskProposal } from "./ports/task-proposal-store.ts";
import {
  expireTaskProposals,
  type TaskProposalMessages,
} from "./task-proposal-expiry.ts";

const proposal = (): ClosedTaskProposal => ({
  proposalId: randomUUID() as TaskProposalId,
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  topicId: randomUUID() as ConversationTopicId,
  turnId: randomUUID() as ConversationTurnId,
  routineRunId: null,
});

function fakeStore(due: ClosedTaskProposal[]) {
  const asked: { limit: number; dryRun: boolean }[] = [];
  return {
    asked,
    store: {
      expireDue: async (input: { limit: number; dryRun: boolean }) => {
        asked.push(input);
        return { expired: due.slice(0, input.limit) };
      },
    },
  };
}

function fakeMessages(failing: ReadonlySet<string> = new Set()) {
  const closed: string[] = [];
  const messages: Pick<TaskProposalMessages, "closeExpired"> = {
    closeExpired: async (p) => {
      if (failing.has(p.proposalId)) throw new Error("slack is down");
      closed.push(p.proposalId);
    },
  };
  return { closed, messages };
}

describe("expireTaskProposals", () => {
  test("each expired proposal's message is closed, in the order the store gave them", async () => {
    const due = [proposal(), proposal(), proposal()];
    const { store, asked } = fakeStore(due);
    const { messages, closed } = fakeMessages();
    const result = await expireTaskProposals({
      store,
      messages,
      limit: 10,
      dryRun: false,
    });
    expect(asked).toEqual([{ limit: 10, dryRun: false }]);
    expect(result).toEqual({ expired: due, unclosed: [] });
    expect(closed).toEqual(due.map((p) => p.proposalId));
  });

  test("a message that fails to close is reported with its error, and the rest still close", async () => {
    const due = [proposal(), proposal(), proposal()];
    const [first, second, third] = due as [
      ClosedTaskProposal,
      ClosedTaskProposal,
      ClosedTaskProposal,
    ];
    const { store } = fakeStore(due);
    const { messages, closed } = fakeMessages(new Set([second.proposalId]));
    const result = await expireTaskProposals({
      store,
      messages,
      limit: 10,
      dryRun: false,
    });
    expect(result.expired).toEqual(due);
    expect(result.unclosed).toEqual([
      { proposal: second, error: "slack is down" },
    ]);
    expect(closed).toEqual([first.proposalId, third.proposalId]);
  });

  test("closes one message at a time: no two closes are open together", async () => {
    const due = [proposal(), proposal(), proposal()];
    const { store } = fakeStore(due);
    let open = 0;
    let most = 0;
    const closed: string[] = [];
    const messages: Pick<TaskProposalMessages, "closeExpired"> = {
      closeExpired: async (p) => {
        open += 1;
        most = Math.max(most, open);
        await new Promise((resolve) => setTimeout(resolve, 5));
        open -= 1;
        closed.push(p.proposalId);
      },
    };
    const result = await expireTaskProposals({
      store,
      messages,
      limit: 10,
      dryRun: false,
    });
    expect(most).toBe(1);
    expect(closed).toEqual(due.map((p) => p.proposalId));
    expect(result.unclosed).toEqual([]);
  });

  test("a close that fails only later is still reported unclosed", async () => {
    const due = [proposal(), proposal()];
    const [first, second] = due as [ClosedTaskProposal, ClosedTaskProposal];
    const { store } = fakeStore(due);
    const messages: Pick<TaskProposalMessages, "closeExpired"> = {
      closeExpired: async (p) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (p.proposalId === second.proposalId) {
          throw new Error("slack timed out");
        }
      },
    };
    const result = await expireTaskProposals({
      store,
      messages,
      limit: 10,
      dryRun: false,
    });
    expect(result).toEqual({
      expired: [first, second],
      unclosed: [{ proposal: second, error: "slack timed out" }],
    });
  });

  test("a dry run asks the store not to write and closes no message", async () => {
    const due = [proposal(), proposal()];
    const { store, asked } = fakeStore(due);
    const { messages, closed } = fakeMessages();
    const result = await expireTaskProposals({
      store,
      messages,
      limit: 5,
      dryRun: true,
    });
    expect(asked).toEqual([{ limit: 5, dryRun: true }]);
    expect(result).toEqual({ expired: due, unclosed: [] });
    expect(closed).toEqual([]);
  });

  test("the limit goes to the store as given, and nothing due closes nothing", async () => {
    const { store, asked } = fakeStore([]);
    const { messages, closed } = fakeMessages();
    expect(
      await expireTaskProposals({ store, messages, limit: 1, dryRun: false }),
    ).toEqual({ expired: [], unclosed: [] });
    expect(asked).toEqual([{ limit: 1, dryRun: false }]);
    expect(closed).toEqual([]);
  });
});
