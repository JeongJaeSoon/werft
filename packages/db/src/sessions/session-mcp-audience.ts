import {
  mcpAccountPlaceOf,
  type WorkspaceMcpAudience,
  type WorkspaceMcpAudienceChannel,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { audienceLimited } from "../agents/index.ts";
import type { SessionMcpPlaceOf } from "../extensions/index.ts";
import { causeOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { agents, sessionShares } from "../schema.ts";
import {
  attemptAskedInside,
  attemptTurnsOf,
  turnsWithNext,
} from "./attempt-requesters.ts";
import type {
  SessionPlaceChannel,
  SessionPlaceParticipation,
} from "./workspace-mcp-egress.ts";

/**
 * Who sees what a session's MCP calls bring back: the Slack channels it
 * answers in now, whatever its share says, else its share. A channel another
 * agent holds has no switch of this one's. A routine's turn is no person's,
 * so what only the session's owner sees is, for it, what the team sees.
 *
 * A web session is the team's, and a direct message or a session its owner
 * alone sees is inside the agent, only while `askedInside`: its share says who
 * reads it, not whose words its turns act on.
 */
export async function sessionMcpAudience(
  db: Database,
  answered: readonly SessionPlaceChannel[],
  input: {
    sessionId: string;
    agentId: string;
    routine: boolean;
    askedInside: () => Promise<boolean>;
  },
): Promise<WorkspaceMcpAudience> {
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
  const insideAgent = await input.askedInside();
  if (personal && !input.routine) return { kind: "personal", insideAgent };
  return { kind: insideAgent ? "team_web" : "wide_web" };
}

export type SessionPlaceNow = Pick<
  SessionPlaceParticipation,
  "channelsAnsweredNow" | "readByMembersOnly"
>;

/**
 * Where the calls of the session's next turn are made, for the tools it is
 * listed: judged as a call in that turn is (`sessionMcpAudience`), with the
 * turns the attempt that takes it has run (`attemptId`, none for a new one).
 * Of a channel's guests it goes by what was last heard, asking Slack nothing;
 * not known is a guest, as for a call.
 */
export function nextTurnMcpPlace(
  db: Database,
  participation: SessionPlaceNow,
  session: { id: string; parentConversationId: string | null },
  attemptId?: string,
): SessionMcpPlaceOf {
  const sessionId = session.id;
  return async (agent) => {
    const turns = await turnsWithNext(
      db,
      sessionId,
      attemptId === undefined
        ? { own: [], counted: [] }
        : await attemptTurnsOf(db, { sessionId, attemptId }),
    );
    const sequence = turns?.own.at(-1)?.sequence;
    const cause =
      sequence === undefined
        ? null
        : await causeOfTurn(db, { sessionId, turn: { sequence } });
    const answered = await participation.channelsAnsweredNow(db, {
      sessionId,
      agentId: agent.agentId,
      parentConversationId: session.parentConversationId,
    });
    const audience = await sessionMcpAudience(db, answered, {
      sessionId,
      agentId: agent.agentId,
      routine: cause?.kind === "routine",
      askedInside: async () =>
        turns !== null &&
        (await attemptAskedInside(db, agent, sessionId, turns)),
    });
    return mcpAccountPlaceOf(audience, async (channel) =>
      (await participation.readByMembersOnly(db, channel))
        ? "absent"
        : "unknown",
    );
  };
}
