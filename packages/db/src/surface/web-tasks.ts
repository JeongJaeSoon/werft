import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  parseSessionId,
  type SlackNoticeMessage,
  type UserId,
  type WebSessionId,
} from "@werft-ai/contracts";
import {
  type ConversationTaskDraft,
  type PendingWebRoute,
  type PendingWebTask,
  type SecretBox,
  type StoredSourceSet,
  type WebTaskStore,
  webTaskKey,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  countTaskOpenFailure,
  keptTurnWords,
  lockedDeletedSource,
  lockedTopicHidden,
  placeTurnMessage,
  recordOpenedSession,
  recordRouteEffect,
  recordTaskEffect,
  releaseKeptTurnRequest,
  type StoppedScope,
  threadOfSession,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  holdSessionKey,
  lockConversationTurnInput,
  sessionMadeUnderKey,
  turnInputHanded,
  turnInputHandedAs,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { tellEffect } from "./conversation-tasks.ts";
import { stoppedTaskLine } from "./emergency-stop-hold.ts";
import { agentAppInstallJoin } from "./slack-input-mirrors.ts";
import { threadOfWebWork } from "./talk-threads.ts";

type WebAsk = PendingWebTask | PendingWebRoute;

/**
 * What a web message's decision on work reads and writes: `ConversationTasks`
 * and `ConversationRoutes` for a turn that has no Slack installation.
 */
export function createPostgresWebTasks(
  db: Database,
  secretKey: SecretBox,
): WebTaskStore {
  async function pending(turnId: ConversationTurnId, decision: SQL) {
    const [turn] = rowsOf<{
      workspace_id: string;
      agent_id: string;
      conversation_id: ConversationId;
      topic_id: ConversationTopicId;
      requester_id: UserId;
      input_id: ConversationInputId;
      web_session_id: WebSessionId | null;
      sources: StoredSourceSet | null;
      stopped: boolean;
      release_id: string | null;
      task_draft: ConversationTaskDraft | null;
      routed_session_id: string | null;
    }>(
      await db.execute(sql`
        SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
          t.requester_id, q.input_id, t.sources, t.release_id, t.task_draft,
          t.routed_session_id, t.given_up_at IS NOT NULL AS stopped,
          -- Only a sign-in of that person's own.
          (SELECT w.id FROM conversation_inputs i
           JOIN web_sessions w ON w.id = i.web_session_id
             AND w.user_id::text = t.requester_id
           WHERE i.id = q.input_id) AS web_session_id
        FROM conversation_turns t
        JOIN conversation_turn_queue q ON q.turn_id = t.id
        JOIN conversations c ON c.id = t.conversation_id AND c.kind = 'dm'
          AND c.person_user_id::text = t.requester_id
        WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
          AND t.requester_kind = 'user' AND t.slack_installation_id IS NULL
          AND t.topic_id IS NOT NULL AND t.state = 'decided'
          AND t.decision = ${decision} AND t.task_effect IS NULL`),
    );
    if (turn === undefined) return null;
    return {
      turn,
      ask: {
        turnId,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        inputId: turn.input_id,
        requesterUserId: turn.requester_id,
        webSessionId: turn.web_session_id,
        sources: turn.sources,
        stopped: turn.stopped,
      },
    };
  }

  /** The line goes where the message is in Slack; it is on no web alone. */
  async function tell(
    tx: Database,
    ask: WebAsk,
    effect: Parameters<typeof stoppedTaskLine>[0],
    stoppedBy: StoppedScope | null,
    line: SlackNoticeMessage | null,
  ) {
    const [at] = rowsOf<{
      floor: boolean;
      app_id: string;
      installation_id: string;
      channel_id: string;
      thread_ts: string;
    }>(
      await tx.execute(sql`
        SELECT tp.floor, a.id AS app_id, inst.id AS installation_id,
          i.slack_channel_id AS channel_id,
          coalesce(tp.slack_thread_ts, i.slack_ts) AS thread_ts
        FROM conversation_inputs i
        JOIN conversation_topics tp ON tp.id = ${ask.topicId}::uuid
        ${agentAppInstallJoin({
          workspaceId: sql`i.workspace_id`,
          agentId: sql`i.agent_id`,
          teamId: sql`i.slack_team_id`,
        })}
        WHERE i.id = ${ask.inputId}::uuid AND i.slack_ts IS NOT NULL`),
    );
    if (at === undefined) return;
    await tellEffect(
      tx,
      {
        ...ask,
        floor: at.floor,
        at: {
          appId: at.app_id,
          installationId: at.installation_id,
          channelId: at.channel_id,
          threadTs: at.thread_ts,
        },
      },
      stoppedTaskLine(effect, stoppedBy),
      line === null ? null : { message: line },
    );
  }

  const handOf = (route: PendingWebRoute) => ({
    workspaceId: route.workspaceId,
    sessionId: parseSessionId(route.sessionId),
    turnId: route.turnId,
  });
  const handed = (route: PendingWebRoute) => turnInputHanded(handOf(route));

  const store: WebTaskStore = {
    async pendingTask(turnId) {
      const found = await pending(turnId, sql`'spawn_task'`);
      const draft = found?.turn.task_draft ?? null;
      return found === null || draft === null
        ? null
        : { ...found.ask, releaseId: found.turn.release_id, draft };
    },

    async pendingRoute(turnId) {
      const found = await pending(turnId, sql`'route_to_task'`);
      const sessionId = found?.turn.routed_session_id ?? null;
      return found === null || sessionId === null
        ? null
        : { ...found.ask, sessionId };
    },

    sourceDeleted: (ask) =>
      db.transaction(
        async (tx) =>
          (await lockedDeletedSource(tx, {
            workspaceId: ask.workspaceId,
            sessionId: null,
            sources: ask.sources,
            throughTurn: null,
          })) !== null || (await lockedTopicHidden(tx, ask.topicId)),
      ),

    request: (turnId) => keptTurnWords(db, secretKey, turnId),

    madeSession: (task) =>
      sessionMadeUnderKey(db, {
        principal: task.workspaceId,
        key: webTaskKey(task.turnId),
      }),

    async handed(route) {
      const [row] = rowsOf<{ handed: boolean }>(
        await db.execute(sql`SELECT ${handed(route)} AS handed`),
      );
      return row?.handed === true;
    },

    settleTask: (task, settled, line) =>
      db.transaction(async (tx) => {
        const { effect } = settled;
        // Before the turn, as an emergency stop takes the two.
        if (effect === "opened") await holdSessionKey(tx, settled.sessionId);
        const [written] = await recordTaskEffect(tx, task.turnId, effect);
        await releaseKeptTurnRequest(tx, task.turnId);
        if (written === undefined) return false;
        if (effect === "opened") {
          const { sessionId } = settled;
          await recordOpenedSession(tx, task.turnId, sessionId);
          const topicId = await threadOfWebWork(tx, { ...task, sessionId });
          await placeTurnMessage(tx, task.turnId, topicId, "agent", sql`1`);
        }
        await tell(tx, task, effect, written.stopped_by, line);
        return true;
      }),

    settleRoute: (route, effect, line) =>
      db.transaction(async (tx) => {
        // After a hand-off of this turn writing its input.
        await lockConversationTurnInput(tx, route);
        const [written] = await recordRouteEffect(
          tx,
          route.turnId,
          effect,
          handed(route),
        );
        await releaseKeptTurnRequest(tx, route.turnId);
        if (written === undefined) return false;
        if (effect === "routed") {
          await placeTurnMessage(
            tx,
            route.turnId,
            await threadOfSession(tx, route.topicId, route.sessionId),
            "agent",
            turnInputHandedAs(handOf(route)),
          );
        }
        await tell(tx, route, effect, written.stopped_by, line);
        return true;
      }),

    async giveUp(task, limit) {
      const tried = await countTaskOpenFailure(db, task.turnId, limit);
      if (!tried?.spent || (await store.madeSession(task)) !== null) {
        return false;
      }
      return store.settleTask(task, { effect: "failed" }, "taskFailed");
    },
  };
  return store;
}
