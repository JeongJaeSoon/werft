import { createHash } from "node:crypto";
import type { DraftReaders } from "@werft-ai/contracts";
import {
  aloneThere,
  type DraftTo,
  type MemoryAudience,
  type SessionShare,
  soleReaderOf,
} from "@werft-ai/platform";
import {
  and,
  eq,
  getTableColumns,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  createPostgresSessionShareStore,
  namedPeople,
} from "../access-control/index.ts";
import { insideTeamNames } from "../agents/index.ts";
import type { MemoryReaders } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, memberTeams, sessions } from "../schema.ts";
import {
  type SessionSourceParticipation,
  sessionAudiences,
  sessionCleanedUp,
} from "../sessions/index.ts";

// Where the assistant would send its person's words, as it stands now: its
// name and who reads there. What a person was shown is judged against it
// again in the transaction that sends.

export type DraftPlaceParts = {
  /** Who reads each Slack channel a session's answers land in. */
  readers: MemoryReaders;
  servedTitle: SessionSourceParticipation["servedTitle"];
};

export type DraftPlace = {
  agentId: string;
  nameHash: string;
  readersHash: string;
  /** Null where the person alone reads. */
  readers: DraftReaders | null;
};

export const hashOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * The names of those the session is shared with, as its share screen tells
 * them: to whoever made the session alone, and only when all are known.
 */
async function sharedNames(
  db: Database,
  workspaceId: string,
  { scope, userIds, teamIds }: SessionShare,
): Promise<string[] | null> {
  const ids = scope === "people" ? userIds : teamIds;
  const found =
    scope === "people"
      ? (await namedPeople(db, workspaceId, ids)).map((person) => ({
          id: person.user_id,
          name: person.display_name,
        }))
      : await db
          .select({ id: memberTeams.id, name: memberTeams.name })
          .from(memberTeams)
          .where(
            and(
              eq(memberTeams.workspaceId, workspaceId),
              inArray(memberTeams.id, ids),
              isNull(memberTeams.archivedAt),
            ),
          );
  const names = ids.map((id) => found.find((one) => one.id === id)?.name);
  return names.every((name) => typeof name === "string") ? names : null;
}

const WORKSPACE_READERS = {
  workspace: "workspace",
  agent_users: "publicChannel",
  managing_team: "workspaceLimited",
} as const;

/** Of the channel the session was asked for in; null for one of none. */
const channelOf = (column: SQL) =>
  sql<string | null>`(SELECT ${column} FROM conversations c
    WHERE c.id = ${sessions.parentConversationId} AND c.kind = 'channel')`;

async function placeOfSession(
  db: Database,
  parts: DraftPlaceParts,
  {
    workspaceId,
    userId,
    sessionId,
  }: { workspaceId: string; userId: string; sessionId: string },
): Promise<DraftPlace | null> {
  const [row] = await db
    .select({
      session: getTableColumns(sessions),
      agentId: agents.id,
      channelId: channelOf(sql`c.channel_id`),
      channelName: channelOf(sql`c.channel_name`),
      title: sql<
        string | null
      >`${parts.servedTitle("sessions", { db, viewer: { userId, apiKeyId: null } })}`,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.workspaceId, workspaceId),
        // Work an agent handed on takes that agent's words alone.
        isNull(sessions.handedByAgentId),
        eq(agents.kind, "agent"),
        sql`NOT ${sessionCleanedUp(sessions.id)}`,
      ),
    );
  const share = await createPostgresSessionShareStore(db).get(
    workspaceId,
    sessionId,
  );
  if (row === undefined || share === null) return null;
  const { session, agentId, channelId, channelName, title } = row;
  const { audiences, inSlack } = await sessionAudiences(
    db,
    session,
    { workspaceId, agentId },
    parts.readers,
  );
  const { scope, userIds, teamIds, audience, audienceTeams } = share;
  return {
    agentId,
    nameHash: hashOf(title),
    readersHash: hashOf([
      scope,
      [...userIds].sort(),
      [...teamIds].sort(),
      audience ?? null,
      audienceTeams ?? null,
      audiences.map((one) => JSON.stringify(one)).sort(),
    ]),
    readers:
      aloneThere(audiences, [userId]) === null ? await shownReaders() : null,
  };

  async function shownReaders(): Promise<DraftReaders> {
    if (audiences.some(({ kind }) => kind === "unknown")) return "others";
    const notTheirs = (one: MemoryAudience) =>
      soleReaderOf(one)?.toLowerCase() !== userId.toLowerCase();
    const channels = new Set(
      inSlack
        .filter(notTheirs)
        .map((one) => ("channelId" in one ? one.channelId : null)),
    );
    // Only the channel it was asked for in has a name on record here.
    if (channels.size > 1 || (channels.size === 1 && !channels.has(channelId)))
      return "others";
    const channel = channels.size === 0 ? null : channelName;
    if (channels.size === 1 && channel === null) return "others";
    const shared = await sharedWith();
    return channel === null && shared === null
      ? "others"
      : { channel, share: shared };
  }

  async function sharedWith() {
    if (share === null) return null;
    if (scope === "people" || scope === "team") {
      return {
        scope,
        count: (scope === "people" ? userIds : teamIds).length,
        names:
          session.createdByUserId === userId
            ? await sharedNames(db, workspaceId, share)
            : null,
      };
    }
    if (scope !== "workspace") return null;
    return audience === undefined || audience === "channel_members"
      ? null
      : { scope: WORKSPACE_READERS[audience] };
  }
}

/** A new session of the agent, which its team sees. */
async function placeOfAgent(
  db: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
): Promise<DraftPlace | null> {
  const [agent] = await db
    .select({
      name: agents.name,
      managingTeamId: agents.managingTeamId,
      teams: sql<
        string[]
      >`(${insideTeamNames(agents.id, agents.managingTeamId)})`,
    })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.workspaceId, workspaceId),
        eq(agents.kind, "agent"),
      ),
    );
  return agent === undefined
    ? null
    : {
        agentId,
        nameHash: hashOf(agent.name),
        readersHash: hashOf([agent.managingTeamId, agent.teams]),
        readers: { channel: null, share: { scope: "workspaceLimited" } },
      };
}

/** Null for a place that is not there, or takes no words of the assistant's. */
export const draftPlace = (
  db: Database,
  parts: DraftPlaceParts,
  who: { workspaceId: string; userId: string },
  to: DraftTo,
): Promise<DraftPlace | null> =>
  "agentId" in to
    ? placeOfAgent(db, { ...who, ...to })
    : placeOfSession(db, parts, { ...who, ...to });
