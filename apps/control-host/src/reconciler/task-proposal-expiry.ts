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
  /** Pauses the look-around routines these runs' expiries leave ignored. */
  stopIgnored: (runIds: string[]) => Promise<void>;
}): Promise<TaskProposalExpiry> {
  const result = await input.expire({
    limit: await input.closedPerPass(),
    dryRun: input.dryRun,
  });
  const runIds = result.expired.flatMap((p) =>
    p.routineRunId === null ? [] : [p.routineRunId],
  );
  // A routine missed here is judged again when its next run's proposals
  // expire.
  if (!input.dryRun && runIds.length > 0) {
    await input.stopIgnored(runIds).catch((error: unknown) => {
      input.logger.warn("Ignored look-around routines not stopped", {
        run_count: runIds.length,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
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
