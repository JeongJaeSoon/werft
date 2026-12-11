import type {
  ClosedTaskProposal,
  TaskProposalStore,
} from "./ports/task-proposal-store.ts";

/** The Slack side of a proposal that closed with no task. */
export interface TaskProposalMessages {
  /** Sets its message to say it expired, with no [Start] left on it. */
  closeExpired(proposal: ClosedTaskProposal): Promise<void>;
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
  messages: TaskProposalMessages;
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
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return { expired, unclosed };
}
