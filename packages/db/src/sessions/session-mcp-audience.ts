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
 * answers in now, whatever its share says, else its share. A channel another
 * agent holds has no switch of this one's. A routine's turn is no person's,
 * so what only the session's owner sees is, for it, what the team sees.
 *
 * A web session is the team's or its owner's alone only while `askedInside`:
 * its share says who reads it, not whose words its turns act on.
 */
export async function sessionMcpAudience(
  db: Database,
  participation: Pick<SessionPlaceParticipation, "channelsAnsweredNow">,
  input: {
    sessionId: string;
    agentId: string;
    parentConversationId: string | null;
    routine: boolean;
    askedInside: () => Promise<boolean>;
  },
): Promise<WorkspaceMcpAudience> {
  const answered = await participation.channelsAnsweredNow(db, input);
  const channels = answered.filter((channel) => channel.surfaceKind !== "dm");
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
  const personal = scope === "private";
  if (!personal && (scope !== "workspace" || !row?.limited)) {
    return { kind: "wide_web" };
  }
  const directMessage = personal && answered.length > 0;
  if (!directMessage && !(await input.askedInside())) {
    return { kind: "wide_web" };
  }
  return { kind: personal && !input.routine ? "personal" : "team_web" };
}
