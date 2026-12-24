import type {
  WorkspaceMcpAudience,
  WorkspaceMcpAudienceChannel,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { inPublicChannel } from "../access-control/index.ts";
import { audienceLimited } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agents, sessionShares, sessions } from "../schema.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

/**
 * Who sees what a session's MCP calls bring back: the Slack channels it
 * answers in now, whatever its share says, else its share. A channel another
 * agent holds has no switch of this one's. A routine's turn is no person's,
 * so what only the session's owner sees is, for it, what the team sees.
 *
 * A direct message's or a web session is the team's or its owner's alone only
 * while `askedInside`: its share says who reads it, not whose words its turns
 * act on.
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
    .select({
      scope: sessionShares.scope,
      limited: audienceLimited,
      inPublic: sql<boolean>`${inPublicChannel}`,
    })
    .from(agents)
    .innerJoin(sessions, eq(sessions.id, input.sessionId))
    .leftJoin(sessionShares, eq(sessionShares.sessionId, sessions.id))
    .where(eq(agents.id, input.agentId))
    .limit(1);
  // No share row is the workspace's, as `session_shares` says.
  const scope = row?.scope ?? "workspace";
  const personal = scope === "private";
  // One a public channel asked for is read by all who may use the agent,
  // though its answers no longer go there.
  if (!personal && (scope !== "workspace" || !row?.limited || row.inPublic)) {
    return { kind: "wide_web" };
  }
  if (!(await input.askedInside())) return { kind: "wide_web" };
  return { kind: personal && !input.routine ? "personal" : "team_web" };
}
