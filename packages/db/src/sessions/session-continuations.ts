import {
  type ConversationId,
  type ConversationTopicId,
  parseSessionId,
  type SessionId,
  type ThreadNotCarried,
} from "@werft-ai/contracts";
import type {
  SessionThreadLinks,
  SessionThreadPlace,
  SessionThreadStore,
  SessionViewer,
} from "@werft-ai/platform";
import { and, desc, eq, not, type SQL, sql } from "drizzle-orm";
import {
  openedToPresentTeam,
  sessionVisibleTo,
  shareScope,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  conversations,
  memberTeams,
  sessionContinuations,
  sessions,
} from "../schema.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import type { SessionRow } from "./fence.ts";

// A thread whose work ended is gone on with in a new one. The ended session's
// row is held (`lockCarried`) while a new one is looked for and written, so of
// two people who speak at once the second finds the first one's.

/**
 * The newest thread that goes on from `sessionId` of those `viewer` sees; null
 * for none. One they may not see is as one that is not there.
 */
export async function continuedIn(
  db: Database,
  sessionId: string,
  viewer: SessionViewer,
): Promise<SessionId | null> {
  const [next] = await db
    .select({ id: sessions.id })
    .from(sessionContinuations)
    .innerJoin(sessions, eq(sessions.id, sessionContinuations.sessionId))
    .where(
      and(
        eq(sessionContinuations.fromSessionId, sessionId),
        sessionVisibleTo(db, viewer),
        not(sessionCleanedUp(sessions.id)),
      ),
    )
    .orderBy(desc(sessionContinuations.createdAt), desc(sessions.id))
    .limit(1);
  return next === undefined ? null : parseSessionId(next.id);
}

/**
 * Whether what was said in `source` may be told to all who will see a session
 * of the same conversation shared as `scope` (none: the workspace's default).
 * A person's alone is read by them, who read the source to go on from it. One
 * opened to an earlier team is not the present one's to read, though it be the
 * same team come back.
 */
export async function wordsStayInside(
  tx: Database,
  source: Pick<SessionRow, "id" | "staysPrivate">,
  scope: "private" | "private_channel" | undefined,
): Promise<boolean> {
  if (scope === "private") return true;
  if (source.staysPrivate) return false;
  const [at] = await tx
    .select({
      scope: sql<string>`${shareScope}`,
      presentTeam: sql<boolean>`${openedToPresentTeam}`,
      // Left its Slack thread, or went on in a code channel: fewer read it.
      apart: sql<boolean>`EXISTS (SELECT 1 FROM session_links l
          WHERE l.session_id = ${sessions}.id AND l.revoked_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM code_channels cc
          WHERE cc.session_id = ${sessions}.id)`,
    })
    .from(sessions)
    .where(eq(sessions.id, source.id));
  if (at === undefined || at.apart) return false;
  return (
    (at.scope === "workspace" && at.presentTeam) ||
    (at.scope === "private_channel" && scope === "private_channel")
  );
}

export async function writeContinuation(
  tx: Database,
  link: {
    sessionId: string;
    fromSessionId: string;
    notCarried: ThreadNotCarried | null;
  },
): Promise<void> {
  await tx.insert(sessionContinuations).values({
    ...link,
    // The clock: the row above it was waited for since the transaction began.
    createdAt: sql`clock_timestamp()`,
  });
}

/** The threads next to the session's own, each only as `viewer` sees it. */
export async function threadLinksOf(
  db: Database,
  sessionId: string,
  viewer: SessionViewer,
): Promise<SessionThreadLinks> {
  const [from] = await db
    .select({ id: sessions.id, notCarried: sessionContinuations.notCarried })
    .from(sessionContinuations)
    .innerJoin(sessions, eq(sessions.id, sessionContinuations.fromSessionId))
    .where(
      and(
        eq(sessionContinuations.sessionId, sessionId),
        sessionVisibleTo(db, viewer),
        not(sessionCleanedUp(sessions.id)),
      ),
    );
  return {
    from:
      from === undefined
        ? null
        : { sessionId: parseSessionId(from.id), notCarried: from.notCarried },
    next: await continuedIn(db, sessionId, viewer),
  };
}

/**
 * The conversation the session the enclosing query reads from `sessions` is a
 * thread of. A team's talk is no session's parent (`threadOfTalk`).
 */
const conversationOfSession: SQL = sql`coalesce(${sessions}.parent_conversation_id,
  (SELECT talk.conversation_id FROM conversation_topics talk
    WHERE talk.session_id = ${sessions}.id
      AND talk.conversation_kind = 'team'))`;

export function createPostgresSessionThreadStore(
  db: Database,
): SessionThreadStore {
  return {
    async placeOf(ownerId, sessionId): Promise<SessionThreadPlace | null> {
      const [place] = await db
        .select({
          conversationId: conversations.id,
          kind: conversations.kind,
          agentId: conversations.agentId,
          topicId: sql<ConversationTopicId | null>`(SELECT own.id
            FROM conversation_topics own
            WHERE own.session_id = ${sessions}.id)`,
          teamId: memberTeams.id,
          teamName: memberTeams.name,
          channelId: conversations.channelId,
          channelName: conversations.channelName,
        })
        .from(sessions)
        .innerJoin(
          conversations,
          sql`${conversations.id} = ${conversationOfSession}`,
        )
        .leftJoin(memberTeams, eq(memberTeams.id, conversations.managingTeamId))
        .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)));
      if (place === undefined) return null;
      const { teamId, teamName, channelId, channelName, ...of } = place;
      return {
        ...of,
        conversationId: of.conversationId as ConversationId,
        team:
          teamId === null || teamName === null
            ? null
            : { id: teamId, name: teamName },
        channel:
          channelId === null ? null : { id: channelId, name: channelName },
      };
    },
    linksOf: (sessionId, viewer) => threadLinksOf(db, sessionId, viewer),
    async handedOf(sessionId) {
      const [handed] = await db
        .select({
          by: sessions.handedByAgentId,
          from: sessions.handedFromSessionId,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (handed === undefined || handed.by === null) return null;
      return {
        giver: handed.from === null ? null : parseSessionId(handed.from),
      };
    },
    async wordsStay(sessionId, kind) {
      const [source] = await db
        .select({ id: sessions.id, staysPrivate: sessions.staysPrivate })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return (
        source !== undefined &&
        wordsStayInside(db, source, kind === "dm" ? "private" : undefined)
      );
    },
  };
}
