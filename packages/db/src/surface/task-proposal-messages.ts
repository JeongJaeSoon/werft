import type { ConversationTurnId, TaskProposalId } from "@werft-ai/contracts";
import type { TaskProposalMessages } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { channelIntroductionDedupeKey } from "./channel-introduction-turns.ts";
import { taskProposalDedupeKey } from "./conversation-proposals.ts";
import { lookAroundProposalKey } from "./look-around-posts.ts";

/**
 * What a close says of a proposal with no post sent: a post still waiting
 * goes nowhere once its proposal expired (the outbox's `addressed` rule).
 */
export const TASK_PROPOSAL_NOT_POSTED = "not_posted";

/**
 * A proposal's post as the `slack` role redraws it: an expired one is due
 * to show its words and that it expired, a started one who started it and
 * its session, either with no [Start]. A channel introduction's one post
 * holds up to three proposals of its turn and is redrawn whole, so any of
 * them marks it. The role is woken once the mark commits; Slack itself is
 * the role's to call.
 */
export function createPostgresTaskProposalMessages(
  db: Database,
): TaskProposalMessages {
  const markDue = (proposal: {
    proposalId: TaskProposalId;
    turnId: ConversationTurnId | null;
    agentId: string;
  }) =>
    db.transaction(async (tx) => {
      // A look-around proposal's card is keyed by the proposal, having no turn.
      const keys =
        proposal.turnId === null
          ? [lookAroundProposalKey(proposal.proposalId)]
          : [
              taskProposalDedupeKey(proposal.turnId),
              channelIntroductionDedupeKey(proposal.turnId),
            ];
      const marked = rowsOf<{ id: string }>(
        await tx.execute(sql`
          UPDATE slack_outbox SET settle_state = 'due'
          WHERE dedupe_key IN ${keys}
            AND kind IN ('task_proposal', 'channel_introduction', 'look_around_proposal')
            AND agent_id = ${proposal.agentId}::uuid
            AND status = 'sent' AND slack_ts IS NOT NULL
            AND settle_state IS DISTINCT FROM 'abandoned'
          RETURNING id`),
      );
      if (marked.length === 0) throw new Error(TASK_PROPOSAL_NOT_POSTED);
      await wakeSlack(tx, "outbox");
    });
  return { closeExpired: markDue, closeStarted: markDue };
}
