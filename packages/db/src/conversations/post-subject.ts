import type { SurfaceOutboxWriter } from "@werft-ai/platform";
import { inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { taskProposals } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

type Post = Parameters<SurfaceOutboxWriter["enqueue"]>[0];

/**
 * Whether what a post tells of was deleted with its conversation's records:
 * its turn, or one of its task proposals. Locked: a delete under way is
 * waited for, and a later one sees the post's row.
 */
export async function postSubjectGone(
  tx: Database,
  post: Pick<Post, "conversationTurnId" | "proposalIds">,
): Promise<boolean> {
  if (
    post.conversationTurnId != null &&
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_turns
        WHERE id = ${post.conversationTurnId}::uuid FOR KEY SHARE`),
    ).length === 0
  ) {
    return true;
  }
  const { proposalIds = [] } = post;
  if (proposalIds.length === 0) return false;
  const kept = await tx
    .select({ id: taskProposals.id })
    .from(taskProposals)
    .where(inArray(taskProposals.id, [...proposalIds]))
    .orderBy(taskProposals.id)
    .for("key share");
  return kept.length < proposalIds.length;
}
