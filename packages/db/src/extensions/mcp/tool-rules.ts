import {
  savedToolWords,
  toolListIsWhole,
  type WorkspaceMcpListedTools,
  type WorkspaceMcpServerStore,
  type WorkspaceMcpToolRules,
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
 * What a save of the server's tool rules comes to: the words it keeps, and
 * its receipt's `result`, null when it changes nothing. `dropped_allows`
 * names the tools whose allow went because the server lists them no more.
 */
export function toolRulesSave(
  server: typeof workspaceMcpServers.$inferSelect,
  connection: typeof workspaceMcpConnections.$inferSelect,
  input: Pick<
    Parameters<WorkspaceMcpServerStore["setToolRules"]>[0],
    "toolDefault" | "choices" | "expected"
  >,
) {
  const listed = new Set(server.tools.map((tool) => tool.name));
  const { stale, words, dropped } = savedToolWords({
    listed,
    whole: toolListIsWhole(server, connection),
    stored: server.toolChoices,
    expected: input.expected.choices,
    next: input.choices,
  });
  if (stale || server.toolDefault !== input.expected.toolDefault) {
    return { outcome: "stale" as const };
  }
  const unknown = Object.keys(input.choices)
    .sort()
    .find((name) => !listed.has(name));
  if (unknown !== undefined) {
    return { outcome: "tool_unknown" as const, tool: unknown };
  }
  const after = { tool_default: input.toolDefault, tool_choices: words };
  const before = {
    tool_default: server.toolDefault,
    tool_choices: Object.fromEntries(
      Object.keys(server.toolChoices)
        .sort()
        .map((name) => [name, server.toolChoices[name]]),
    ),
  };
  return {
    outcome: "saved" as const,
    words,
    result:
      JSON.stringify(before) === JSON.stringify(after)
        ? null
        : {
            server_id: server.id,
            name: server.name,
            before,
            after,
            ...(dropped.length > 0 && { dropped_allows: dropped }),
          },
  };
}

/**
 * The words an imported server keeps once connecting it read its tools, as a
 * save would keep them, and what its receipt says of the allows that went.
 */
export function importedToolWords(
  stored: Readonly<Record<string, string>>,
  listed: WorkspaceMcpListedTools,
) {
  const names = new Set(listed.tools.map((tool) => tool.name));
  const { words, dropped } = savedToolWords({
    listed: names,
    whole: toolListIsWhole(
      { toolsReadAt: listed.readAt, toolsIncomplete: listed.incomplete },
      { state: "active" },
    ),
    stored,
    expected: stored,
    next: Object.fromEntries(
      Object.entries(stored).filter(([name]) => names.has(name)),
    ),
  });
  return {
    toolChoices: words,
    receipt: dropped.length > 0 ? { dropped_allows: dropped } : {},
  };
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
