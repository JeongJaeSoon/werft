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
  EMPTY_SOURCE_SET,
  type PendingWebRoute,
  type PendingWebTask,
  type SecretBox,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  type WebTaskStore,
  webTaskKey,
  withDirectSources,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  countTaskOpenFailure,
  draftMemoryRead,
  keptTurnWords,
  lockedDeletedSource,
  lockedTopicHidden,
  openedInNoThread,
  placeTurnMessage,
  recordOpenedSession,
  recordRouteEffect,
  recordTaskDraft,
  recordTaskEffect,
  releaseKeptTurnRequest,
  type StoppedScope,
  sessionOpenedBy,
  threadOfSession,
  webTaskDrafted,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  holdSessionKey,
  lockConversationTurnInput,
  sessionMadeUnderKey,
  turnInputHanded,
  turnInputHandedAs,
  untakenFilesOf,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { tellEffect } from "./conversation-tasks.ts";
import { stoppedTaskLine } from "./emergency-stop-hold.ts";
import {
  type LateAsk,
  lateAsksOf,
  lockLateWork,
  workLate,
} from "./late-work.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import { agentAppInstallJoin } from "./slack-input-mirrors.ts";
import { threadOfWebWork } from "./talk-threads.ts";

type WebAsk = PendingWebTask | PendingWebRoute;

/** How far back in the talk a new thread looks for files no work took. */
const FILES_FROM_MESSAGES = 12;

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
      conversation_kind: PendingWebTask["conversationKind"];
      topic_id: ConversationTopicId;
      requester_id: UserId;
      input_id: ConversationInputId;
      web_session_id: WebSessionId | null;
      sources: StoredSourceSet | null;
      stopped: boolean;
      late: boolean;
      release_id: string | null;
      task_draft: ConversationTaskDraft | null;
      routed_session_id: string | null;
      trace_context: string | null;
      time_zone: string | null;
    }>(
      await db.execute(sql`
        SELECT t.workspace_id, t.agent_id, t.conversation_id,
          c.kind AS conversation_kind, t.topic_id,
          t.requester_id, q.input_id, t.sources, t.release_id, t.task_draft,
          t.routed_session_id, t.given_up_at IS NOT NULL AS stopped,
          ${workLate(sql`t`)} AS late,
          t.trace_context, i.time_zone,
          -- Only a sign-in of that person's own.
          (SELECT w.id FROM web_sessions w
           WHERE w.id = i.web_session_id
             AND w.user_id::text = t.requester_id) AS web_session_id
        FROM conversation_turns t
        JOIN conversation_turn_queue q ON q.turn_id = t.id
        LEFT JOIN conversation_inputs i ON i.id = q.input_id
        JOIN conversations c ON c.id = t.conversation_id
          AND (c.kind = 'team' OR (c.kind = 'dm'
            AND c.person_user_id::text = t.requester_id))
        WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
          AND t.requester_kind = 'user' AND t.slack_installation_id IS NULL
          AND t.topic_id IS NOT NULL AND t.state = 'decided'
          AND t.decision = ${decision} AND (t.task_effect IS NULL
            OR ${openedInNoThread(sql`t`, sql`q.input_id`)})`),
    );
    if (turn === undefined) return null;
    return {
      turn,
      ask: {
        turnId,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        conversationKind: turn.conversation_kind,
        topicId: turn.topic_id,
        inputId: turn.input_id,
        requesterUserId: turn.requester_id,
        webSessionId: turn.web_session_id,
        sources: turn.sources,
        traceContext: turn.trace_context,
        timeZone: turn.time_zone,
        stopped: turn.stopped,
        late: turn.late,
      },
    };
  }

  /**
   * The files new work is given: the message's, and those of the person's
   * messages just before it that no work took. Each message a file is from is
   * among what the work came from, so that its deletion takes the file along.
   */
  async function filesBefore({
    inputId,
    sources,
  }: Pick<WebAsk, "inputId" | "sources">) {
    const messages = rowsOf<{
      id: ConversationInputId;
      team_id: string | null;
      channel_id: string | null;
      ts: string | null;
    }>(
      await db.execute(sql`
        SELECT id, slack_team_id AS team_id, slack_channel_id AS channel_id,
          slack_ts AS ts
        FROM (
          SELECT i.* FROM conversation_inputs i
          JOIN conversation_inputs asked ON asked.topic_id = i.topic_id
            AND asked.id = ${inputId}::uuid
          WHERE i.seq <= asked.seq AND i.requester_kind = 'user'
            AND i.requester_id = asked.requester_id
          ORDER BY i.seq DESC LIMIT ${FILES_FROM_MESSAGES}) newest
        ORDER BY seq`),
    );
    const files = await untakenFilesOf(
      db,
      messages.map(({ id }) => id),
    );
    const from = messages.filter(({ id }) =>
      files.some((file) => file.inputId === id),
    );
    return {
      fileIds: files.map(({ id }) => id),
      sources:
        from.length === 0
          ? sources
          : storedSourceSet(
              withDirectSources(
                sources === null ? EMPTY_SOURCE_SET : sourceSetOf(sources),
                from.map(({ id, team_id, channel_id, ts }) => ({
                  inputId: id,
                  place:
                    team_id && channel_id && ts
                      ? { teamId: team_id, channelId: channel_id, ts }
                      : null,
                })),
              ),
            ),
    };
  }

  /** The line goes where the message is in Slack; it is on no web alone. */
  async function tell(
    tx: Database,
    ask: WebAsk,
    effect: Parameters<typeof stoppedTaskLine>[0],
    written: { stopped_by: StoppedScope | null; told_late: boolean },
    line: SlackNoticeMessage | null,
    late: readonly LateAsk[],
  ) {
    if (written.told_late) return;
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
      stoppedTaskLine(effect, written.stopped_by),
      line === null ? null : { message: line },
      late,
    );
  }

  const taskSession = async (executor: Database, task: PendingWebTask) =>
    (await sessionOpenedBy(executor, task.turnId)) ??
    (await sessionMadeUnderKey(executor, {
      principal: task.workspaceId,
      key: webTaskKey(task.turnId),
    }));

  /** The work the turn opened is in a thread, and its message with it. */
  async function placeWork(
    tx: Database,
    task: PendingWebTask,
    sessionId: string,
  ) {
    const topicId = await threadOfWebWork(tx, { ...task, sessionId });
    await placeTurnMessage(tx, task.turnId, topicId, "agent", sql`1`);
  }

  const lateOf = async (ask: WebAsk, line: SlackNoticeMessage | null) =>
    line === "taskLate" ? lateAsksOf(db, ask) : [];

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
      if (found === null || draft === null) return null;
      const { ask, turn } = found;
      return {
        ...ask,
        ...(await filesBefore(ask)),
        releaseId: turn.release_id,
        draft,
        drafted: draft.unclear === true ? await webTaskDrafted(db, ask) : null,
      };
    },

    async pendingRoute(turnId) {
      const found = await pending(turnId, sql`'route_to_task'`);
      const sessionId = found?.turn.routed_session_id ?? null;
      if (found === null || sessionId === null) return null;
      const { ask } = found;
      const files = await untakenFilesOf(db, [ask.inputId]);
      return { ...ask, fileIds: files.map(({ id }) => id), sessionId };
    },

    sourceDeleted: (ask) =>
      db.transaction(
        async (tx) =>
          (await lockedDeletedSource(tx, {
            workspaceId: ask.workspaceId,
            sessionId: null,
            sources: ask.drafted?.sources ?? ask.sources,
            throughTurn: null,
          })) !== null || (await lockedTopicHidden(tx, ask.topicId)),
      ),

    request: (turnId) => keptTurnWords(db, secretKey, turnId),

    madeSession: (task) => taskSession(db, task),

    async handed(route) {
      const [row] = rowsOf<{ handed: boolean }>(
        await db.execute(sql`SELECT ${handed(route)} AS handed`),
      );
      return row?.handed === true;
    },

    async settleTask(task, settled, line) {
      const late = await lateOf(task, line);
      return db.transaction(async (tx) => {
        const { effect } = settled;
        if (line === "taskLate") await lockLateWork(tx, task.topicId);
        if (effect === "opened") {
          // Before the turn, as an emergency stop takes the two.
          await holdSessionKey(tx, settled.sessionId);
        } else {
          // Held against a session create for the task, which shares it: what
          // is read after is the last word on whether there is one.
          await tx.execute(sql`
            SELECT 1 FROM conversation_turns
            WHERE id = ${task.turnId}::uuid FOR UPDATE`);
          if ((await taskSession(tx, task)) !== null) return false;
        }
        const [written] = await recordTaskEffect(
          tx,
          task.turnId,
          effect,
          effect === "opened" ? null : settled.refused,
        );
        await releaseKeptTurnRequest(tx, task.turnId);
        if (written === undefined) {
          if (effect !== "opened") return false;
          const unplaced = rowsOf(
            await tx.execute(sql`
              SELECT 1 FROM conversation_turns t WHERE t.id = ${task.turnId}::uuid
                AND ${openedInNoThread(sql`t`, sql`${task.inputId}::uuid`)}
              FOR UPDATE`),
          );
          if (unplaced.length > 0) await placeWork(tx, task, settled.sessionId);
          return false;
        }
        if (effect === "opened") {
          await recordOpenedSession(tx, task.turnId, settled.sessionId);
          await placeWork(tx, task, settled.sessionId);
        }
        await tell(tx, task, effect, written, line, late);
        return true;
      });
    },

    async settleRoute(route, effect, line) {
      const late = await lateOf(route, line);
      return db.transaction(async (tx) => {
        if (line === "taskLate") await lockLateWork(tx, route.topicId);
        // After a hand-off of this turn writing its input.
        await lockConversationTurnInput(tx, route);
        const [written] = await recordRouteEffect(
          tx,
          route.turnId,
          effect,
          handed(route),
          line === "taskLate" ? "late" : null,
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
        await tell(tx, route, effect, written, line, late);
        return true;
      });
    },

    offerDraft: ({ turnId, drafted }, draft) =>
      db.transaction(async (tx) => {
        await recordTaskDraft(tx, turnId, { ...draft, ...drafted });
        await releaseKeptTurnRequest(tx, turnId);
      }),

    readsItsMemory: (task, standings) =>
      draftMemoryRead(
        db,
        task,
        task.drafted.sources,
        standings,
        slackSessionPlaceParticipation,
      ),

    async giveUp(task, limit) {
      const tried = await countTaskOpenFailure(db, task.turnId, limit);
      if (!tried?.spent || (await store.madeSession(task)) !== null) {
        return false;
      }
      return store.settleTask(
        task,
        { effect: "failed", refused: "failed" },
        "taskFailed",
      );
    },
  };
  return store;
}
