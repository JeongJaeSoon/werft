import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import {
  ROUTINE_TURN_TAKE_MS,
  type RoutineRunChoice,
  type RoutineRunTry,
  type RoutineRunTurns,
  type SecretBox,
  sealWithKey,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  conversationTurnQueueAad,
  conversationTurnQueueKey,
  lockTurnTopic,
} from "./conversation-turn-queue.ts";
import { takeWords } from "./work-reads.ts";

// A routine's run in its thread's line: a conversation turn of origin
// `routine_run` for routine `requester_id`, and its queue row, whose input
// id is the run's and whose attempt counts its tries. The server runs it at
// the front of the line with no model; no runtime is handed it.

const choiceOf = (
  decision: string | null,
  routedSessionId: string | null,
): RoutineRunChoice | null => {
  if (decision === "spawn_task") return { kind: "spawn" };
  if (decision === "route_to_task" && routedSessionId !== null) {
    return { kind: "route", sessionId: routedSessionId };
  }
  return null;
};

export function createPostgresRoutineRunTurns(
  db: Database,
  box: SecretBox,
): RoutineRunTurns {
  // Under the queue's shared lock and the topic's, as the queue changes its
  // rows.
  const onTopic = <T>(
    turnId: string,
    work: (tx: Database, topicId: string) => Promise<T>,
  ): Promise<T | null> =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
      );
      const [row] = rowsOf<{ topic_id: string }>(
        await tx.execute(sql`
          SELECT topic_id::text AS topic_id FROM conversation_turn_queue
          WHERE turn_id = ${turnId}::uuid`),
      );
      if (row === undefined) return null;
      await lockTurnTopic(tx, row.topic_id);
      return work(tx, row.topic_id);
    });

  return {
    async latest(runId) {
      const [row] = rowsOf<{
        turn_id: string;
        attempt: number;
        queue_state: string;
        state: RoutineRunTry["state"];
        end_reason: string | null;
        decision: string | null;
        routed_session_id: string | null;
        decided_at: number | null;
        task_effect: string | null;
      }>(
        await db.execute(sql`
          SELECT q.turn_id::text AS turn_id, q.attempt, q.state AS queue_state,
            t.state, coalesce(t.end_reason, q.outcome->>'reason') AS end_reason,
            t.decision, t.routed_session_id::text AS routed_session_id,
            -- decide stamps ended_at as the run decides at the front.
            CASE WHEN t.state = 'decided'
              THEN (extract(epoch FROM t.ended_at) * 1000)::float8
            END AS decided_at,
            t.task_effect
          FROM conversation_turn_queue q
          JOIN conversation_turns t ON t.id = q.turn_id
          WHERE q.input_id = ${runId}::uuid
          ORDER BY q.attempt DESC
          LIMIT 1`),
      );
      if (row === undefined) return null;
      return {
        turnId: row.turn_id,
        attempt: row.attempt,
        state: row.state,
        queued: row.queue_state === "queued",
        endReason: row.end_reason,
        choice: choiceOf(row.decision, row.routed_session_id),
        decidedAt: row.decided_at === null ? null : Number(row.decided_at),
        effect: row.task_effect,
      };
    },

    async queue(input) {
      const key = await conversationTurnQueueKey(box);
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
        );
        await lockTurnTopic(tx, input.topicId);
        const [before] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_turn_queue
            WHERE input_id = ${input.runId}::uuid
              AND attempt = ${input.attempt}`),
        );
        if (before !== undefined) return;
        const [stands] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM routines
            WHERE id = ${input.routineId}::uuid
              AND instructions = ${input.instructions}`),
        );
        if (stands === undefined) return;
        const turnId = crypto.randomUUID() as ConversationTurnId;
        await tx.execute(sql`
          INSERT INTO conversation_turns (id, workspace_id, agent_id,
            conversation_id, topic_id, origin, state, requester_kind,
            requester_id, release_id, slack_installation_id)
          VALUES (${turnId}::uuid, ${input.workspaceId}::uuid,
            ${input.agentId}::uuid, ${input.conversationId}::uuid,
            ${input.topicId}::uuid, 'routine_run', 'running', 'routine',
            ${input.routineId}, ${input.releaseId},
            ${input.installationId}::uuid)`);
        // It says what the routine does, to its thread's later turns too.
        const { routineId } = input;
        await takeWords(
          tx,
          { turnId },
          { sessions: [], routines: [routineId] },
        );
        // Sealed as the queue seals a turn, under its own row alone.
        const sealed = sealWithKey(
          key,
          conversationTurnQueueAad(turnId),
          JSON.stringify({ input: { id: input.runId, text: input.message } }),
        );
        const now = new Date(input.now).toISOString();
        await tx.execute(sql`
          INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
            topic_id, state, take_by, take_ms, usable_until, priority_class,
            requester_kind, requester_id, turn_nonce, turn_ciphertext,
            created_at)
          VALUES (${turnId}::uuid, ${input.runId}::uuid, ${input.attempt},
            ${input.topicId}::uuid, 'queued',
            ${now}::timestamptz + ${ROUTINE_TURN_TAKE_MS}::int * interval '1 millisecond',
            ${ROUTINE_TURN_TAKE_MS},
            -- As the queue keeps a turn's last lease time: a lease's length on.
            ${new Date(input.usableUntil).toISOString()}::timestamptz
              + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond',
            'scheduled', 'routine', ${input.routineId},
            ${sealed.nonce}, ${sealed.ciphertext}, ${now}::timestamptz)`);
      });
    },

    async atFront(turnId) {
      const front = await onTopic(turnId, async (tx, topicId) => {
        const [row] = rowsOf<{ front: boolean }>(
          await tx.execute(sql`
            SELECT q.state = 'queued'
              AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue ahead
                WHERE ahead.topic_id = q.topic_id AND ahead.seq < q.seq
                  AND ahead.state IN ('queued', 'leased'))
              -- A task or hand-off a turn before it decided goes first.
              AND NOT EXISTS (SELECT 1 FROM conversation_turns t
                WHERE t.topic_id = ${topicId}::uuid AND t.id <> q.turn_id
                  AND t.state = 'decided'
                  AND t.decision IN ('spawn_task', 'route_to_task')
                  AND t.task_effect IS NULL) AS front
            FROM conversation_turn_queue q
            WHERE q.turn_id = ${turnId}::uuid`),
        );
        return row?.front === true;
      });
      return front === true;
    },

    async decide(turnId, choice) {
      const decided = rowsOf(
        await db.execute(sql`
          UPDATE conversation_turns SET state = 'decided',
            decision = ${choice.kind === "spawn" ? "spawn_task" : "route_to_task"},
            routed_session_id = ${choice.kind === "route" ? choice.sessionId : null}::uuid,
            ended_at = clock_timestamp()
          WHERE id = ${turnId}::uuid AND state = 'running'
          RETURNING id`),
      );
      return decided.length > 0;
    },

    async reroute(turnId, sessionId) {
      const rerouted = rowsOf(
        await db.execute(sql`
          UPDATE conversation_turns SET decision = 'route_to_task',
            routed_session_id = ${sessionId}::uuid
          WHERE id = ${turnId}::uuid AND origin = 'routine_run'
            AND state = 'decided' AND decision = 'spawn_task'
            AND task_effect IS NULL
          RETURNING id`),
      );
      return rerouted.length > 0;
    },

    async settle(turnId, effect) {
      await onTopic(turnId, async (tx) => {
        await tx.execute(sql`
          UPDATE conversation_turns SET task_effect = ${effect}
          WHERE id = ${turnId}::uuid AND state = 'decided'
            AND task_effect IS NULL`);
        await leave(tx, turnId, { outcome: "completed", text: "" });
      });
    },

    async close(turnId, reason) {
      await onTopic(turnId, async (tx) => {
        await tx.execute(sql`
          UPDATE conversation_turns SET state = 'no_decision',
            ended_at = clock_timestamp(), end_reason = ${reason}
          WHERE id = ${turnId}::uuid AND state = 'running'`);
        await leave(tx, turnId, { outcome: "failed", reason });
      });
    },
  };
}

// The row leaves the line if it still waits there, and its sealed input with
// it; a lease waiting behind it is told.
async function leave(tx: Database, turnId: string, outcome: object) {
  const left = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_turn_queue SET state = 'ended',
        outcome = ${JSON.stringify(outcome)}::jsonb,
        ended_at = clock_timestamp(), turn_nonce = NULL,
        turn_ciphertext = NULL
      WHERE turn_id = ${turnId}::uuid AND state = 'queued'
      RETURNING turn_id`),
  );
  if (left.length > 0) {
    await notifyAfterCommit(tx, CONVERSATION_TURN_QUEUE_CHANNEL, turnId);
  }
}
