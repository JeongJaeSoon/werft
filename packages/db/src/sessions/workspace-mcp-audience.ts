import type {
  WorkspaceMcpAudience,
  WorkspaceMcpAudienceChannel,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { audienceLimited } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agents, sessionShares } from "../schema.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

/**
 * Who sees what a session's MCP calls bring back: the Slack channels it
 * answers in, whatever its share says, else its share. A channel another
 * agent holds has no switch of this one's. A routine's turn is no person's,
 * so what only the session's owner sees is, for it, what the team sees.
 */
export async function sessionMcpAudience(
  db: Database,
  participation: Pick<SessionPlaceParticipation, "channels">,
  input: {
    sessionId: string;
    agentId: string;
    parentConversationId: string | null;
    routine: boolean;
  },
): Promise<WorkspaceMcpAudience> {
  const channels = (await participation.channels(db, input)).filter(
    (channel) => channel.surfaceKind !== "dm",
  );
  if (channels.length > 0) {
    return {
      kind: "channels",
      routine: input.routine,
      channels: channels.map(
        (channel): WorkspaceMcpAudienceChannel => ({
          installationId: channel.installationId,
          channelId: channel.channelId,
          agentAccount:
            channel.agentId === input.agentId ? channel.agentAccount : "off",
        }),
      ),
    };
  }
  const [row] = await db
    .select({ scope: sessionShares.scope, limited: audienceLimited })
    .from(agents)
    .leftJoin(sessionShares, eq(sessionShares.sessionId, input.sessionId))
    .where(eq(agents.id, input.agentId))
    .limit(1);
  // No share row is the workspace's, as `session_shares` says.
  const scope = row?.scope ?? "workspace";
  if (scope === "private") {
    return { kind: input.routine ? "team_web" : "personal" };
  }
  return {
    kind: scope === "workspace" && row?.limited ? "team_web" : "wide_web",
  };
}
