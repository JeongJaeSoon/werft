import type {
  StoredSourceSet,
  SurfaceConversationScope,
  SurfaceOwnerPrompt,
  ThreadPostHold,
  ThreadPostMode,
} from "@werft-ai/platform";
import { and, asc, eq, ne, type SQL, sql } from "drizzle-orm";
import { createPostgresPersonalMcpReviewSetting } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  slackApps,
  slackInstallations,
  slackOutbox,
  threadPersonalSessions,
  users,
} from "../schema.ts";
import {
  actionableNow,
  attemptsJoined,
  fromSessions,
  pendingRequestsJoined,
  sessionsJoined,
  surfacePromptOf,
  turnsJoined,
} from "../sessions/index.ts";
import { channelGuestsNow } from "./session-slack-place.ts";

const joinedSessions = sessionsJoined();
const joinedTurns = turnsJoined();
const joinedRequests = pendingRequestsJoined();
const joinedAttempts = attemptsJoined();

/**
 * A session's parent conversation as the outbox claim reads it; a DM
 * conversation keeps no team of its own, so its install's is it.
 */
export const conversationScopeOf = (sessionId: SQL, installationId: SQL) =>
  sql<SurfaceConversationScope | null>`(
    SELECT json_build_object(
      'kind', cv.kind,
      'teamId', COALESCE(cv.team_id, si.team_id),
      'channelId', cv.channel_id
    )
    ${fromSessions("s")}
    JOIN conversations cv ON cv.id = s.parent_conversation_id
    JOIN slack_installations si ON si.id = ${installationId}
    WHERE s.id = ${sessionId}
  )`;

/**
 * Outbox row `row` is a line of a session attached to a thread for its
 * requester alone (ThreadPersonalSession), which has no link: it goes to that
 * requester only, in that thread, while their Slack account in the thread's
 * team is still linked.
 */
const ownerOfAttachedThread = (row: SQL) => sql`EXISTS (
  SELECT 1 FROM thread_personal_sessions p
  JOIN slack_installations pi ON pi.id = p.installation_id
  JOIN linked_accounts la ON la.workspace_id = p.workspace_id
    AND la.user_id = p.requester_user_id
    AND la.provider = 'slack'
    AND la.external_tenant = pi.team_id
    AND la.status = 'active'
  WHERE p.session_id = ${row}.session_id
    AND p.installation_id = ${row}.installation_id
    AND p.channel_id = ${row}.channel_id
    AND p.thread_ts = ${row}.thread_ts
    AND la.external_user_id = ${row}.slack_user_id
)`;

/**
 * Outbox row `row` is a post of a session attached to a thread
 * (ThreadPersonalSession) to that very thread: while the attachment stands,
 * and to no other thread or channel.
 */
const attachedThreadOf = (row: SQL) => sql`EXISTS (
  SELECT 1 FROM thread_personal_sessions p
  WHERE p.session_id = ${row}.session_id
    AND p.installation_id = ${row}.installation_id
    AND p.channel_id = ${row}.channel_id
    AND p.thread_ts = ${row}.thread_ts
)`;

/**
 * Outbox row `row`'s channel is known to be shared with another organization.
 * What is not known is asked of Slack as the row is sent.
 */
const sharedOutside = (row: SQL) => sql`EXISTS (
  SELECT 1 FROM surface_bindings b
  WHERE b.surface = 'slack' AND b.agent_id = ${row}.agent_id
    AND b.external_surface_id = ${row}.channel_id AND b.revoked_at IS NULL
    AND b.surface_kind IS DISTINCT FROM 'dm' AND b.external_shared
)`;

/**
 * Whether outbox row `row`, of a session with no link, goes: only one of a
 * session attached to a thread (ThreadPersonalSession). Its posts go to that
 * thread, and any other line to its requester alone.
 */
export const attachedRowGoes = (row: SQL) => sql`CASE ${row}.kind
  WHEN 'thread_post' THEN ${attachedThreadOf(row)} AND NOT ${sharedOutside(row)}
  WHEN 'notice' THEN ${ownerOfAttachedThread(row)}
  ELSE false END`;

/** SurfaceOutboxStore.unpromptedOwnerRequests. */
export async function unpromptedOwnerRequests(
  db: Database,
  limit: number,
): Promise<SurfaceOwnerPrompt[]> {
  const p = threadPersonalSessions;
  const asked = await db
    .select({
      sessionId: joinedSessions.id,
      workspaceId: p.workspaceId,
      agentId: p.agentId,
      slackAppId: slackApps.id,
      installationId: p.installationId,
      channelId: p.channelId,
      threadTs: p.threadTs,
      postMode: p.postMode,
      // Its one reader's own language, whatever the thread's lines are in.
      locale: users.locale,
      conversationScope: conversationScopeOf(
        sql`${joinedSessions.id}`,
        sql`${p.installationId}`,
      ),
      requesterSlackUserId: linkedAccounts.externalUserId,
      requestId: joinedRequests.requestId,
      sources: joinedTurns.sources as SQL<StoredSourceSet | null>, // Kiel's column knows only the outer type; Wache wrote a StoredSourceSet.
      sourcesTurn: joinedTurns.sequence,
      payload: joinedRequests.payload,
      expiresAt: joinedRequests.expiresAt,
    })
    .from(joinedRequests.table)
    .innerJoin(
      joinedSessions.table,
      eq(joinedSessions.id, joinedRequests.sessionId),
    )
    .innerJoin(
      joinedAttempts.table,
      eq(joinedAttempts.id, joinedRequests.attemptId),
    )
    .innerJoin(joinedTurns.table, eq(joinedTurns.id, joinedRequests.turnId))
    .innerJoin(p, eq(p.sessionId, joinedSessions.id))
    .innerJoin(users, eq(users.id, p.requesterUserId))
    .innerJoin(slackInstallations, eq(slackInstallations.id, p.installationId))
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, p.workspaceId),
        eq(linkedAccounts.userId, p.requesterUserId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
        eq(linkedAccounts.status, "active"),
      ),
    )
    .where(
      and(
        actionableNow(),
        ne(slackInstallations.status, "revoked"),
        sql`NOT EXISTS (
          SELECT 1 FROM ${slackOutbox} o
          WHERE o.dedupe_key = 'owner_prompt:' || ${joinedSessions.id} || ':' || ${joinedRequests.requestId}
        )`,
      ),
    )
    .orderBy(asc(joinedRequests.createdAt), asc(joinedRequests.requestId))
    .limit(limit);
  const prompts: SurfaceOwnerPrompt[] = [];
  // One at a time, as unpromptedRequests reads them.
  for (const { requestId, payload, expiresAt, postMode, ...row } of asked) {
    const prompt = await surfacePromptOf(db, {
      sessionId: row.sessionId,
      requestId,
      payload,
      expiresAt,
    });
    if (prompt === null) continue;
    const hold = await threadPostHoldNow(db, { ...row, postMode });
    prompts.push({ ...row, prompt, hold });
  }
  return prompts;
}

/** Why a post of the attached session waits for its person now. */
async function threadPostHoldNow(
  db: Database,
  to: {
    workspaceId: string;
    installationId: string;
    channelId: string;
    postMode: ThreadPostMode;
  },
): Promise<ThreadPostHold> {
  const guests = await channelGuestsNow(db, to);
  if (guests === "present") return "guest";
  const setting = createPostgresPersonalMcpReviewSetting(db);
  if (await setting.reviewAll(to.workspaceId)) return "admin";
  return to.postMode === "review" || guests === "unknown"
    ? "chosen"
    : "sensitive";
}
