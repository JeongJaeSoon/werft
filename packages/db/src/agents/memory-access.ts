import type { MemoryAccess, WorkspaceRole } from "@werft-ai/contracts";
import {
  aboveMemoryCeiling,
  type Principal,
  type SetAgentMemoryAccessResult,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { memoryCeilingOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockAgentToChange } from "./agents.ts";

/** An agent's own memory setting, for an agent id column or value; null when no agent has it. */
export const agentMemoryAccessOf = (agentId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT a.memory_access FROM ${agents} a WHERE a.id = ${agentId})`;

/**
 * What every memory access judgment starts from, as two select columns:
 * `agent_access` (null when no agent has the id) and `ceiling`.
 */
export const memoryLevelsOf = (
  agentId: SQL | unknown,
  workspaceId: SQL | unknown,
) =>
  sql`${agentMemoryAccessOf(agentId)} AS agent_access, ${memoryCeilingOf(workspaceId)} AS ceiling`;

/** A live agent's setting beside its workspace's ceiling; null when the workspace has no such agent. */
export async function agentMemoryAccessIn(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<{ memoryAccess: MemoryAccess; ceiling: MemoryAccess } | null> {
  const [row] = await db
    .select({
      memoryAccess: agents.memoryAccess,
      ceiling: memoryCeilingOf(agents.workspaceId),
    })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        eq(agents.id, agentId),
        notDeleted(agents),
      ),
    )
    .limit(1);
  return row
    ? {
        memoryAccess: row.memoryAccess as MemoryAccess,
        ceiling: row.ceiling as MemoryAccess,
      }
    : null;
}

/**
 * Saves an agent's memory setting under its row's lock, the acting person's
 * right read again first; a value above the workspace's ceiling is refused,
 * the one already stored included. A change writes its receipt with it.
 */
export function setAgentMemoryAccess(
  db: Database,
  input: {
    workspaceId: string;
    agentId: string;
    access: MemoryAccess;
    principal: Principal;
    managerRoles: readonly WorkspaceRole[];
  },
): Promise<SetAgentMemoryAccessResult> {
  return db.transaction(async (tx) => {
    const locked = await lockAgentToChange(tx, input, input.agentId);
    if ("outcome" in locked) return locked;
    const agentId = locked.agent.id;
    const [row] = await tx
      .select({
        before: agents.memoryAccess,
        ceiling: memoryCeilingOf(input.workspaceId),
      })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (!row) return { outcome: "not_found" as const };
    const ceiling = row.ceiling as MemoryAccess;
    if (aboveMemoryCeiling(input.access, ceiling)) {
      return { outcome: "above_ceiling" as const, ceiling };
    }
    if (row.before === input.access) {
      return { outcome: "saved" as const, receiptId: null };
    }
    await tx
      .update(agents)
      .set({ memoryAccess: input.access })
      .where(eq(agents.id, agentId));
    const receiptId = await writeSucceededReceipt(tx, input.principal, {
      operation: "set_agent_memory_access",
      resource: { kind: "agent", id: agentId },
      workspaceId: input.workspaceId,
      result: {
        memory_access_before: row.before,
        memory_access_after: input.access,
      },
    });
    return { outcome: "saved" as const, receiptId };
  });
}
