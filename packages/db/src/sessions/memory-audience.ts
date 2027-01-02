import {
  type ConversationKind,
  SESSION_SHARE_SCOPE_VALUES,
  type SessionShareScope,
} from "@werft-ai/contracts";
import type { MemoryAudience } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  behindPrivateChannel,
  insideAgent,
  openedToTeam,
  openToWorkspace,
  readScope,
  teamTalkOpen,
} from "../access-control/index.ts";
import { isAssistant } from "../agents/index.ts";
import type { MemoryReaders, SlackAudience } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanupHid } from "./cleanup-hidden.ts";

type Agent = { workspaceId: string; agentId: string };

const UNKNOWN: MemoryAudience = { kind: "unknown" };

const scopeOf = (stored: string): SessionShareScope | "unknown" =>
  SESSION_SHARE_SCOPE_VALUES.find((scope) => scope === stored) ?? "unknown";

/**
 * The live team that manages the agent now, with whether `userId` is inside
 * the agent.
 */
async function managingTeamOf(
  db: Database,
  agent: Agent,
  userId: string | null,
): Promise<{ id: string | null; inside: boolean }> {
  const [row] = rowsOf<{ id: string | null; inside: boolean }>(
    await db.execute(sql`
      SELECT (SELECT t.id FROM agents a
          JOIN member_teams t ON t.id = a.managing_team_id
            AND t.archived_at IS NULL
          WHERE a.id = ${agent.agentId}) AS id,
        ${
          userId === null
            ? sql`false`
            : insideAgent(
                db,
                sql`${agent.workspaceId}::uuid`,
                sql`${userId}::uuid`,
                sql`${agent.agentId}::uuid`,
              )
        } AS inside`),
  );
  return { id: row?.id ?? null, inside: row?.inside === true };
}

async function personAudience(
  db: Database,
  agent: Agent,
  userId: string | null,
): Promise<MemoryAudience> {
  if (userId === null) return UNKNOWN;
  if (await isAssistant(db, agent.workspaceId, agent.agentId)) {
    return { kind: "assistant", userId };
  }
  const team = await managingTeamOf(db, agent, userId);
  return { kind: "person", userId, teamId: team.inside ? team.id : null };
}

/** The Slack side's audiences, a DM as its person's. */
const withPerson = (
  slack: readonly SlackAudience[],
  person: MemoryAudience,
): MemoryAudience[] =>
  slack.map((audience) => (audience.kind === "dm" ? person : audience));

/**
 * Everyone who reads what the session answers, place by place: whoever its
 * door and its share let see it, and whoever is in the Slack channels it
 * answers, or ever answered, in. Read as every read of the session is judged
 * (`sessionVisibleTo`), not from what its share is called: a session shared
 * with the workspace is most often the managing team's alone. Of one whose
 * content is cleaned up nobody is known: its share went with it.
 */
export async function sessionAudiences(
  db: Database,
  session: typeof sessions.$inferSelect,
  agent: Agent,
  readers: MemoryReaders,
): Promise<{
  audiences: MemoryAudience[];
  /** Those in Slack, who may not all open the session. */
  inSlack: MemoryAudience[];
  personUserId: string | null;
}> {
  const [row] = rowsOf<{
    scope: string;
    behind: boolean;
    parent_kind: ConversationKind | null;
    parent_team: string | null;
    parent_channel: string | null;
    person_user_id: string | null;
    open: boolean;
    cleaned_up: boolean;
    posts: boolean;
  }>(
    await db.execute(sql`
      SELECT ${readScope(sql`${sessions}`)} AS scope,
        ${behindPrivateChannel} AS behind,
        parent.kind AS parent_kind, parent.team_id AS parent_team,
        parent.channel_id AS parent_channel, parent.person_user_id,
        ${openToWorkspace} AS open,
        ${sessionCleanupHid(sessions.id)} AS cleaned_up,
        EXISTS (SELECT 1 FROM session_own_work w
          WHERE w.session_id = sessions.id) AS posts
      FROM ${sessions}
      LEFT JOIN conversations parent
        ON parent.id = sessions.parent_conversation_id
      WHERE sessions.id = ${session.id}`),
  );
  const personUserId =
    row?.parent_kind === "dm" ? row.person_user_id : session.createdByUserId;
  if (row === undefined || row.cleaned_up) {
    return { audiences: [UNKNOWN], inSlack: [UNKNOWN], personUserId };
  }
  const person = () => personAudience(db, agent, personUserId);
  const slack = withPerson(
    await readers.audiences(db, {
      sessionId: session.id,
      agentId: agent.agentId,
      parentConversationId: session.parentConversationId,
    }),
    await person(),
  );
  // Its door holds everyone else out, whatever its share says.
  if (row.parent_kind === "dm") {
    return {
      audiences: [await person(), ...slack],
      inSlack: slack,
      personUserId,
    };
  }
  const web = await sharedAudience(scopeOf(row.scope));
  return {
    audiences: [
      ...(web === null ? [] : [web]),
      // What its person posts from it is read in the session it is of.
      ...(row.posts ? [{ kind: "members" } as const] : []),
      ...slack,
    ],
    inSlack: slack,
    personUserId,
  };

  /** Who its share lets in past a channel's door; null for no one but those in the channel. */
  async function sharedAudience(
    scope: SessionShareScope | "unknown",
  ): Promise<MemoryAudience | null> {
    const inChannel = row?.parent_kind === "channel";
    switch (scope) {
      case "private":
        return person();
      case "people":
      case "team":
        return { kind: "members" };
      case "private_channel":
      case "workspace": {
        if (row?.behind) {
          // The channel is public now, and its session still its members'.
          if (!slack.some(({ kind }) => kind === "workspace")) return null;
          return row.parent_team === null || row.parent_channel === null
            ? UNKNOWN
            : {
                kind: "channel",
                slackTeamId: row.parent_team,
                channelId: row.parent_channel,
              };
        }
        if (inChannel) return null;
        if (row?.open) return { kind: "workspace" };
        const [opened, team] = [
          await openedToTeam(db, session.id, agent.agentId),
          await managingTeamOf(db, agent, session.createdByUserId),
        ];
        // Whoever made it sees it too, and those of a team that managed the
        // agent before still see theirs.
        return opened?.present === true && opened.id === team.id && team.inside
          ? { kind: "managing_team", teamId: opened.id }
          : { kind: "members" };
      }
      case "unknown":
        return UNKNOWN;
    }
  }
}

/** Everyone who reads what a conversation's turn answers. */
export async function conversationAudiences(
  db: Database,
  conversationId: string,
  agent: Agent,
  readers: MemoryReaders,
): Promise<MemoryAudience[]> {
  const [conversation] = rowsOf<{
    kind: ConversationKind;
    person_user_id: string | null;
    managing_team_id: string | null;
    team_open: boolean;
  }>(
    await db.execute(sql`
      SELECT c.kind, c.person_user_id, c.managing_team_id,
        ${teamTalkOpen(sql`c`)} AS team_open
      FROM conversations c
      WHERE c.id = ${conversationId}::uuid
        AND c.agent_id = ${agent.agentId}::uuid`),
  );
  switch (conversation?.kind) {
    case "dm":
      return [await personAudience(db, agent, conversation.person_user_id)];
    case "channel":
      return withPerson(
        await readers.audiences(db, {
          sessionId: null,
          agentId: agent.agentId,
          parentConversationId: conversationId,
        }),
        UNKNOWN,
      );
    case "team":
      // Nobody reads one closed since, and its team may again: some alone.
      return [
        conversation.team_open && conversation.managing_team_id !== null
          ? {
              kind: "managing_team",
              teamId: conversation.managing_team_id,
            }
          : { kind: "members" },
      ];
    case undefined:
      return [UNKNOWN];
  }
}
