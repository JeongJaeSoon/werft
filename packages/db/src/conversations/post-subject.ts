import type { SurfaceOutboxWriter } from "@werft-ai/platform";
import { inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { taskProposals } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

type Post = Parameters<SurfaceOutboxWriter["enqueue"]>[0];

/**
 * Who asked for the turn a post tells of, null for a post of no turn; null in
 * place of it all once that turn, or one of the post's task proposals, was
 * deleted with its conversation's records. Locked: a delete under way is
 * waited for, and a later one sees the post's row.
 */
export async function postSubject(
  tx: Database,
  post: Pick<Post, "conversationTurnId" | "proposalIds">,
): Promise<{ requesterKind: string | null } | null> {
  let requesterKind: string | null = null;
  if (post.conversationTurnId != null) {
    const [turn] = rowsOf<{ requester_kind: string }>(
      await tx.execute(sql`
        SELECT requester_kind FROM conversation_turns
        WHERE id = ${post.conversationTurnId}::uuid FOR KEY SHARE`),
    );
    if (turn === undefined) return null;
    requesterKind = turn.requester_kind;
  }
  const { proposalIds = [] } = post;
  if (proposalIds.length === 0) return { requesterKind };
  const kept = await tx
    .select({ id: taskProposals.id })
    .from(taskProposals)
    .where(inArray(taskProposals.id, [...proposalIds]))
    .orderBy(taskProposals.id)
    .for("key share");
  return kept.length < proposalIds.length ? null : { requesterKind };
}
