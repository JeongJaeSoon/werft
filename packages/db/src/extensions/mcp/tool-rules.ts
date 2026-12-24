import type {
  WorkspaceMcpHeldToolList,
  WorkspaceMcpToolRules,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  agentWorkspaceMcpServerTools,
  workspaceMcpConnections,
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

type ListColumns = RuleColumns &
  Pick<typeof workspaceMcpServers.$inferSelect, "tools" | "toolsIncomplete">;

/**
 * The server's row with the tools it lists to an agent's or a person's
 * connection in place of the workspace's, under the same rules. No tool while
 * that list has not been read with the connection as it is now.
 */
export function listedTo<Row extends ListColumns>(
  row: Row,
  connection: Parameters<typeof heldToolListOf>[0],
): Row {
  const list = heldToolListOf(connection);
  const readAt = list === null ? null : new Date(list.readAt);
  return {
    ...row,
    tools: list?.tools ?? [],
    toolsReadOnly: (list?.tools ?? []).flatMap((tool) =>
      tool.readOnly ? [tool.name] : [],
    ),
    toolsHintsReadAt: readAt,
    toolsReadAt: readAt,
    toolsIncomplete: list?.incomplete ?? null,
  };
}

/**
 * The tools each server lists to agents' own connections (`agentSubject`'s
 * alone when given) and not to the workspace's, by server id. One is marked
 * read-only when every connection it is listed to marks it.
 */
export async function agentOnlyToolsOf(
  db: Database,
  servers: readonly { id: string; tools: readonly { name: string }[] }[],
  agentSubject?: string,
): Promise<Map<string, WorkspaceMcpHeldToolList["tools"]>> {
  const { serverId, subject, state, generation, toolList } =
    workspaceMcpConnections;
  const connections =
    servers.length === 0
      ? []
      : await db
          .select({ serverId, state, generation, toolList })
          .from(workspaceMcpConnections)
          .where(
            and(
              inArray(
                serverId,
                servers.map((server) => server.id),
              ),
              agentSubject === undefined
                ? like(subject, "agent:%")
                : eq(subject, agentSubject),
            ),
          )
          .orderBy(asc(subject));
  return new Map(
    servers.map((server) => {
      const shared = new Set(server.tools.map(({ name }) => name));
      const own = new Map<string, WorkspaceMcpHeldToolList["tools"][number]>();
      for (const connection of connections) {
        if (connection.serverId !== server.id) continue;
        for (const tool of heldToolListOf(connection)?.tools ?? []) {
          if (shared.has(tool.name)) continue;
          const seen = own.get(tool.name) ?? tool;
          own.set(tool.name, {
            ...seen,
            readOnly: seen.readOnly && tool.readOnly,
          });
        }
      }
      return [server.id, [...own.values()]];
    }),
  );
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
