import { eq } from "drizzle-orm";
import { pinnedLimitOf } from "../access-control/index.ts";
import { accountsUsedIn } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, sessions } from "../schema.ts";
import { askedAgainMcpTurn } from "../sessions/index.ts";
import type { McpAccountOwner } from "./connection-wait-rule.ts";
import {
  sessionSlackPlace,
  slackSessionPlaceParticipation,
} from "./session-slack-place.ts";

/** The session as whose accounts its calls use is judged by; null for none. */
export async function mcpCallerSession(db: Database, sessionId: string) {
  const [session] = await db
    .select({
      id: sessions.id,
      releaseId: agentReleases.id,
      agentId: agentReleases.agentId,
      callerLimit: sessions.callerLimit,
      parentConversationId: sessions.parentConversationId,
      createdByUserId: sessions.createdByUserId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (session === undefined) return null;
  const { callerLimit, ...caller } = session;
  const at = { sessionId: caller.id, agentId: caller.agentId };
  const { parentConversationId } = caller;
  const [place, tools] = await Promise.all([
    sessionSlackPlace(db, { ...at, channelId: null }),
    slackSessionPlaceParticipation.tools(db, { ...at, parentConversationId }),
  ]);
  // What Slack has yet to say again is asked as a call is made.
  return tools === "workspace_off" || tools === "channel_off"
    ? null
    : {
        ...caller,
        shared: place === "external" || tools === "shared",
        allowed: pinnedLimitOf(callerLimit)?.mcp_servers ?? null,
      };
}

/**
 * Whose accounts the work asked for in turn `asked` would use, by server, once
 * connected: read as a wait for one is written and as the work goes on, so
 * nobody waits for an account that would do nothing there.
 */
export async function accountsOfWork(
  db: Database,
  of: { sessionId: string; asked: number },
): Promise<ReadonlyMap<string, readonly McpAccountOwner[]>> {
  const session = await mcpCallerSession(db, of.sessionId);
  if (session === null) return new Map();
  return accountsUsedIn(
    db,
    session.releaseId,
    session.allowed,
    askedAgainMcpTurn(db, slackSessionPlaceParticipation, session, of.asked),
  );
}
