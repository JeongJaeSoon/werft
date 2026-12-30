import type { McpRefusal } from "@werft-ai/contracts";
import {
  type McpRefusedResult,
  mcpRefusalTold,
  mcpRefusedForAccount,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { takesOwnAccount } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { workspaceMcpServers } from "../schema.ts";
import { noteAccountNeed } from "./account-needs.ts";
import { tellAsker } from "./asker-notices.ts";

type RefusedCall = {
  sessionId: string;
  turn: number;
  result: McpRefusedResult;
};

/**
 * Tells the person who asked for the turn, and nobody else, of a tool call an
 * MCP server did not take: once per server and reason in the turn. Returns
 * what they are told, for the call's receipt, which they read it from on the
 * web. In a channel's thread one their own account might do is asked about
 * by its card instead.
 */
export function tellMcpRefusal(
  db: Database,
  refused: RefusedCall,
): Promise<McpRefusal | null> {
  const { sessionId, turn, result } = refused;
  return db.transaction(async (tx) => {
    const serverId =
      "workspace_server_id" in result ? result.workspace_server_id : null;
    const [server] =
      serverId === null
        ? []
        : await tx
            .select()
            .from(workspaceMcpServers)
            .where(eq(workspaceMcpServers.id, serverId));
    const told = mcpRefusalTold(
      result,
      server !== undefined && takesOwnAccount(server),
    );
    if (told === null) return null;
    if (
      serverId !== null &&
      mcpRefusedForAccount(result) &&
      (await noteAccountNeed(tx, { sessionId, turn, serverId }))
    ) {
      return null;
    }
    await tellAsker(tx, { sessionId, turn, told, serverId });
    return told;
  });
}
