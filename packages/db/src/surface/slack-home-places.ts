import {
  type AskedRequest,
  IN_FLIGHT_STATUSES,
  type SurfaceProgressLink,
} from "@werft-ai/platform";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  behindPrivateChannel,
  channelKindOf,
  codeChannelAsked,
  sessionRelationIs,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  conversations,
  pendingRequests,
  sessions,
  threadPersonalSessions,
  turns,
} from "../schema.ts";
import {
  answerableRequest,
  sessionCleanedUp,
  sessionNeedsInput,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { surfacePromptOf } from "./surface-prompt.ts";
import { judgedTurnsOf } from "./withheld-files.ts";

/** Where a request's card stands in Slack, for a press made elsewhere. */
export type SlackCardPlace = {
  requestId: string;
  channelId: string;
  threadTs: string;
  messageTs: string;
};

const ids = (values: readonly string[]) => sql`${`{${values.join(",")}}`}`;

/**
 * What the Home tab reads of where the agent's work stands in Slack. A press
 * there names no message, so its card or thread is found here and the press is
 * then judged as one made on it.
 */
export function createPostgresSlackHomePlaces(db: Database) {
  return {
    /**
     * A person's tab in the app of each agent, under every Slack account they
     * linked or have unlinked: an account just unlinked has a tab to change.
     */
    async tabsOf(workspaceId: string, userId: string) {
      const rows = rowsOf<{
        agent_id: string;
        slack_app_id: string;
        app_id: string;
        team_id: string;
        slack_user_id: string;
      }>(
        await db.execute(sql`
          SELECT DISTINCT a.agent_id, a.id AS slack_app_id, i.app_id,
            i.team_id, l.external_user_id AS slack_user_id
          FROM linked_accounts l
          JOIN slack_installations i ON i.workspace_id = l.workspace_id
            AND i.team_id = l.external_tenant AND i.status = 'verified'
          JOIN slack_apps a ON a.workspace_id = l.workspace_id
            AND a.app_id = i.app_id AND a.agent_id IS NOT NULL
            AND a.state <> 'deleted'
          WHERE l.workspace_id = ${workspaceId}::uuid
            AND l.user_id = ${userId}::uuid AND l.provider = 'slack'`),
      );
      return rows.map((row) => ({
        workspaceId,
        agentId: row.agent_id,
        slackAppId: row.slack_app_id,
        appId: row.app_id,
        teamId: row.team_id,
        slackUserId: row.slack_user_id,
      }));
    },

    /**
     * The private channels where the agent has work on for the person that they
     * started or that waits for an answer, and with `lookBacks` where it is to
     * look back for them. Each with the agent that is in the channel, which for
     * work handed on is the one that handed it. Work a private channel moved to
     * a code channel stands in both.
     */
    async privateChannelsOf(asked: {
      workspaceId: string;
      agentId: string;
      userId: string;
      lookBacks: boolean;
    }): Promise<{ agentId: string; channelId: string }[]> {
      const theirs = and(
        eq(sessions.ownerId, asked.workspaceId),
        or(
          and(
            sessionRelationIs(
              db,
              { userId: asked.userId, apiKeyId: null, keyAgentId: null },
              "started",
            ),
            inArray(sessions.status, ["queued", ...IN_FLIGHT_STATUSES]),
            eq(conversations.agentId, asked.agentId),
          ),
          and(
            eq(sessions.createdByUserId, asked.userId),
            eq(agentIdOfRelease(sessions.agentReleaseId), asked.agentId),
            sessionNeedsInput(db),
          ),
        ),
        eq(conversations.kind, "channel"),
      );
      const started = await db
        .selectDistinct({
          agentId: conversations.agentId,
          channelId: conversations.channelId,
        })
        .from(sessions)
        .innerJoin(
          conversations,
          eq(conversations.id, sessions.parentConversationId),
        )
        .where(and(theirs, behindPrivateChannel));
      const moved = await db
        .selectDistinct({
          agentId: sql<string>`cc.agent_id`,
          channelId: sql<string | null>`cc.channel_id`,
        })
        .from(sessions)
        .innerJoin(
          conversations,
          eq(conversations.id, sessions.parentConversationId),
        )
        .innerJoin(
          sql`code_channels cc`,
          codeChannelAsked(
            sql`${sessions.id}`,
            sql`${sessions.handedFromSessionId}`,
          ),
        )
        .where(theirs);
      const lookedBack = asked.lookBacks
        ? rowsOf<{ channel_id: string | null }>(
            await db.execute(sql`
              SELECT DISTINCT c.channel_id
              FROM conversation_follow_ups f
              JOIN conversations c ON c.id = f.conversation_id
              WHERE f.workspace_id = ${asked.workspaceId}::uuid
                AND f.agent_id = ${asked.agentId}::uuid
                AND f.asked_by_kind = 'user'
                AND f.asked_by_id = ${asked.userId}
                AND f.ended_at IS NULL AND c.kind = 'channel'
                AND ${channelKindOf(sql`c`)} IS DISTINCT FROM 'public_channel'`),
          )
        : [];
      const places = [
        ...started,
        ...moved,
        ...lookedBack.map((row) => ({
          agentId: asked.agentId,
          channelId: row.channel_id,
        })),
      ].flatMap(({ agentId, channelId }) =>
        channelId === null ? [] : [{ agentId, channelId }],
      );
      return [
        ...new Map(
          places.map((place) => [`${place.agentId} ${place.channelId}`, place]),
        ).values(),
      ];
    },

    /** Of the channels, those opened as code channels, for any agent's work. */
    async codeChannelsOf(
      workspaceId: string,
      channelIds: readonly string[],
    ): Promise<ReadonlySet<string>> {
      if (channelIds.length === 0) return new Set();
      const rows = rowsOf<{ channel_id: string }>(
        await db.execute(sql`
          SELECT DISTINCT channel_id FROM code_channels
          WHERE workspace_id = ${workspaceId}::uuid AND channel_id IN (
            SELECT jsonb_array_elements_text(${JSON.stringify(channelIds)}::jsonb))`),
      );
      return new Set(rows.map((row) => row.channel_id));
    },

    /** The card each request was posted on, in its session's open thread. */
    async cardsOf(
      agentId: string,
      requests: readonly { sessionId: string; requestId: string }[],
    ): Promise<SlackCardPlace[]> {
      if (requests.length === 0) return [];
      const rows = rowsOf<{
        request_id: string;
        channel_id: string;
        thread_id: string;
        slack_ts: string;
      }>(
        await db.execute(sql`
          SELECT asked.request_id, o.channel_id, l.thread_id,
            o.slack_ts
          FROM json_to_recordset(${JSON.stringify(
            requests.map((request) => ({
              session_id: request.sessionId,
              request_id: request.requestId,
            })),
          )}::json) AS asked(session_id uuid, request_id text)
          JOIN session_links l ON l.session_id = asked.session_id
            AND l.agent_id = ${agentId}::uuid AND l.closed_at IS NULL
            AND l.revoked_at IS NULL
          JOIN slack_outbox o ON o.session_id = asked.session_id
            AND o.session_link_id = l.id AND o.kind = 'input_notice'
            AND o.dedupe_key = 'prompt:' || l.id::text || ':' || asked.request_id
            AND o.channel_id = l.channel_id AND o.slack_ts IS NOT NULL
          WHERE NOT ${sessionCleanedUp(sql`asked.session_id`)}`),
      );
      return rows.map((row) => ({
        requestId: row.request_id,
        channelId: row.channel_id,
        threadTs: row.thread_id,
        messageTs: row.slack_ts,
      }));
    },

    /**
     * What a request asks, as its card does; null for one that is not there.
     * One that is over says no more of its tool than `displayOf` does.
     */
    async askedOf(request: {
      sessionId: string;
      requestId: string;
    }): Promise<AskedRequest | null> {
      const [row] = await db
        .select({
          payload: pendingRequests.payload,
          expiresAt: pendingRequests.expiresAt,
          turn: turns.sequence,
          open: sql<boolean>`EXISTS (${answerableRequest(
            db,
            sql`${request.requestId}`,
            sql`${request.sessionId}::uuid`,
          )})`,
        })
        .from(pendingRequests)
        .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
        .where(
          and(
            eq(pendingRequests.requestId, request.requestId),
            eq(pendingRequests.sessionId, request.sessionId),
          ),
        );
      if (row === undefined) return null;
      const { turn, open, expiresAt } = row;
      const payload = row.payload as { kind?: unknown; tool?: unknown };
      if (payload.kind === "permission" && !open) {
        const held = await judgedTurnsOf(db, request.sessionId);
        if (held.all !== null || held.turns.has(turn)) {
          const { kind, tool } = payload;
          return surfacePromptOf(db, {
            ...request,
            payload: { kind, tool, input: {} },
            expiresAt,
          });
        }
      }
      return surfacePromptOf(db, { ...request, payload, expiresAt });
    },

    /** Each session's open thread, where it has one. */
    async threadsOf(
      agentId: string,
      sessionIds: readonly string[],
    ): Promise<Map<string, SurfaceProgressLink>> {
      if (sessionIds.length === 0) return new Map();
      const rows = rowsOf<{
        session_id: string;
        id: string;
        agent_id: string;
        channel_id: string;
        thread_id: string;
      }>(
        await db.execute(sql`
          SELECT session_id, id, agent_id, channel_id, thread_id
          FROM session_links
          WHERE session_id = ANY(${ids(sessionIds)}::uuid[])
            AND agent_id = ${agentId}::uuid AND role = 'primary'
            AND thread_id <> '' AND closed_at IS NULL AND revoked_at IS NULL`),
      );
      return new Map(
        rows.map((row) => [
          row.session_id,
          {
            id: row.id,
            agentId: row.agent_id,
            channelId: row.channel_id,
            threadId: row.thread_id,
          },
        ]),
      );
    },

    /**
     * The channel each session attached to a thread for its requester alone was
     * asked in. It says where the work is from and nothing more: such a session
     * has no link, so nothing is pressed or stopped there.
     */
    async attachedChannelsOf(
      agentId: string,
      sessionIds: readonly string[],
    ): Promise<Map<string, string>> {
      if (sessionIds.length === 0) return new Map();
      const rows = await db
        .select({
          sessionId: threadPersonalSessions.sessionId,
          channelId: threadPersonalSessions.channelId,
        })
        .from(threadPersonalSessions)
        .where(
          and(
            inArray(threadPersonalSessions.sessionId, [...sessionIds]),
            eq(threadPersonalSessions.agentId, agentId),
          ),
        );
      return new Map(rows.map((row) => [row.sessionId, row.channelId]));
    },
  };
}
