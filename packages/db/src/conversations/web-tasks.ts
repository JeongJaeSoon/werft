import type {
  ConversationId,
  ConversationInputId,
  ConversationTopicId,
} from "@werft-ai/contracts";
import type {
  ConversationTaskDraft,
  PendingWebTask,
  SettledWebTask,
  StoredSourceSet,
  WebTaskStore,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { MemoryReaders } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  condition,
  holdSessionKey,
  joinOn,
  leftJoinSession,
  sessionOfRequestInput,
  untakenFilesOf,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { releaseKeptTurnRequest } from "./conversation-turn-queue.ts";
import {
  countTaskOpenFailure,
  recordTaskEffect,
} from "./conversation-turns.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { lockedTopicHidden } from "./hidden-conversations.ts";
import { inputTexts } from "./input-texts.ts";
import { recordOpenedSession } from "./turn-sessions.ts";
import { draftMemoryRead, webTaskDrafted } from "./web-task-drafts.ts";

/**
 * `PendingWebTask.sawTheirsAlone`. Every turn of the topic answers for itself,
 * since a later one is given what an earlier one said: it was the person's
 * from the console, came of console messages alone, read with no tool and was
 * handed no memory, whose lines no one source tells of. The engagements a
 * turn is given are the whole DM's, and memory a session reads is the
 * agent's. What cannot be told is not theirs.
 */
async function sawTheirsAlone(
  db: Database,
  turn: {
    agent_id: string;
    conversation_id: ConversationId;
    topic_id: ConversationTopicId;
  },
): Promise<boolean> {
  const [row] = rowsOf<{ theirs: boolean }>(
    await db.execute(sql`
      SELECT NOT EXISTS (
        SELECT 1 FROM conversation_turns ct
        LEFT JOIN conversation_turn_permits p ON p.turn_id = ct.id
        WHERE ct.topic_id = ${turn.topic_id}::uuid
          -- A console message's own row: its text, as its person wrote it.
          AND ct.origin <> 'web_input'
          AND NOT (
            ct.origin = 'm2' AND ct.requester_kind = 'user'
            AND ct.slack_installation_id IS NULL
            AND COALESCE(jsonb_array_length(ct.sources -> 'direct') > 0
              AND NOT jsonb_path_exists(ct.sources,
                '$.*[*] ? (!exists(@.input_id) || exists(@.ts))'), false)
            -- One that ended before it called its model saw nothing.
            AND (p.turn_id IS NULL AND ct.state = 'no_decision' OR COALESCE(
              p.read_tools = '{}' AND NOT p.read_internal
              AND ct.memory_folder_ids = '{}', false))
            AND NOT EXISTS (SELECT 1 FROM conversation_turn_channel_reads cr
              WHERE cr.turn_id = ct.id))
      ) AND NOT EXISTS (
        SELECT 1 FROM conversation_inputs i
        JOIN conversation_topics t ON t.id = i.topic_id
        WHERE t.conversation_id = ${turn.conversation_id}::uuid
          AND i.client_message_id IS NULL
      ) AND NOT EXISTS (
        SELECT 1 FROM conversation_engagements e
        ${leftJoinSession("e.session_id")}
        LEFT JOIN conversation_turns ct ON ct.id = e.conversation_turn_id
        WHERE COALESCE(s.parent_conversation_id, ct.conversation_id)
          = ${turn.conversation_id}::uuid
      ) AND NOT EXISTS (
        SELECT 1 FROM memory_documents WHERE agent_id = ${turn.agent_id}::uuid
      ) AS theirs`),
  );
  return row?.theirs === true;
}

/** What a web message's spawn_task decision reads and writes. */
export function createWebTasksWith(
  db: Database,
  readers: MemoryReaders,
): WebTaskStore {
  /** Turn 1's request names the message it was asked in. */
  const madeSession = (
    on: Database,
    { conversationId, agentId, inputId }: PendingWebTask,
  ) =>
    sessionOfRequestInput(on, conversationId, {
      join: (requestInputId) =>
        joinOn(
          sql`JOIN conversation_inputs i ON i.id::text = ${requestInputId}`,
        ),
      matches: condition(
        sql`i.agent_id = ${agentId}::uuid AND i.id = ${inputId}::uuid`,
      ),
    });

  const settle = (task: PendingWebTask, settled: SettledWebTask) =>
    db.transaction(async (tx) => {
      if (settled.effect === "opened") {
        // Before the turn, as an emergency stop takes the two.
        await holdSessionKey(tx, settled.sessionId);
      } else if ((await madeSession(tx, task)) !== null) {
        return false;
      }
      const [written] = await recordTaskEffect(tx, task.turnId, settled.effect);
      await releaseKeptTurnRequest(tx, task.turnId);
      if (written === undefined) return false;
      if (settled.effect === "opened") {
        await recordOpenedSession(tx, task.turnId, settled.sessionId);
      } else if (settled.refused !== null) {
        await tx.execute(sql`
          UPDATE conversation_turns SET task_refused = ${settled.refused}
          WHERE id = ${task.turnId}::uuid`);
      }
      return true;
    });

  return {
    async pending(turnId) {
      const [turn] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        conversation_id: ConversationId;
        topic_id: ConversationTopicId;
        requester_id: string;
        input_id: ConversationInputId;
        release_id: string | null;
        task_draft: ConversationTaskDraft | null;
        sources: StoredSourceSet | null;
        trace_context: string | null;
        time_zone: string | null;
        stopped: boolean;
      }>(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
            i.requester_id, i.id AS input_id, t.release_id, t.task_draft,
            t.sources, t.trace_context, i.time_zone,
            t.given_up_at IS NOT NULL AS stopped
          FROM conversation_turns t
          JOIN conversation_turn_queue q ON q.turn_id = t.id
          JOIN conversation_inputs i ON i.id = q.input_id
            AND i.topic_id = t.topic_id AND i.client_message_id IS NOT NULL
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
            AND t.slack_installation_id IS NULL
            AND t.requester_kind = 'user' AND i.requester_kind = 'user'
            AND t.state = 'decided' AND t.decision = 'spawn_task'
            AND t.task_effect IS NULL`),
      );
      if (turn === undefined || turn.task_draft === null) return null;
      const upToNow = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT i.id FROM conversation_inputs i
          JOIN conversation_inputs asked ON asked.topic_id = i.topic_id
            AND asked.id = ${turn.input_id}::uuid
          WHERE i.seq <= asked.seq AND i.requester_kind = 'user'
            AND i.requester_id = asked.requester_id
          ORDER BY i.seq`),
      ).map(({ id }) => id);
      return {
        turnId,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        inputId: turn.input_id,
        requesterUserId: turn.requester_id,
        requestText:
          (await inputTexts(db, [turn.input_id])).get(turn.input_id) ?? null,
        fileIds: await untakenFilesOf(db, upToNow),
        releaseId: turn.release_id,
        draft: turn.task_draft,
        sources: turn.sources,
        sawTheirsAlone: await sawTheirsAlone(db, turn),
        drafted:
          turn.task_draft.unclear === true
            ? await webTaskDrafted(db, {
                turnId,
                workspaceId: turn.workspace_id,
                agentId: turn.agent_id,
                conversationId: turn.conversation_id,
                topicId: turn.topic_id,
                requesterUserId: turn.requester_id,
              })
            : null,
        traceContext: turn.trace_context,
        timeZone: turn.time_zone,
        stopped: turn.stopped,
      };
    },

    sourceDeleted: (task) =>
      db.transaction(
        async (tx) =>
          (await lockedDeletedSource(tx, {
            workspaceId: task.workspaceId,
            sessionId: null,
            sources: task.drafted?.sources ?? task.sources,
            throughTurn: null,
          })) !== null || (await lockedTopicHidden(tx, task.topicId)),
      ),

    madeSession: (task) => madeSession(db, task),

    settle,

    offerDraft: ({ turnId, drafted }, { body, repository }) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO web_task_drafts (turn_id, body, repository, sources)
          VALUES (${turnId}::uuid, ${body}, ${repository},
            ${JSON.stringify(drafted.sources)}::jsonb)
          ON CONFLICT (turn_id) DO NOTHING`);
        await releaseKeptTurnRequest(tx, turnId);
      }),

    readsItsMemory: (task, standings) =>
      draftMemoryRead(db, task, task.drafted.sources, standings, readers),

    async giveUp(task, limit) {
      // Counted on its own, so no row is held under the lock taken below.
      const tried = await countTaskOpenFailure(db, task.turnId, limit);
      if (!tried?.spent) return false;
      return settle(task, { effect: "failed", refused: "failed" });
    },
  };
}
