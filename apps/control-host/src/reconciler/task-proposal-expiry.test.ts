import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  ConversationTopicId,
  ConversationTurnId,
  TaskProposalId,
} from "@werft-ai/contracts";
import type { ClosedTaskProposal } from "@werft-ai/platform";
import { runTaskProposalExpiry } from "./task-proposal-expiry.ts";

const proposal = (): ClosedTaskProposal => ({
  proposalId: randomUUID() as TaskProposalId,
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  topicId: randomUUID() as ConversationTopicId,
  turnId: randomUUID() as ConversationTurnId,
});

function recordingLogger() {
  const lines: { level: string; message: string; fields: unknown }[] = [];
  return {
    lines,
    logger: {
      info: (message: string, fields?: unknown) =>
        lines.push({ level: "info", message, fields }),
      warn: (message: string, fields?: unknown) =>
        lines.push({ level: "warn", message, fields }),
    },
  };
}

describe("runTaskProposalExpiry", () => {
  test("the pass hands the store its count and dry run, warns each unclosed proposal with its error, and logs the counts", async () => {
    const closed = proposal();
    const unclosed = proposal();
    const asked: { limit: number; dryRun: boolean }[] = [];
    const { logger, lines } = recordingLogger();
    const result = await runTaskProposalExpiry({
      logger,
      dryRun: false,
      closedPerPass: async () => 7,
      expire: async (options) => {
        asked.push(options);
        return {
          expired: [closed, unclosed],
          unclosed: [{ proposal: unclosed, error: "not_posted" }],
        };
      },
    });
    expect(asked).toEqual([{ limit: 7, dryRun: false }]);
    expect(result.expired).toEqual([closed, unclosed]);
    expect(lines).toEqual([
      {
        level: "warn",
        message: "Expired task proposal's post not closed",
        fields: {
          proposal_id: unclosed.proposalId,
          workspace_id: unclosed.workspaceId,
          agent_id: unclosed.agentId,
          error: "not_posted",
        },
      },
      {
        level: "info",
        message: "Task proposal expiry completed",
        fields: { dry_run: false, expired_count: 2, unclosed_count: 1 },
      },
    ]);
  });

  test("a dry run reaches the store as one", async () => {
    const asked: { limit: number; dryRun: boolean }[] = [];
    const { logger, lines } = recordingLogger();
    await runTaskProposalExpiry({
      logger,
      dryRun: true,
      closedPerPass: async () => 50,
      expire: async (options) => {
        asked.push(options);
        return { expired: [proposal()], unclosed: [] };
      },
    });
    expect(asked).toEqual([{ limit: 50, dryRun: true }]);
    expect(lines).toEqual([
      {
        level: "info",
        message: "Task proposal expiry completed",
        fields: { dry_run: true, expired_count: 1, unclosed_count: 0 },
      },
    ]);
  });
});
