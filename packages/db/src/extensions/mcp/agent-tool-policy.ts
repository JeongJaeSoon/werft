import {
  type CardToolPolicy,
  MCP_TOOL_PREFIX,
  stricterPermission,
  type ToolPermission,
} from "@werft-ai/contracts";
import {
  agentMcpToolsShown,
  type Principal,
  SessionServiceError,
} from "@werft-ai/platform";
import { createPostgresAgentBuiltinToolsStore } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import { createPostgresAgentWorkspaceMcpStore } from "./agent-workspace-mcp.ts";

type OfAgent = { workspaceId: string; agentId: string };

const listedFor = async (db: Database, of: OfAgent) =>
  (await createPostgresAgentWorkspaceMcpStore(db).list(
    of.workspaceId,
    of.agentId,
  )) ?? [];

const cardName = (server: { name: string }, tool: { name: string }) =>
  `${MCP_TOOL_PREFIX}${server.name}__${tool.name}`;

/**
 * The agent's tool permissions as its card says them (`cardToolPolicySchema`).
 * A tool only the agent's own account is listed is for whoever `manages` it.
 */
export async function agentToolPolicyOf(
  db: Database,
  of: OfAgent & { manages: boolean },
): Promise<CardToolPolicy | null> {
  const builtin = await createPostgresAgentBuiltinToolsStore(db).read(
    of.workspaceId,
    of.agentId,
  );
  if (builtin === null) return null;
  const servers = await listedFor(db, of);
  return {
    per_tool: Object.fromEntries(
      servers.flatMap((server) =>
        agentMcpToolsShown(server.tools, of.manages)
          .filter((tool) => tool.permission !== tool.workspacePermission)
          .map((tool) => [cardName(server, tool), tool.permission]),
      ),
    ),
    builtin,
  };
}

const refused = (
  tool: string,
  reason: "tool_unknown" | "agent_cannot_allow",
) => {
  const field = `card.capabilities.tool_policy.per_tool.${tool}`;
  return new SessionServiceError(
    "BAD_REQUEST",
    `${field}: ${reason}`,
    undefined,
    { field, reason_code: reason },
  );
};

/**
 * A card says nothing of what its writer saw, so one that would let a tool do
 * more than it may now is taken for one read before somebody tightened it.
 */
const looser = (at: string, now: ToolPermission, next: ToolPermission) => {
  const field = `card.capabilities.tool_policy.${at}`;
  return new SessionServiceError(
    "REVISION_CONFLICT",
    `${field}: it is \`${now}\` now, and a card does not loosen it to \`${next}\`; read the agent again, or set it with the agent's tool permissions, which take the value you saw`,
    undefined,
    { field, reason_code: "tool_permission_looser" },
  );
};

/**
 * Sets the agent's tool permissions to what its card says, as its settings
 * screens would, with their receipts, where that is stricter than now: one
 * that is looser refuses the save. Called with the agent row held, which
 * keeps its own values from moving; a refusal throws, and the save with it.
 */
export async function saveAgentToolPolicy(
  tx: Database,
  input: OfAgent & { userId: string; principal: Principal },
  { per_tool: perTool, builtin }: CardToolPolicy,
): Promise<void> {
  if (builtin !== undefined && Object.keys(builtin).length > 0) {
    const store = createPostgresAgentBuiltinToolsStore(tx);
    const now = await store.read(input.workspaceId, input.agentId);
    for (const group of ["shell", "file_edit", "web"] as const) {
      const [held, next] = [now?.[group], builtin[group]];
      if (held === undefined || next === undefined) continue;
      if (stricterPermission(held, next) !== next) {
        throw looser(`builtin.${group}`, held, next);
      }
    }
    const { outcome } = await store.put({
      ...input,
      change: {
        permissions: builtin,
        expected_permissions: Object.fromEntries(
          Object.entries(now ?? {}).filter(([group]) =>
            Object.hasOwn(builtin, group),
          ),
        ),
      },
    });
    if (outcome !== "saved") throw new Error(`built-in tools: ${outcome}`);
  }
  if (perTool === undefined) return;
  const said = new Map(
    Object.entries(perTool).map(([name, value]): [string, ToolPermission] => [
      name,
      value === "deny" ? "block" : value,
    ]),
  );
  const servers = await listedFor(tx, input);
  const known = new Set(
    servers.flatMap((server) =>
      server.tools.map((tool) => cardName(server, tool)),
    ),
  );
  const unknown = [...said.keys()].find((name) => !known.has(name));
  if (unknown !== undefined) throw refused(unknown, "tool_unknown");
  const store = createPostgresAgentWorkspaceMcpStore(tx);
  for (const server of servers) {
    const moved = server.tools.flatMap((tool) => {
      const wanted = said.get(cardName(server, tool));
      const next = wanted ?? tool.workspacePermission;
      if (next === tool.permission) return [];
      if (stricterPermission(tool.workspacePermission, next) !== next) {
        throw refused(cardName(server, tool), "agent_cannot_allow");
      }
      if (stricterPermission(tool.permission, next) !== next) {
        throw looser(
          `per_tool.${cardName(server, tool)}`,
          tool.permission,
          next,
        );
      }
      return [{ name: tool.name, next, now: tool.permission }];
    });
    if (moved.length === 0) continue;
    const { outcome } = await store.putTools({
      ...input,
      serverId: server.serverId,
      permissions: Object.fromEntries(
        moved.map(({ name, next }) => [name, next]),
      ),
      expected: Object.fromEntries(moved.map(({ name, now }) => [name, now])),
    });
    // An owner changed the server since it was read here.
    if (outcome !== "saved") {
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        `The tool permissions of ${server.name} changed during the save; try it again`,
      );
    }
  }
}
