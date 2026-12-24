import type { AgentId } from "@werft-ai/contracts";
import {
  type WorkspaceMcpStore,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, asc, eq, like, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { workspaceMcpConnections, workspaceMcpServers } from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import {
  connectionOf,
  heldServer,
  lockedConnection,
  readRecord,
} from "./workspace-mcp-records.ts";
import { stillWriter } from "./workspace-mcp-writer.ts";

// What a workspace MCP server listed to a connection: the workspace's is kept
// on the server, an agent's and a person's on their connection row.

export const toolListWrites = (
  db: Database,
): Pick<WorkspaceMcpStore, "saveTools" | "agentListsUnread"> => ({
  saveTools(input) {
    const ws = input.workspaceId.toLowerCase();
    const { check, subject, generation } = input;
    const ref = workspaceMcpSubjectRef(subject);
    const { tools, skipped, unlistable, incomplete, readAt } = input;
    return db.transaction(async (tx) => {
      if (
        check === null
          ? subject.kind !== "agent"
          : !(await stillWriter(tx, ws, check, subject))
      ) {
        return { outcome: "actor_inactive" as const };
      }
      const server = await heldServer(tx, ws, input.serverId);
      if (server === null) return { outcome: "not_found" as const };
      const connection = await lockedConnection(tx, server.id, ref);
      // Read with a credential since disconnected or replaced: the list
      // is not that connection's to set.
      if (
        connection?.generation !== generation ||
        connection.state !== "active"
      ) {
        return { outcome: "stale" as const };
      }
      if (subject.kind === "workspace") {
        await tx
          .update(workspaceMcpServers)
          .set({
            tools: tools.map(({ name, description }) => ({
              name,
              description,
            })),
            toolsUnlistable: unlistable,
            toolsSkipped: skipped,
            toolsIncomplete: incomplete,
            toolsReadAt: readAt,
            toolsReadOnly: tools
              .filter((tool) => tool.readOnly)
              .map((tool) => tool.name),
            toolsHintsReadAt: readAt,
          })
          .where(eq(workspaceMcpServers.id, server.id));
      } else {
        await tx
          .update(workspaceMcpConnections)
          .set({
            toolList: {
              tools: tools.map(({ name, description, readOnly }) => ({
                name,
                description,
                readOnly,
              })),
              skipped,
              unlistable,
              incomplete,
              generation,
              readAt: readAt.toISOString(),
            },
          })
          .where(connectionOf(server.id, ref));
      }
      const record = await readRecord(tx, ws, server.id, ref);
      if (record === null) throw new Error("the server is not readable");
      return { outcome: "saved" as const, record };
    });
  },

  async agentListsUnread() {
    const rows = await db
      .select({
        workspaceId: workspaceMcpServers.workspaceId,
        serverId: workspaceMcpServers.id,
        subject: workspaceMcpConnections.subject,
      })
      .from(workspaceMcpConnections)
      .innerJoin(
        workspaceMcpServers,
        eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
      )
      .where(
        and(
          like(workspaceMcpConnections.subject, "agent:%"),
          eq(workspaceMcpConnections.state, "active"),
          sql`(${workspaceMcpConnections.toolList}->>'generation')::int IS DISTINCT FROM ${workspaceMcpConnections.generation}`,
          notDeleted(workspaceMcpServers),
        ),
      )
      .orderBy(
        asc(workspaceMcpServers.id),
        asc(workspaceMcpConnections.subject),
      );
    return rows.map(({ subject, ...row }) => ({
      ...row,
      agentId: subject.slice("agent:".length) as AgentId,
    }));
  },
});
