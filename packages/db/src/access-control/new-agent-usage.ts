import type { Database } from "../queries.ts";
import { agentUsage } from "../schema.ts";

/**
 * Who may use an agent just made: its whole workspace, unless `scope` says
 * otherwise.
 */
export async function insertAgentUsage(
  tx: Database,
  usage: Pick<
    typeof agentUsage.$inferInsert,
    "agentId" | "workspaceId" | "scope" | "updatedBy"
  >,
): Promise<void> {
  await tx.insert(agentUsage).values(usage);
}
