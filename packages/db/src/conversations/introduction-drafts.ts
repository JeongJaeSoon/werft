import type {
  ConversationDecision,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { ChannelIntroductionDraft } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/**
 * Writes the tasks an introduction's turn offered on its row, in the
 * transaction that records the turn's decision.
 */
export async function recordIntroductionDrafts(
  tx: Database,
  turnId: ConversationTurnId,
  proposals: Extract<ConversationDecision, { tool: "introduce" }>["proposals"],
): Promise<void> {
  const drafts: ChannelIntroductionDraft[] = proposals.map((proposal) => ({
    title: proposal.title,
    goal: proposal.goal,
    doneWhen: proposal.done_when,
    repository: proposal.repository ?? null,
  }));
  await tx.execute(sql`
    UPDATE channel_introductions SET drafts = ${JSON.stringify(drafts)}::jsonb
    WHERE turn_id = ${turnId}::uuid`);
}
