import {
  AUTO_MODE_ALLOW_RULE_CHANGES_MAX,
  type AutoModeAllowRuleChanges,
  type ReceiptOperation,
} from "@werft-ai/contracts";
import type { WorkerFence } from "@werft-ai/platform";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { agentIdOfRelease, autoModeAllowRulesFor } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { attempts, receipts, sessions } from "../schema.ts";
import { receiptFromRow } from "./receipt-reads.ts";
import { currentAttempt, fenceScope } from "./repository-commands.ts";

/**
 * What owners wrote for auto mode, as it is now, for the agent and workspace
 * of the session the worker runs. None for a worker whose attempt is over.
 */
export async function sessionAutoModeAllowRules(
  db: Database,
  fence: WorkerFence,
): Promise<string[]> {
  const [session] = await db
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .where(
      and(eq(sessions.id, fence.sessionId), currentAttempt(fenceScope(fence))),
    );
  if (!session?.workspaceId || session.agentId === null) return [];
  return autoModeAllowRulesFor(db, {
    workspaceId: session.workspaceId,
    agentId: session.agentId,
  });
}

const CHANGE_OF = {
  add_auto_mode_allow_rule: "added",
  edit_auto_mode_allow_rule: "edited",
  delete_auto_mode_allow_rule: "deleted",
} as const satisfies Partial<Record<ReceiptOperation, string>>;

/** The latest changes to an agent's own allow rules, newest first. */
export async function agentAutoModeAllowRuleChanges(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AutoModeAllowRuleChanges["items"]> {
  const rows = await db
    .select()
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, workspaceId),
        inArray(receipts.operation, Object.keys(CHANGE_OF)),
        sql`${receipts.targetRef} -> 'resource' = ${JSON.stringify({ kind: "agent", id: agentId.toLowerCase() })}::jsonb`,
      ),
    )
    .orderBy(desc(receipts.createdAt), desc(receipts.id))
    .limit(AUTO_MODE_ALLOW_RULE_CHANGES_MAX);
  return rows.map((row) => {
    const { actor, operation, result } = receiptFromRow(row);
    const { text_before, text_after } = result as {
      text_before: string | null;
      text_after: string | null;
    };
    return {
      receipt_id: row.id,
      change: CHANGE_OF[operation as keyof typeof CHANGE_OF],
      text_before,
      text_after,
      changed_by: actor?.actor_user_id as string,
      changed_at: row.createdAt.toISOString(),
    };
  });
}
