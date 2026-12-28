import { and, eq, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { agentDeleted } from "./agent-deletion.ts";

/** What the `/v1/agents/{id}` routes ask of an id before anything else. */
export const agentDoorOf = (db: Database) => ({
  deleted: (workspaceId: string, agentId: string) =>
    agentDeleted(db, workspaceId, agentId),
  assistant: (workspaceId: string, agentId: string) =>
    isAssistant(db, workspaceId, agentId),
});

/**
 * SQL: the agent `agentId` names, none included, is not the assistant. What
 * its sessions reached is the person's own, so no list for others counts it.
 */
export const notOfAssistant = (agentId: SQL | PgColumn): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${agents} own WHERE own.id = ${agentId} AND own.kind = 'assistant')`;

/** Whether this id is the workspace's assistant, deleted or not. */
export async function isAssistant(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  if (!UUID.test(agentId) || !UUID.test(workspaceId)) return false;
  const [row] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId.toLowerCase()),
        eq(agents.workspaceId, workspaceId),
        eq(agents.kind, "assistant"),
      ),
    )
    .limit(1);
  return row !== undefined;
}
