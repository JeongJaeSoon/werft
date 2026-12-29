import type { AgentGitHubPushBlock } from "@werft-ai/contracts";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { receipts } from "../schema.ts";

/** The push columns of a settings row, as a receipt of its change holds them. */
type PushValues = { push_attached?: unknown; push_approval?: unknown };

function heldBy(values: PushValues): "deny" | "approval" | "allow" {
  if (values.push_attached === "deny") return "deny";
  return values.push_attached === "ask" || values.push_approval === true
    ? "approval"
    : "allow";
}

/**
 * How the `deny` an agent's settings row holds came to be, by the last change
 * that did not find it there; null where that does not tell. It names no one:
 * whoever reads the settings reads this.
 */
export async function pushBlockReason(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentGitHubPushBlock | null> {
  const pushOf = (side: "before" | "after") =>
    sql`${receipts.result} -> ${side}::text ->> 'push_attached'`;
  const [last] = await db
    .select({
      change: sql<unknown>`${receipts.result} ->> 'change'`,
      before: sql<PushValues | null>`${receipts.result} -> 'before'`,
      after: sql<PushValues>`${receipts.result} -> 'after'`,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, workspaceId),
        eq(receipts.operation, "set_agent_github"),
        sql`${receipts.targetRef} -> 'resource' = ${JSON.stringify({ kind: "agent", id: agentId.toLowerCase() })}::jsonb`,
        sql`${receipts.result} -> 'after' IS NOT NULL`,
        sql`(${pushOf("before")} IS DISTINCT FROM 'deny' OR ${pushOf("after")} IS DISTINCT FROM 'deny')`,
      ),
    )
    .orderBy(desc(receipts.createdAt), desc(receipts.id))
    .limit(1);
  if (last === undefined) return null;
  const before = last.before === null ? null : heldBy(last.before);
  const after = heldBy(last.after);
  // An upgrade turned the approval into a block, with no receipt.
  if (after === "approval") return "approval_retired";
  if (after === "allow") return null;
  if (last.change === "settings") {
    // A save writes a retired approval as `deny` too, so only one that found
    // pushes allowed is a person's choice for sure.
    return before === "allow" ? "set_to_deny" : null;
  }
  // The other changes carry no push choice: they keep what they found.
  return before === "allow" ? null : "approval_retired";
}
