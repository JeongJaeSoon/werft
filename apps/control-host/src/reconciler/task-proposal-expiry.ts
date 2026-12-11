import type { TaskProposalExpiry } from "@werft-ai/platform";
import type { ReconcilerLogger } from "./reconcile.ts";

/**
 * Expires the proposals past their time, as many a pass as the installation
 * says, and asks the Slack role to take the [Start] off each one's post. No
 * period of its own: it runs every reconciler pass, and finding none due is
 * one look at the open proposals' expiry index.
 */
export async function runTaskProposalExpiry(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  closedPerPass: () => Promise<number>;
  expire: (options: {
    limit: number;
    dryRun: boolean;
  }) => Promise<TaskProposalExpiry>;
}): Promise<TaskProposalExpiry> {
  const result = await input.expire({
    limit: await input.closedPerPass(),
    dryRun: input.dryRun,
  });
  // A press on one still showing [Start] is answered `expired` all the same;
  // the Slack role's own pass closes the post later.
  for (const { proposal, error } of result.unclosed) {
    input.logger.warn("Expired task proposal's post not closed", {
      proposal_id: proposal.proposalId,
      workspace_id: proposal.workspaceId,
      agent_id: proposal.agentId,
      error,
    });
  }
  input.logger.info("Task proposal expiry completed", {
    dry_run: input.dryRun,
    expired_count: result.expired.length,
    unclosed_count: result.unclosed.length,
  });
  return result;
}
