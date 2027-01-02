import {
  MCP_TOOL_PREFIX,
  type McpToolsUnread,
  mcpPartsOf,
  OPTIONAL_MCP_PARTS,
  type ToolPermission,
} from "@werft-ai/contracts";
import {
  type AgentMcpToolRules,
  type McpToolMarks,
  mcpToolsOffFor,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  savedToolWords,
  type ToolPermissionsChange,
  toolListIsWhole,
  toolPermissionsRefusal,
  unreadMcpTools,
  type WorkspaceMcpHeldToolList,
  type WorkspaceMcpListedTools,
  type WorkspaceMcpToolRules,
  workspaceMcpToolPermission,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { releaseDeniesIn, releaseToolsOf } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentMcpServerSettings,
  agents,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";

type RuleColumns = Pick<
  typeof workspaceMcpServers.$inferSelect,
  | "toolDefault"
  | "toolChoices"
  | "toolsReadOnly"
  | "toolsHintsReadAt"
  | "toolsReadAt"
  | "toolsOff"
>;

const marksHold = (row: RuleColumns) =>
  row.toolsHintsReadAt !== null &&
  row.toolsReadAt !== null &&
  row.toolsHintsReadAt.getTime() === row.toolsReadAt.getTime();

/**
 * The read-only marks, when they were read with the list as it is now: a
 * release that keeps no marks rewrites the list alone, and then every tool
 * counts as one that writes.
 */
export function toolsReadOnlyOf(row: RuleColumns): string[] {
  return marksHold(row) ? row.toolsReadOnly : [];
}

/** The workspace's list, by tool, as `mcpToolListChanges` compares it. */
export function serverToolMarks(row: ListColumns): McpToolMarks {
  const readOnly = marksHold(row) ? new Set(row.toolsReadOnly) : null;
  return new Map(
    row.tools.map(({ name }) => [name, readOnly?.has(name) ?? null]),
  );
}

export const listToolMarks = (
  list: Pick<WorkspaceMcpHeldToolList, "tools">,
): McpToolMarks =>
  new Map(list.tools.map(({ name, readOnly }) => [name, readOnly]));

export function toolRulesOf(row: RuleColumns): WorkspaceMcpToolRules {
  return {
    toolDefault: row.toolDefault,
    readOnly: toolsReadOnlyOf(row),
    choices: row.toolChoices,
    off: Object.keys(row.toolsOff),
  };
}

/** Whether the workspace's rules let through a tool of someone's own list. */
export const ownToolAllowed = (
  row: RuleColumns,
  { name, readOnly }: { name: string; readOnly: boolean },
): boolean =>
  workspaceMcpToolPermission(
    { ...toolRulesOf(row), readOnly: readOnly ? [name] : [] },
    name,
  ).value !== "block";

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

/**
 * The list last read for the connection, with this credential or an earlier
 * one, while every account since was of those who have it now: an agent's goes
 * with its managing team. What another's list names is compared with and never
 * told, so whatever is said of a list before goes by this.
 */
export function ownToolListOf({
  state,
  generation,
  toolList,
}: Parameters<typeof heldToolListOf>[0]): WorkspaceMcpHeldToolList | null {
  if (toolList === null) return null;
  // An earlier release marks nothing: its one write since put a credential
  // in the place of another.
  const replaced = state !== "none" && toolList.generation >= generation - 1;
  return toolList.kept === generation || replaced ? toolList : null;
}

/** The list of a disconnected account that still shows; null for none. */
export const keptToolListOf = (
  connection: Parameters<typeof heldToolListOf>[0],
): WorkspaceMcpHeldToolList | null =>
  connection.state === "none" ? ownToolListOf(connection) : null;

type ListColumns = RuleColumns &
  Pick<typeof workspaceMcpServers.$inferSelect, "tools" | "toolsIncomplete">;

/**
 * The list last read for a connection's subject, with whatever credential it
 * had then; null when none was read, or not to its end.
 */
export function wholeListOf(
  server: ListColumns,
  connection: Pick<
    typeof workspaceMcpConnections.$inferSelect,
    "subject" | "toolList"
  >,
): McpToolMarks | null {
  if (connection.subject === SUBJECT) {
    return server.toolsReadAt === null || server.toolsIncomplete !== null
      ? null
      : serverToolMarks(server);
  }
  const list = connection.toolList;
  return list === null || list.incomplete !== null ? null : listToolMarks(list);
}

/** `unreadMcpTools` for a connection as it is now. */
export function unreadToolsOf(
  server: ListColumns & { url: string },
  connection: typeof workspaceMcpConnections.$inferSelect,
): McpToolsUnread | null {
  const { seenTools, generation, state, subject } = connection;
  if (state === "none" || seenTools?.generation !== generation) return null;
  const readWithIt = subject === SUBJECT || heldToolListOf(connection) !== null;
  const held = readWithIt ? wholeListOf(server, connection) : null;
  return unreadMcpTools(
    held,
    seenTools,
    // One the account never had keeps no tool of the others from being gone.
    Object.keys(mcpPartsOf(server.url)).filter(
      (part) =>
        Object.hasOwn(seenTools.parts, part) ||
        (OPTIONAL_MCP_PARTS[part]?.some((name) => held?.has(name)) ?? true),
    ),
  );
}

/**
 * The server's row with the tools it lists to an agent's or a person's
 * connection in place of the workspace's, under the same rules, with a
 * person's own that are off. No tool while that list has not been read with
 * the connection as it is now.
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
    toolsOff: mcpToolsOffFor(row.toolsOff, list),
  };
}

/**
 * The tools each server lists to agents' own connections (`agentSubject`'s
 * alone when given) and not to the workspace's, by server id. One is marked
 * read-only when every connection it is listed to marks it. `whole` when each
 * of those connections stands and its list was read to the end. `on` is what
 * is on for `agentSubject` though off for others. `now` is every tool a
 * connection that is active is listed, none while its list is still to be
 * read; `inUse` is false where there is none but one that was disconnected.
 */
export async function agentOnlyToolsOf(
  db: Database,
  servers: readonly { id: string; tools: readonly { name: string }[] }[],
  agentSubject?: string,
): Promise<
  Map<
    string,
    {
      tools: WorkspaceMcpHeldToolList["tools"];
      whole: boolean;
      on: readonly string[];
      now: ReadonlySet<string>;
      inUse: boolean;
    }
  >
> {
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
      let whole = true;
      let on: readonly string[] = [];
      const now = new Set<string>();
      let inUse = false;
      for (const connection of connections) {
        if (connection.serverId !== server.id) continue;
        const active = connection.state === "active";
        const gone = connection.state === "none";
        const list = gone
          ? keptToolListOf(connection)
          : heldToolListOf(connection);
        if (!gone) {
          inUse = true;
          if (agentSubject !== undefined) on = list?.on ?? [];
          whole &&= active && list?.incomplete === null;
        }
        for (const tool of list?.tools ?? []) {
          if (active) now.add(tool.name);
          if (shared.has(tool.name)) continue;
          const seen = own.get(tool.name) ?? tool;
          own.set(tool.name, {
            ...seen,
            readOnly: seen.readOnly && tool.readOnly,
          });
        }
      }
      const tools = [...own.values()];
      return [server.id, { tools, whole, on, now, inUse }];
    }),
  );
}

/** What each named tool has for the workspace, `readOnly` marking its own. */
export const workspacePermissionOf = (
  server: RuleColumns,
  ownTools: WorkspaceMcpHeldToolList["tools"],
): ((tool: string) => ToolPermission) => {
  const rules = toolRulesOf(server);
  const readOnly = [
    ...rules.readOnly,
    ...ownTools.flatMap((tool) => (tool.readOnly ? [tool.name] : [])),
  ];
  return (tool) =>
    workspaceMcpToolPermission({ ...rules, readOnly }, tool).value;
};

/**
 * What a save of the server's tool permissions comes to: the words it keeps,
 * the tools still off, which are those it does not name, and its receipt's
 * `result`, null when it changes nothing. `dropped_allows` names the tools
 * whose word went because the server lists them no more, to the workspace's
 * connection or to an agent's own.
 */
export async function toolPermissionsSave(
  tx: Database,
  server: typeof workspaceMcpServers.$inferSelect,
  connection: typeof workspaceMcpConnections.$inferSelect,
  input: ToolPermissionsChange,
) {
  const agents = (await agentOnlyToolsOf(tx, [server])).get(server.id);
  // One that is off may be in a list no owner sees, and still take a word.
  const listed = new Set([
    ...[...server.tools, ...(agents?.tools ?? [])].map((tool) => tool.name),
    ...Object.keys(server.toolsOff),
  ]);
  const now = workspacePermissionOf(server, agents?.tools ?? []);
  const refusal = toolPermissionsRefusal(input, listed, now);
  if (refusal !== null) return refusal;
  const { words, dropped } = savedToolWords({
    listed,
    whole: toolListIsWhole(server, connection) && agents?.whole === true,
    stored: server.toolChoices,
    next: input.permissions,
  });
  const names = Object.keys(input.permissions).sort();
  const off = Object.fromEntries(
    Object.entries(server.toolsOff).filter(([name]) => !names.includes(name)),
  );
  const unchanged =
    dropped.length === 0 &&
    names.every(
      (name) =>
        !Object.hasOwn(server.toolsOff, name) &&
        Object.hasOwn(server.toolChoices, name) &&
        server.toolChoices[name] === input.permissions[name],
    );
  return {
    outcome: "saved" as const,
    words,
    off,
    result: unchanged
      ? null
      : {
          server_id: server.id,
          name: server.name,
          before: Object.fromEntries(names.map((name) => [name, now(name)])),
          after: Object.fromEntries(
            names.map((name) => [name, input.permissions[name]]),
          ),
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
  const { words, dropped } = savedToolWords({
    listed: new Set(listed.tools.map((tool) => tool.name)),
    whole: toolListIsWhole(
      { toolsReadAt: listed.readAt, toolsIncomplete: listed.incomplete },
      { state: "active" },
    ),
    stored,
    next: {},
  });
  return {
    toolChoices: words,
    receipt: dropped.length > 0 ? { dropped_allows: dropped } : {},
  };
}

/**
 * `releaseDeniesHeld`: what the row's column of that name becomes once the
 * row holds these rules; unset where they are the row's already.
 */
type HeldToolRules = AgentMcpToolRules & { releaseDeniesHeld?: string[] };

/**
 * What makes the agent's tools stricter, by server id: what its managers
 * chose, and what a release it runs on, ran on before, or `releaseId` denies
 * by itself while the agent's row does not hold that release's denies yet.
 */
export async function agentToolRulesOf(
  db: Database,
  agentId: string,
  serverIds: readonly string[],
  releaseId?: string,
): Promise<Map<string, HeldToolRules>> {
  if (serverIds.length === 0) return new Map();
  const read = await db
    .select({
      own: {
        serverId: agentMcpServerSettings.serverId,
        blocked: agentMcpServerSettings.blockedTools,
        asks: agentMcpServerSettings.askTools,
        only: agentMcpServerSettings.onlyTools,
        held: agentMcpServerSettings.releaseDeniesHeld,
      },
      releases: releaseToolsOf(releaseId),
    })
    .from(agents)
    .leftJoin(
      agentMcpServerSettings,
      and(
        eq(agentMcpServerSettings.agentId, agents.id),
        inArray(agentMcpServerSettings.serverId, [...serverIds]),
      ),
    )
    .where(eq(agents.id, agentId));
  const rows = read.flatMap(({ own }) => own ?? []);
  const rules = new Map<string, HeldToolRules>(
    rows.map(({ serverId, blocked, asks, only }) => [
      serverId,
      { blocked, asks, ...(only && { only }) },
    ]),
  );
  const releases = releaseDeniesIn(read[0]?.releases);
  if (releases.length === 0) return rules;
  const servers = await db
    .select({ id: workspaceMcpServers.id, name: workspaceMcpServers.name })
    .from(workspaceMcpServers)
    .where(inArray(workspaceMcpServers.id, [...serverIds]));
  for (const { id, name } of servers) {
    const prefix = `${MCP_TOOL_PREFIX}${name}__`;
    const held = rows.find(({ serverId }) => serverId === id)?.held ?? [];
    const counted = releases
      .filter((release) => !held.includes(release.releaseId))
      .map((release) => ({
        releaseId: release.releaseId,
        tools: release.deny.flatMap((tool) =>
          tool.startsWith(prefix) && tool.length > prefix.length
            ? [tool.slice(prefix.length)]
            : [],
        ),
      }))
      .filter(({ tools }) => tools.length > 0);
    if (counted.length === 0) continue;
    const denied = new Set(counted.flatMap(({ tools }) => tools));
    const own = rules.get(id);
    rules.set(id, {
      ...own,
      blocked: [
        ...new Set([
          ...(own?.blocked ?? []),
          ...[...denied].filter((tool) => tool !== "*"),
        ]),
      ],
      asks: (own?.asks ?? []).filter((tool) => !denied.has(tool)),
      ...(denied.has("*") ? { only: [] } : {}),
      releaseDeniesHeld: [
        ...held,
        ...counted.map((release) => release.releaseId),
      ],
    });
  }
  return rules;
}
