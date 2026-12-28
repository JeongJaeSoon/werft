import type { ConversationTurnId, TaskProposalId } from "@werft-ai/contracts";
import { messageOf } from "@werft-ai/runtime-core";
import type {
  ClosedTaskProposal,
  TaskProposalStore,
} from "./ports/task-proposal-store.ts";

/** The Slack side of a proposal that moved out of `open`. */
export interface TaskProposalMessages {
  /** Sets its message to say it expired, with no [Start] left on it. */
  closeExpired(proposal: ClosedTaskProposal): Promise<void>;
  /**
   * Sets its message to say who started it and where its session is, with
   * no [Start] left on it.
   */
  closeStarted(proposal: {
    proposalId: TaskProposalId;
    /** A conversation's proposal's turn; null for a look-around run's. */
    turnId: ConversationTurnId | null;
    agentId: string;
  }): Promise<void>;
}

export type TaskProposalExpiry = {
  /** Expired by this pass, or that a dry run would expire, earliest first. */
  expired: ClosedTaskProposal[];
  /**
   * Expired, but their message still shows [Start]: a press on it is
   * answered `expired` all the same, as the row says.
   */
  unclosed: { proposal: ClosedTaskProposal; error: string }[];
};

/**
 * One pass over the proposals past their expiry: each moves to `expired`,
 * then its message is closed. A message that fails to close leaves the
 * others to close; a dry run expires and closes nothing.
 */
export async function expireTaskProposals(input: {
  store: Pick<TaskProposalStore, "expireDue">;
  messages: Pick<TaskProposalMessages, "closeExpired">;
  limit: number;
  dryRun: boolean;
}): Promise<TaskProposalExpiry> {
  const { expired } = await input.store.expireDue({
    limit: input.limit,
    dryRun: input.dryRun,
  });
  if (input.dryRun) return { expired, unclosed: [] };
  const unclosed: TaskProposalExpiry["unclosed"] = [];
  for (const proposal of expired) {
    await input.messages.closeExpired(proposal).catch((error: unknown) => {
      unclosed.push({
        proposal,
        error: messageOf(error),
      });
    });
  }
  return { expired, unclosed };
}
