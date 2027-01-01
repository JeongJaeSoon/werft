import type { UsingAgent } from "@werft-ai/contracts";
import { and, eq, type SQL } from "drizzle-orm";
import { agentNamedInSession } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

// Which agents use a skill, an MCP server or a repository. Each read joins
// `agents` to its own table, and takes from here who may be told the names.

export const usingAgent = { id: agents.id, name: agents.name };

/** The agents of the workspace whose names the person may see. */
export function agentsNamedTo(
  db: Database,
  workspaceId: string,
  userId: string,
): SQL {
  return and(
    eq(agents.workspaceId, workspaceId),
    notDeleted(agents),
    agentNamedInSession(db, workspaceId, { userId }, agents.id),
  ) as SQL;
}

/** The rows' agents by what they use, in the rows' order. */
export function agentsByUse<Agent extends UsingAgent>(
  rows: readonly { use: string; agent: Agent }[],
): Map<string, Agent[]> {
  const byUse = new Map<string, Agent[]>();
  for (const { use, agent } of rows) {
    const found = byUse.get(use);
    if (found) found.push(agent);
    else byUse.set(use, [agent]);
  }
  return byUse;
}
