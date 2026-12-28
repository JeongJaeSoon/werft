import { and, eq } from "drizzle-orm";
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
