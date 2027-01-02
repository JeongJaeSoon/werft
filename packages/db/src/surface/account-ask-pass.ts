import type {
  McpAskChoice,
  SlackMessageRef,
  UserLocale,
} from "@werft-ai/contracts";
import type {
  AccountAskChosen,
  AccountAskDue,
  AccountAskPassStore,
  StoredSourceSet,
  SurfaceConversationScope,
} from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import {
  lockedThreadHiding,
  threadHidden,
  turnSourcesStand,
} from "../conversations/index.ts";
import {
  accountAskCarriedOut,
  askLapsed,
  askToUse,
  askWaitsForAccount,
  chooseAsBefore,
  closeAccountAsk,
  dropAccountNeed,
  dropOldAccountNeeds,
  openAccountAsk,
  takesOwnAccount,
  workspaceMcpTurnedOff,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  mcpAccountAsks,
  threadPersonalSessions,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import {
  askedPost,
  expression,
  userSubjectOf,
  workGoing,
  workStopped,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkDetached } from "./detached-threads.ts";
import { emergencyStopHolds, lockWorkBindings } from "./emergency-stop-hold.ts";
import { askedFootDue } from "./post-foot.ts";
import { sessionSlackPlace } from "./session-slack-place.ts";
import { unpostedAttachedTurns } from "./silent-attached-turns.ts";
import { conversationScopeOf } from "./slack-owner-prompts.ts";
import { attachOwnWork } from "./web-own-account.ts";
import { answersThread, codeChannelOver } from "./withdrawn-posts.ts";

const place = sql`a.id, a.workspace_id AS "workspaceId",
  a.agent_id AS "agentId", s.name AS "serverName",
  a.requester_user_id AS "requesterUserId",
  a.requester_slack_user_id AS "requesterSlackUserId",
  sa.id AS "slackAppId", i.id AS "installationId", i.team_id AS "teamId",
  a.slack_channel_id AS "channelId", a.slack_thread_ts AS "threadTs"`;

const askPlace = {
  channelId: sql`a.slack_channel_id`,
  threadTs: sql`a.slack_thread_ts`,
};

// Question `a` with its turn, the link its session answers in the thread it is
// asked in by, that thread's install and its server. Work that moved to a code
// channel answers in the thread it left by the channel's link, and one brought
// back has two links to its thread: the open one is it.
const fromAsks = () => sql`
  FROM mcp_account_asks a
  JOIN workspace_mcp_servers s ON s.id = a.server_id
  JOIN turns t ON t.session_id = a.session_id AND t.sequence = a.turn_sequence
  JOIN LATERAL (
    SELECT l.* FROM session_links l
    WHERE l.session_id = a.session_id AND ${answersThread(askPlace)}
    ORDER BY l.closed_at IS NULL DESC, l.closed_at DESC LIMIT 1) l ON true
  JOIN slack_installations i ON i.id = l.installation_id
    AND i.team_id = a.slack_team_id
  JOIN slack_apps sa ON sa.app_id = i.app_id`;

const askSession = expression(sql`a.session_id`);
/** The turn that began the work question `a` came up in. */
const askWork = expression(sql`coalesce(t.asked_sequence, t.sequence)`);

/** Whether the session or the agent was told more since the work of `a`. */
const movedOn = sql`(EXISTS (SELECT 1 FROM turns later
    WHERE later.session_id = a.session_id AND later.sequence > t.sequence
      AND coalesce(later.asked_sequence, later.sequence) <> ${askWork})
  OR EXISTS (SELECT 1 FROM conversation_inputs asked
    JOIN conversation_inputs later ON later.topic_id = asked.topic_id
      AND later.seq > asked.seq
    CROSS JOIN LATERAL (SELECT ${askedPost(sql`t`)} AS ref) post
    WHERE asked.workspace_id = a.workspace_id
      AND asked.agent_id = a.agent_id
      AND asked.slack_team_id = post.ref ->> 'team_id'
      AND asked.slack_channel_id = post.ref ->> 'channel_id'
      AND asked.slack_ts = post.ref ->> 'ts'))`;

/** Whether an owner hid the thread of question `a`. */
const askHidden = threadHidden({
  workspaceId: sql`i.workspace_id`,
  teamId: sql`i.team_id`,
  ...askPlace,
});

/** What the person chose last of the server in the need's thread. */
async function chosenBefore(
  db: Database,
  id: string,
): Promise<McpAskChoice | null> {
  const [row] = rowsOf<{ chosen: McpAskChoice }>(
    await db.execute(sql`
      SELECT b.chosen FROM mcp_account_asks a
      JOIN mcp_account_asks b ON b.server_id = a.server_id
        AND b.agent_id = a.agent_id
        AND b.requester_user_id = a.requester_user_id
        AND b.slack_team_id = a.slack_team_id
        AND b.slack_channel_id = a.slack_channel_id
        AND b.slack_thread_ts = a.slack_thread_ts
        AND b.state = 'chosen'
      WHERE a.id = ${id}::uuid
      ORDER BY b.chosen_at DESC LIMIT 1`),
  );
  return row?.chosen ?? null;
}

/** The questions about people's own accounts, for the pass that asks them. */
export function createPostgresAccountAskPassStore(
  db: Database,
): AccountAskPassStore {
  const asksWhere = async (which: SQL): Promise<AccountAskDue[]> =>
    rowsOf<AccountAskDue>(
      await db.execute(sql`
          SELECT ${place}, a.server_id AS "serverId",
            a.session_id AS "sessionId", l.id AS "sessionLinkId",
            a.turn_sequence AS turn, t.sources,
            ${conversationScopeOf(sql`a.session_id`, sql`i.id`)} AS "conversationScope",
            (SELECT u.locale FROM users u WHERE u.id = a.requester_user_id) AS locale,
            (extract(epoch FROM clock_timestamp() - a.opened_at) * 1000)::float8 AS "waitedMs",
            a.state = 'open' AS "connectedSince",
            (SELECT coalesce(CASE WHEN w.sequence = 1
                  THEN ws.task_request ->> 'text' END, w.message)
              FROM turns w JOIN sessions ws ON ws.id = w.session_id
              WHERE w.session_id = a.session_id AND w.sequence = ${askWork}
                AND ${turnSourcesStand(sql`w`, sql`a.workspace_id`)}) AS asked,
            ${movedOn} AS "movedOn"
          ${fromAsks()} WHERE ${which}`),
    ).map((row) => ({
      ...row,
      sources: row.sources as StoredSourceSet | null,
      conversationScope:
        row.conversationScope as SurfaceConversationScope | null,
      locale: row.locale as UserLocale | null,
    }));
  return {
    unposted: (limit) => unpostedAttachedTurns(db, limit),

    async due(limit) {
      await dropOldAccountNeeds(db);
      // After the turn's answer, which the thread reads first: a turn that
      // leaves none has had a minute to.
      return asksWhere(sql`(a.state = 'needed'
            AND NOT ${workGoing(askSession, askWork)}
            AND (t.ended_at < clock_timestamp() - interval '1 minute'
              OR EXISTS (
                SELECT 1 FROM slack_outbox o
                WHERE o.session_id = a.session_id
                  AND o.session_link_id = l.id AND o.kind = 'reply'
                  AND o.sources_turn = a.turn_sequence)))
            OR (${askWaitsForAccount} AND EXISTS (
              SELECT 1 FROM workspace_mcp_connections c
              WHERE c.server_id = a.server_id AND c.state = 'active'
                AND c.subject = 'user:' || a.requester_user_id))
          ORDER BY a.opened_at, a.id
          LIMIT ${limit}`);
    },
    open: (limit) =>
      asksWhere(sql`a.state = 'open' AND NOT ${askLapsed}
          ORDER BY random() LIMIT ${limit}`),

    async standing(due) {
      const [turn] = rowsOf<{ asks: boolean }>(
        await db.execute(sql`
          SELECT NOT ${workStopped(askSession, askWork)}
            -- Of the turns one piece of work ran in, the last that needs it
            -- asks. What was asked to use it stays asked.
            AND (${askToUse} OR NOT EXISTS (SELECT 1 FROM mcp_account_asks la
              JOIN turns lt ON lt.session_id = la.session_id
                AND lt.sequence = la.turn_sequence
              WHERE la.session_id = a.session_id AND la.server_id = a.server_id
                AND la.turn_sequence > a.turn_sequence AND la.state = 'needed'
                AND coalesce(lt.asked_sequence, lt.sequence) = ${askWork}))
            AND i.status <> 'revoked' AND NOT ${linkDetached()}
            AND NOT ${askHidden}
            AND NOT ${codeChannelOver(sql`i.id`, askPlace.channelId)} AS asks
          ${fromAsks()} WHERE a.id = ${due.id}::uuid`),
      );
      const [server] = await db
        .select()
        .from(workspaceMcpServers)
        .where(
          and(
            eq(workspaceMcpServers.id, due.serverId),
            notDeleted(workspaceMcpServers),
          ),
        );
      const [account] = await db
        .select({ state: workspaceMcpConnections.state })
        .from(workspaceMcpConnections)
        .where(
          and(
            eq(workspaceMcpConnections.serverId, due.serverId),
            eq(
              workspaceMcpConnections.subject,
              userSubjectOf(due.requesterUserId),
            ),
          ),
        );
      return {
        place: await sessionSlackPlace(db, due),
        askable:
          turn?.asks === true &&
          server !== undefined &&
          takesOwnAccount(server) &&
          !(await workspaceMcpTurnedOff(db, due)),
        connected: account?.state === "active",
        chosen: await chosenBefore(db, due.id),
      };
    },

    opened: (id, offered) =>
      db.transaction(async (tx) => {
        const opened = await openAccountAsk(tx, id, offered);
        // The thread is told its person was asked.
        if (opened) await askedFootDue(tx, id);
        return opened;
      }),
    asBefore: (id, choice) => chooseAsBefore(db, id, choice),
    drop: (id) => dropAccountNeed(db, id),
    close: (id) => closeAccountAsk(db, id),

    async undone(limit) {
      return rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT a.id ${fromAsks()}
          WHERE a.state = 'chosen' AND a.carried_out_at IS NULL
          ORDER BY a.opened_at, a.id LIMIT ${limit}`),
      ).map(({ id }) => id);
    },

    async chosen(id) {
      const [row] = rowsOf<
        Omit<AccountAskChosen, "attached"> & {
          attachedSessionId: string | null;
        }
      >(
        await db.execute(sql`
          SELECT ${place}, a.chosen AS choice, sa.app_id AS "appId",
            (SELECT ag.active_release_id FROM agents ag
              WHERE ag.id = a.agent_id) AS "releaseId",
            ${askedPost(sql`t`)} AS message, ${askHidden} AS hidden,
            (extract(epoch FROM clock_timestamp() - a.chosen_at) * 1000)::float8 AS "waitedMs",
            p.session_id AS "attachedSessionId"
          ${fromAsks()}
          LEFT JOIN thread_personal_sessions p ON p.installation_id = i.id
            AND p.channel_id = a.slack_channel_id
            AND p.thread_ts = a.slack_thread_ts
            AND p.requester_user_id = a.requester_user_id
          WHERE a.id = ${id}::uuid AND a.state = 'chosen'
            AND a.carried_out_at IS NULL`),
      );
      if (row === undefined) return null;
      const { attachedSessionId, ...ask } = row;
      return {
        ...ask,
        message: ask.message as SlackMessageRef,
        attached:
          attachedSessionId === null ? null : { sessionId: attachedSessionId },
      };
    },

    done: (id, notStarted) =>
      db.transaction(async (tx) => {
        await accountAskCarriedOut(tx, id, notStarted);
        // Declined, the thread's line says the work did not start.
        await askedFootDue(tx, id);
        await wakeSlack(tx, "outbox");
      }),
  };
}

/**
 * Attaches the new session to the thread of the question `askId` allowed,
 * for the person it was asked of, in the transaction that makes the session:
 * no session of theirs is there without its thread. Throws when the question
 * is not theirs to carry out any more, an owner hid the thread, it has
 * another session of theirs already, or an emergency stop holds its work,
 * which makes no session.
 */
export async function attachAskedSession(
  tx: Database,
  input: { askId: string; sessionId: string; userId: string | null },
): Promise<void> {
  await lockWorkBindings(tx, input.askId);
  const [asked] = await tx
    .select({
      onWeb: isNull(mcpAccountAsks.slackChannelId),
      by: mcpAccountAsks.requesterUserId,
    })
    .from(mcpAccountAsks)
    .where(eq(mcpAccountAsks.id, input.askId));
  if (asked?.onWeb) {
    if (asked.by !== input.userId) {
      throw new Error(`Account question ${input.askId} opens no session`);
    }
    await attachOwnWork(tx, {
      askId: input.askId,
      ownSessionId: input.sessionId,
    });
    return accountAskCarriedOut(tx, input.askId);
  }
  const [ask] = rowsOf<{
    workspaceId: string;
    agentId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
    requesterUserId: string;
  }>(
    await tx.execute(sql`
      SELECT ${place} ${fromAsks()}
      WHERE a.id = ${input.askId}::uuid AND a.state = 'chosen'
        AND a.chosen <> 'decline' AND a.carried_out_at IS NULL
      FOR UPDATE OF a`),
  );
  if (ask === undefined || ask.requesterUserId !== input.userId) {
    throw new Error(`Account question ${input.askId} opens no session`);
  }
  // The thread stays held, so a hide that follows finds the session.
  if ((await lockedThreadHiding(tx, ask)) !== null) {
    throw new Error(`The thread of account question ${input.askId} is hidden`);
  }
  const attached = await tx
    .insert(threadPersonalSessions)
    .values({
      sessionId: input.sessionId,
      workspaceId: ask.workspaceId,
      agentId: ask.agentId,
      installationId: ask.installationId,
      channelId: ask.channelId,
      threadTs: ask.threadTs,
      requesterUserId: ask.requesterUserId,
      // Whatever an earlier release's card offered.
      postMode: "review",
    })
    .onConflictDoNothing()
    .returning({ sessionId: threadPersonalSessions.sessionId });
  if (attached.length === 0) {
    throw new Error(
      `The thread of account question ${input.askId} has a session of its person already`,
    );
  }
  if (await emergencyStopHolds(tx, input.sessionId)) {
    throw new Error(`The work of account question ${input.askId} is stopped`);
  }
  await accountAskCarriedOut(tx, input.askId);
}
