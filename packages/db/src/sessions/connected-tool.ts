import { mcpToolParts } from "@werft-ai/contracts";
import {
  type AskedMcpAccount,
  type StoredConnectedTool,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import { heldToolListOf } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { workspaceMcpConnections, workspaceMcpServers } from "../schema.ts";

const DOES_MAX = 300;

/**
 * What a request keeps of the connected tool it asks about: whose connection,
 * who connected it, and what the server says to that account the tool does.
 */
export async function connectedToolKept(
  db: Database,
  { serverId, subject, mark }: AskedMcpAccount,
  tool: string,
): Promise<StoredConnectedTool> {
  const [row] = await db
    .select({
      tools: workspaceMcpServers.tools,
      connection: workspaceMcpConnections,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
        eq(workspaceMcpConnections.subject, workspaceMcpSubjectRef(subject)),
      ),
    )
    .where(eq(workspaceMcpServers.id, serverId))
    .limit(1);
  const listed =
    subject.kind === "workspace"
      ? row?.tools
      : row?.connection && heldToolListOf(row.connection)?.tools;
  const name = mcpToolParts(tool)?.tool;
  const does = listed
    ?.find((one) => one.name === name)
    ?.description?.split("\n")
    .find((line) => line.trim() !== "")
    ?.trim();
  return {
    owner: subject.kind,
    connector: row?.connection?.connectedByUserId ?? null,
    does: does === undefined ? null : clipped(does),
    mark,
  };
}

const clipped = (line: string): string => {
  const chars = [...line];
  return chars.length > DOES_MAX
    ? `${chars.slice(0, DOES_MAX - 1).join("")}…`
    : line;
};
