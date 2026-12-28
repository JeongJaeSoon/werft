import {
  type ConversationTurnId,
  SLACK_NOTICE_MESSAGES,
  type SlackNotice,
  type SlackNoticeMessage,
  type SurfaceChannelKind,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type ConversationTaskDraft,
  type ConversationTaskStore,
  type PendingConversationTask,
  type SecretBox,
  type SettledConversationTask,
  type StoredSourceSet,
  shareScopeOf,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AskRow,
  askedThreadTs,
  askOfTurn,
  askSubjectOf,
  conversationKindOf,
  countTaskOpenFailure,
  handSpawnTo,
  keptTurnWords,
  lockedDeletedSource,
  lockedTopicHidden,
  placeTurnMessage,
  recordOpenedSession,
  recordTaskEffect,
  releaseKeptTurnRequest,
  taskOpenerOf,
  threadUnderPost,
  threadWorks,
  withdrawForThreadWork,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  condition,
  holdSessionKey,
  joinOn,
  sessionMadeUnderKey,
  sessionOfRequestInput,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationReplyDedupeKey } from "./conversation-replies.ts";
import { stoppedTaskLine, threadOwedStopLine } from "./emergency-stop-hold.ts";
import { conversationTurnLocale } from "./notice-locale.ts";
import { releaseReservation } from "./session-link-openers.ts";
import { emojiAboutTs } from "./slack-emoji-asks.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/**
 * What a mention turn's spawn_task decision reads and writes. The thread, the
 * requester and the request are the server's records, never the model's text:
 * the model gave the draft alone.
 */
export function createPostgresConversationTasks(
  db: Database,
  secretKey: SecretBox,
): ConversationTaskStore {
  return {
    async pending(turnId) {
      const kind = conversationKindOf(sql.raw("t.conversation_id"));
      const [turn] = rowsOf<
        AskRow & {
          workspace_id: string;
          agent_id: string;
          conversation_id: string;
          topic_id: string | null;
          task_draft: ConversationTaskDraft | null;
          sources: StoredSourceSet | null;
          trace_context: string | null;
          release_id: string | null;
          installation_id: string | null;
          slack_app_id: string | null;
          binding_id: string | null;
          surface_kind: SurfaceChannelKind | null;
          conversation_kind: string;
          thread_ts: string | null;
          floor: boolean;
          stopped: boolean;
          about_ts: string | null;
        }
      >(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
            t.task_draft, t.sources, t.trace_context, t.release_id,
            t.given_up_at IS NOT NULL AS stopped,
            t.slack_installation_id AS installation_id,
            (SELECT sa.id FROM slack_installations i
              JOIN slack_apps sa ON sa.app_id = i.app_id
              WHERE i.id = t.slack_installation_id
                AND sa.agent_id = t.agent_id) AS slack_app_id,
            b.id AS binding_id, b.surface_kind,
            ${kind} AS conversation_kind,
            ${askedThreadTs} AS thread_ts, tp.floor,
            e.*, ${emojiAboutTs(sql`e`, sql`t.agent_id`)} AS about_ts
          FROM conversation_turns t
          JOIN conversation_topics tp ON tp.id = t.topic_id
          -- A person's ask alone opens a task, never unsolicited talk.
          JOIN LATERAL ${askOfTurn()} e ON true
          LEFT JOIN LATERAL (
            SELECT sb.id, sb.surface_kind FROM surface_bindings sb
            WHERE sb.installation_id = t.slack_installation_id
              AND sb.agent_id = t.agent_id
              AND sb.status = 'ready'
              -- A DM binding names no channel: one per installation.
              AND CASE WHEN ${kind} = 'dm'
                THEN sb.surface_kind = 'dm' AND sb.revoked_at IS NULL
                ELSE sb.external_surface_id = e.channel_id END
            ORDER BY sb.created_at DESC LIMIT 1) b ON true
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
            AND t.state = 'decided' AND t.decision = 'spawn_task'
            AND t.task_effect IS NULL`),
      );
      if (
        turn === undefined ||
        turn.task_draft === null ||
        turn.topic_id === null ||
        turn.installation_id === null ||
        !turn.thread_ts
      ) {
        return null;
      }
      return {
        turnId,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        thread: {
          installationId: turn.installation_id,
          appId: turn.slack_app_id,
          surfaceBindingId: turn.binding_id,
          teamId: turn.team_id,
          channelId: turn.channel_id,
          threadTs: turn.thread_ts,
          messageTs: turn.ts,
          aboutTs: turn.about_ts,
        },
        shareScope:
          shareScopeOf({
            dm: turn.conversation_kind === "dm",
            channelKind: turn.surface_kind,
          }) ?? null,
        dm: turn.conversation_kind === "dm",
        floor: turn.floor,
        releaseId: turn.release_id,
        openedByTs: taskOpenerOf(turnId, turn),
        wokenBy: turn.woken_by,
        requesterUserId: turn.person_id,
        draft: turn.task_draft,
        subject: askSubjectOf(turn, turn.installation_id),
        sources: turn.sources,
        traceContext: turn.trace_context,
        stopped: turn.stopped,
      } as PendingConversationTask;
    },

    async sourceDeleted(task) {
      return db.transaction(
        async (tx) =>
          (await lockedDeletedSource(tx, {
            workspaceId: task.workspaceId,
            sessionId: null,
            sources: task.sources,
            throughTurn: null,
          })) !== null || (await lockedTopicHidden(tx, task.topicId)),
      );
    },

    threadOf: (task) => taskThreadOf(db, task),

    request: (turnId) => keptTurnWords(db, secretKey, turnId),

    handToSession: (task, sessionId) => handSpawnTo(db, task.turnId, sessionId),

    async madeSession(task: PendingConversationTask) {
      if (task.wokenBy !== null) {
        // Its first turn takes no post: the link it opened tells.
        const link = await openedLink(db, task);
        return link === undefined
          ? null
          : sessionMadeUnderKey(db, {
              principal: link.workspace_id,
              key: link.id,
            });
      }
      // Turn 1 took the mention as its input, and the request names it.
      return sessionOfRequestInput(db, task.conversationId, {
        join: (requestInputId) =>
          joinOn(
            sql`JOIN conversation_inputs i ON i.id::text = ${requestInputId}`,
          ),
        matches: condition(sql`i.agent_id = ${task.agentId}::uuid
            AND i.slack_team_id = ${task.thread.teamId}
            AND i.slack_channel_id = ${task.thread.channelId}
            AND i.slack_ts = ${task.thread.messageTs}`),
      });
    },

    async settle(task, settled: SettledConversationTask, line) {
      return db.transaction((tx) => settleIn(tx, task, settled, line));
    },

    async giveUp(task, limit) {
      // Counted on its own, so no row is held under the lock taken below.
      const tried = await countTaskOpenFailure(db, task.turnId, limit);
      if (!tried?.spent) return false;
      // Another try made its session meanwhile: the next one adopts it.
      if ((await this.madeSession(task)) !== null) return false;
      return db.transaction((tx) =>
        settleIn(tx, task, { effect: "failed" }, { message: "taskFailed" }),
      );
    },

    dropUnopenedLink: (link) => dropUnopenedSessionLink(db, link),
  };
}

/**
 * Lets the thread's reservation go, so that what waits for the task goes on
 * to the conversation. False when its session was made after all: the next
 * try adopts it.
 */
async function releaseTaskLink(
  tx: Database,
  task: PendingConversationTask,
): Promise<boolean> {
  // Held against a session create for the task, which shares it.
  await tx.execute(sql`
    SELECT 1 FROM conversation_turns
    WHERE id = ${task.turnId}::uuid FOR UPDATE`);
  // Linked or not: a session made since the caller looked is found by it.
  const link = await openedLink(tx, task);
  return (
    link === undefined ||
    releaseReservation(tx, {
      id: link.id,
      workspaceId: link.workspace_id,
      openedByTs: task.openedByTs,
    })
  );
}

/** The link the task opened of its thread, whatever became of it since. */
async function openedLink(
  executor: Database,
  { thread, openedByTs }: PendingConversationTask,
) {
  const [link] = rowsOf<{ id: string; workspace_id: string }>(
    await executor.execute(sql`
      SELECT id, workspace_id FROM session_links
      WHERE installation_id = ${thread.installationId}::uuid
        AND channel_id = ${thread.channelId}
        AND thread_id = ${thread.threadTs}
        AND opened_by_ts = ${openedByTs}`),
  );
  return link;
}

/**
 * Records the effect and its line, within `tx`; false when recorded already,
 * or when an effect that opens nothing finds the task's session made.
 */
async function settleIn(
  tx: Database,
  task: PendingConversationTask,
  settled: SettledConversationTask,
  line: SlackNotice | null,
): Promise<boolean> {
  if (settled.effect === "opened") {
    // Before the turn, as an emergency stop takes the two.
    await holdSessionKey(tx, settled.sessionId);
  } else if (!(await releaseTaskLink(tx, task))) {
    return false;
  }
  const [written] = await recordTaskEffect(tx, task.turnId, settled.effect);
  await releaseKeptTurnRequest(tx, task.turnId);
  if (written === undefined) return false;
  if (settled.effect === "opened") {
    await recordOpenedSession(tx, task.turnId, settled.sessionId);
    if (task.floor) {
      const topicId = await taskThreadOf(tx, task);
      await threadWorks(tx, topicId, settled.sessionId);
      await placeTurnMessage(tx, task.turnId, topicId, "agent", sql`1`);
    } else {
      await withdrawForThreadWork(tx, task);
    }
  }
  const { appId } = task.thread;
  if (appId === null) return true;
  await tellEffect(
    tx,
    { ...task, at: { ...task.thread, appId } },
    stoppedTaskLine(settled.effect, written.stopped_by),
    line,
  );
  return true;
}

/**
 * The server's line on what became of a turn's decision on work, in the turn's
 * thread or the talk itself: the stop's, where one met it, once a thread.
 */
export async function tellEffect(
  tx: Database,
  task: {
    turnId: ConversationTurnId;
    workspaceId: string;
    agentId: string;
    floor: boolean;
    sources: StoredSourceSet | null;
    at: {
      appId: string;
      installationId: string;
      channelId: string;
      threadTs: string;
    };
  },
  stopped: SlackNoticeMessage | null,
  line: SlackNotice | null,
): Promise<void> {
  const told = stopped === null ? line : { message: stopped };
  if (told === null) return;
  const at = { ...task.at, threadTs: task.floor ? "" : task.at.threadTs };
  if (
    stopped !== null &&
    !(await threadOwedStopLine(tx, task.turnId, {
      ...at,
      agentId: task.agentId,
    }))
  ) {
    return;
  }
  const { message, count: _count, ...link } = told;
  const locale = await conversationTurnLocale(tx, task.turnId);
  await createPostgresSlackOutboxStore(tx).enqueue({
    workspaceId: task.workspaceId,
    agentId: task.agentId,
    appId: at.appId,
    installationId: at.installationId,
    kind: stopped === null ? "conversation_reply" : "emergency_stop_notice",
    channelId: at.channelId,
    threadTs: at.threadTs,
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    body: asWerftNotice({
      tells: message,
      text: SLACK_NOTICE_MESSAGES[locale][message],
      locale,
      ...link,
      ...(task.floor && { in_talk: true as const }),
    }),
    // One line per turn, as its answer would be.
    dedupeKey: conversationReplyDedupeKey(task.turnId),
    sources: stopped === null ? task.sources : null,
    // The stop's line is the server's own: a given-up turn's rows are not sent.
    conversationTurnId: stopped === null ? task.turnId : null,
  });
}

async function taskThreadOf(
  tx: Database,
  { floor, topicId, thread }: PendingConversationTask,
) {
  if (!floor) return topicId;
  const opened = await threadUnderPost(tx, topicId, {
    ...thread,
    ts: thread.threadTs,
  });
  // Its talk was hidden meanwhile, and is a thread from then on.
  return opened ?? topicId;
}

/** Takes back a thread's link a task reserved that never got its session. */
export async function dropUnopenedSessionLink(
  db: Database,
  link: { id: string; openedByTs: string },
): Promise<void> {
  await db.execute(sql`
    DELETE FROM session_links
    WHERE id = ${link.id}::uuid AND session_id IS NULL
      AND opened_by_ts = ${link.openedByTs}`);
}
