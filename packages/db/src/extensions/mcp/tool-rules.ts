import type {
  WorkspaceMcpHeldToolList,
  WorkspaceMcpToolRules,
} from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  agentWorkspaceMcpServerTools,
  type workspaceMcpConnections,
  type workspaceMcpServers,
} from "../../schema.ts";

type RuleColumns = Pick<
  typeof workspaceMcpServers.$inferSelect,
  | "toolDefault"
  | "toolChoices"
  | "toolsReadOnly"
  | "toolsHintsReadAt"
  | "toolsReadAt"
>;

/**
 * The read-only marks, when they were read with the list as it is now: a
 * release that keeps no marks rewrites the list alone, and then every tool
 * counts as one that writes.
 */
export function toolsReadOnlyOf(row: RuleColumns): string[] {
  return row.toolsHintsReadAt !== null &&
    row.toolsReadAt !== null &&
    row.toolsHintsReadAt.getTime() === row.toolsReadAt.getTime()
    ? row.toolsReadOnly
    : [];
}

export function toolRulesOf(row: RuleColumns): WorkspaceMcpToolRules {
  return {
    toolDefault: row.toolDefault,
    readOnly: toolsReadOnlyOf(row),
    choices: row.toolChoices,
  };
}

/**
 * What the server listed to an agent's or a person's connection as it is now.
 * Null when it was read with an earlier one: a release that keeps no such
 * list connects anew and leaves it.
 */
export function heldToolListOf(
  connection: Pick<
    typeof workspaceMcpConnections.$inferSelect,
    "state" | "generation" | "toolList"
  >,
): WorkspaceMcpHeldToolList | null {
  const { state, generation, toolList } = connection;
  return state !== "none" && toolList?.generation === generation
    ? toolList
    : null;
}

/** The tools agent admins blocked for the agent, by server id. */
export async function agentBlockedToolsOf(
  db: Database,
  agentId: string,
  serverIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (serverIds.length === 0) return new Map();
  const rows = await db
    .select({
      serverId: agentWorkspaceMcpServerTools.serverId,
      blocked: agentWorkspaceMcpServerTools.blocked,
    })
    .from(agentWorkspaceMcpServerTools)
    .where(
      and(
        eq(agentWorkspaceMcpServerTools.agentId, agentId),
        inArray(agentWorkspaceMcpServerTools.serverId, [...serverIds]),
      ),
    );
  return new Map(rows.map((row) => [row.serverId, row.blocked]));
}
