import { workspaceMcpStartSchema } from "@werft-ai/contracts";
import {
  judgedWorkspaceMcpTools,
  NO_AGENT_TOOL_RULES,
  type WorkspaceMcpToolRules,
} from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import { isAssistantRelease, releaseMcpOf } from "../agents/index.ts";
import {
  agentToolRulesOf,
  listedTo,
  toolRulesOf,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { workspaceMcpConnections, workspaceMcpServers } from "../schema.ts";
import { userSubjectOf } from "./session-mcp-audience.ts";

/** What of a session says which tools of its servers a person is asked about. */
type AskingSession = {
  agentReleaseId: string | null;
  createdByUserId: string | null;
};

/**
 * Of the tools the session started with, the ones a person is asked about
 * before every call while nothing blocks them, by server id. The assistant's
 * are judged by what its person's own account is listed, where a call would
 * use that. What a call may do is judged again as it is made.
 */
export async function mcpAsksOf(
  db: Database,
  session: AskingSession,
  started: readonly { id: string; name: string; tools: readonly string[] }[],
): Promise<ReadonlyMap<string, string[]>> {
  const { agentReleaseId, createdByUserId } = session;
  if (started.length === 0 || agentReleaseId === null) return new Map();
  const release = await releaseMcpOf(db, agentReleaseId);
  if (release === null) return new Map();
  const ids = started.map(({ id }) => id);
  const assistant = await isAssistantRelease(db, agentReleaseId);
  const agentRules = await agentToolRulesOf(
    db,
    release.agentId,
    ids,
    agentReleaseId,
  );
  const rows = await db
    .select({
      id: workspaceMcpServers.id,
      tools: workspaceMcpServers.tools,
      toolDefault: workspaceMcpServers.toolDefault,
      toolChoices: workspaceMcpServers.toolChoices,
      toolsReadOnly: workspaceMcpServers.toolsReadOnly,
      toolsHintsReadAt: workspaceMcpServers.toolsHintsReadAt,
      toolsReadAt: workspaceMcpServers.toolsReadAt,
      toolsIncomplete: workspaceMcpServers.toolsIncomplete,
      toolsOff: workspaceMcpServers.toolsOff,
    })
    .from(workspaceMcpServers)
    .where(inArray(workspaceMcpServers.id, ids));
  const own =
    assistant && createdByUserId !== null
      ? await db
          .select({
            serverId: workspaceMcpConnections.serverId,
            state: workspaceMcpConnections.state,
            generation: workspaceMcpConnections.generation,
            toolList: workspaceMcpConnections.toolList,
          })
          .from(workspaceMcpConnections)
          .where(
            and(
              inArray(workspaceMcpConnections.serverId, ids),
              eq(
                workspaceMcpConnections.subject,
                userSubjectOf(createdByUserId),
              ),
              eq(workspaceMcpConnections.state, "active"),
            ),
          )
      : [];
  return new Map(
    started.map((server) => {
      const row = rows.find(({ id }) => id === server.id);
      const connection = own.find(({ serverId }) => serverId === server.id);
      const stored =
        row &&
        toolRulesOf(connection === undefined ? row : listedTo(row, connection));
      const rules: WorkspaceMcpToolRules = {
        readOnly: stored?.readOnly ?? [],
        choices: stored?.choices ?? {},
        // Another account may be let what this one is not.
        toolDefault: "allow_all",
        off: [],
      };
      const { asks } = judgedWorkspaceMcpTools(
        server.name,
        server.tools,
        rules,
        { ...(agentRules.get(server.id) ?? NO_AGENT_TOOL_RULES), assistant },
      );
      return [server.id, asks];
    }),
  );
}

/** Whether a person is asked about each call the session makes to `tool`. */
export async function mcpToolAsks(
  db: Database,
  session: AskingSession & { workspaceMcpStart: unknown },
  tool: string,
): Promise<boolean> {
  const started = workspaceMcpStartSchema
    .safeParse(session.workspaceMcpStart)
    .data?.servers.filter(({ tools }) => tools.includes(tool));
  const asks = await mcpAsksOf(db, session, started ?? []);
  return [...asks.values()].some((tools) => tools.includes(tool));
}
