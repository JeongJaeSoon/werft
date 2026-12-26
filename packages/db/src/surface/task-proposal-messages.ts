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

type ProposalPost = {
  proposalId: TaskProposalId;
  turnId: ConversationTurnId | null;
  agentId: string;
};

/** The outbox rows a proposal's post is in, once sent. */
const sentPostOf = ({ proposalId, turnId, agentId }: ProposalPost) => {
  // A look-around proposal's card is keyed by the proposal, having no turn.
  const keys =
    turnId === null
      ? [lookAroundProposalKey(proposalId)]
      : [taskProposalDedupeKey(turnId), channelIntroductionDedupeKey(turnId)];
  return sql`dedupe_key IN ${keys}
    AND kind IN ('task_proposal', 'channel_introduction', 'look_around_proposal')
    AND agent_id = ${agentId}::uuid
    AND status = 'sent' AND slack_ts IS NOT NULL`;
};

/** The ts of the post a proposal's card is in; null while none was sent. */
export async function taskProposalCardTs(
  db: Database,
  proposal: ProposalPost,
): Promise<string | null> {
  const [post] = rowsOf<{ slack_ts: string }>(
    await db.execute(sql`
      SELECT slack_ts FROM slack_outbox WHERE ${sentPostOf(proposal)}
      ORDER BY slack_ts LIMIT 1`),
  );
  return post?.slack_ts ?? null;
}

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
  const markDue = (proposal: ProposalPost) =>
    db.transaction(async (tx) => {
      const marked = rowsOf<{ id: string }>(
        await tx.execute(sql`
          UPDATE slack_outbox SET settle_state = 'due'
          WHERE ${sentPostOf(proposal)}
            AND settle_state IS DISTINCT FROM 'abandoned'
          RETURNING id`),
      );
      if (marked.length === 0) throw new Error(TASK_PROPOSAL_NOT_POSTED);
      await wakeSlack(tx, "outbox");
    });
  return { closeExpired: markDue, closeStarted: markDue };
}
