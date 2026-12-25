import type {
  WorkspaceMcpAudience,
  WorkspaceMcpAudienceChannel,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { inPublicChannel, insideAgent } from "../access-control/index.ts";
import { audienceLimited } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { shareScopeOf } from "./session-projections.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

type Shown = "personal" | "team_web" | "wide_web";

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
  const shown = await shownTo(db, input);
  if (shown === "wide_web" || !(await input.askedInside())) {
    return { kind: "wide_web" };
  }
  return { kind: input.routine ? "team_web" : shown };
}

/**
 * Whom the session's share shows it to. What work handed on brings back goes
 * where it was handed on from, so that place's audience is this one's too:
 * the team's only when everyone it shows the results to is inside this agent.
 */
async function shownTo(
  db: Database,
  { sessionId, agentId }: { sessionId: string; agentId: string },
): Promise<Shown> {
  const [row] = await db
    .select({
      scope: sql<string>`${shareScopeOf("sessions")}`,
      limited: audienceLimited,
      inPublic: sql<boolean>`${inPublicChannel}`,
      handedBy: sessions.handedByAgentId,
      handedFrom: sessions.handedFromSessionId,
    })
    .from(agents)
    .innerJoin(sessions, eq(sessions.id, sessionId))
    .where(eq(agents.id, agentId))
    .limit(1);
  if (row === undefined) return "wide_web";
  if (row.handedBy !== null && row.handedFrom !== null) {
    const giver = { sessionId: row.handedFrom, agentId: row.handedBy };
    const shown = await shownTo(db, giver);
    return shown === "team_web" &&
      !(await allInside(db, { of: row.handedBy, in: agentId }))
      ? "wide_web"
      : shown;
  }
  if (row.scope === "private") return "personal";
  // One a public channel asked for is read by all who may use the agent,
  // though its answers no longer go there; a conversation that handed work
  // on is a channel's too.
  return row.scope === "workspace" &&
    row.limited &&
    !row.inPublic &&
    row.handedBy === null
    ? "team_web"
    : "wide_web";
}

/** Whether everyone inside the one agent is inside the other. */
async function allInside(
  db: Database,
  agent: { of: string; in: string },
): Promise<boolean> {
  const at = sql`${memberships}.workspace_id`;
  const who = sql`${memberships}.user_id`;
  const [row] = rowsOf<{ all: boolean }>(
    await db.execute(sql`
      SELECT NOT EXISTS (SELECT 1 FROM ${memberships}
        WHERE ${at} = (SELECT a.workspace_id FROM agents a WHERE a.id = ${agent.of}::uuid)
          AND ${insideAgent(db, at, who, sql`${agent.of}::uuid`)}
          AND NOT ${insideAgent(db, at, who, sql`${agent.in}::uuid`)}) AS all`),
  );
  return row?.all === true;
}
