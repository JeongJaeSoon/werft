import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  UserId,
} from "@werft-ai/contracts";
import {
  type FollowUpEndReason,
  type FollowUpState,
  followUpDueAt,
} from "@werft-ai/contracts/follow-ups";
import type {
  FollowUpCancelInput,
  FollowUpRecord,
  FollowUpStore,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type FollowUpRow = {
  id: string;
  workspace_id: string;
  agent_id: string;
  conversation_id: ConversationId;
  topic_id: ConversationTopicId;
  armed_turn_id: ConversationTurnId;
  asked_by_kind: "user" | "slack_user";
  asked_by_id: string;
  source_ts: string;
  due_at: Date | string;
  note: string | null;
  state: FollowUpState;
  end_reason: FollowUpEndReason | null;
  ended_by_user_id: UserId | null;
  woken_turn_id: ConversationTurnId | null;
  created_at: Date | string;
  ended_at: Date | string | null;
};

const ms = (at: Date | string) => new Date(at).getTime();

function recordOf(row: FollowUpRow): FollowUpRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    topicId: row.topic_id,
    armedTurnId: row.armed_turn_id,
    askedBy: { kind: row.asked_by_kind, id: row.asked_by_id },
    sourceTs: row.source_ts,
    dueAt: ms(row.due_at),
    note: row.note,
    state: row.state,
    endReason: row.end_reason,
    endedByUserId: row.ended_by_user_id,
    wokenTurnId: row.woken_turn_id,
    createdAt: ms(row.created_at),
    endedAt: row.ended_at === null ? null : ms(row.ended_at),
  };
}

// Sets and cancels in one thread wait on each other, so a set that finds the
// pending one replaces it rather than meeting the unique index.
const lockThread = (topicId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${`conversation_follow_ups:${topicId}`}, 0))`;

function cancelTarget(target: FollowUpCancelInput["target"]) {
  return "id" in target
    ? sql`id = ${target.id}::uuid`
    : sql`agent_id = ${target.agentId}::uuid AND topic_id = ${target.topicId}::uuid`;
}

export function createPostgresFollowUpStore(db: Database): FollowUpStore {
  return {
    armAtomic: (input) =>
      db.transaction(async (tx) => {
        const [turn] = rowsOf<{
          agent_id: string;
          topic_id: string;
          now: Date | string;
        }>(
          await tx.execute(sql`
            SELECT agent_id, topic_id, now() AS now FROM conversation_turns
            WHERE id = ${input.armedTurnId}::uuid
              AND workspace_id = ${input.workspaceId}::uuid`),
        );
        if (turn === undefined) return { outcome: "unknown_turn" };
        const now = ms(turn.now);
        const dueAt = followUpDueAt(now, input.afterMinutes);
        if (dueAt === null) return { outcome: "bad_time" };
        await tx.execute(lockThread(turn.topic_id));
        const [replaced] = rowsOf<{ note: string }>(
          await tx.execute(sql`
            UPDATE conversation_follow_ups f
            SET state = 'replaced', note = NULL, ended_at = now()
            FROM conversation_follow_ups prev
            WHERE f.id = prev.id AND f.state = 'pending'
              AND f.agent_id = ${turn.agent_id}::uuid
              AND f.topic_id = ${turn.topic_id}::uuid
            RETURNING prev.note`),
        );
        const [armed] = rowsOf<FollowUpRow>(
          await tx.execute(sql`
            INSERT INTO conversation_follow_ups (
              id, workspace_id, agent_id, conversation_id, topic_id,
              armed_turn_id, asked_by_kind, asked_by_id, source_ts, due_at,
              note, state
            )
            SELECT ${input.id}::uuid, workspace_id, agent_id, conversation_id,
              topic_id, id, ${input.askedBy.kind}, ${input.askedBy.id},
              ${input.sourceTs},
              now() + ${dueAt.getTime() - now} * interval '1 millisecond',
              ${input.note}, 'pending'
            FROM conversation_turns WHERE id = ${input.armedTurnId}::uuid
            RETURNING *`),
        );
        if (armed === undefined) throw new Error("follow-up not written");
        return {
          outcome: "armed",
          followUp: recordOf(armed),
          replacedNote: replaced?.note ?? null,
        };
      }),
    cancelAtomic: (input) =>
      db.transaction(async (tx) => {
        if (!("id" in input.target)) {
          await tx.execute(lockThread(input.target.topicId));
        }
        const by =
          input.by.kind === "person"
            ? { reason: "cancelled_by_person", userId: input.by.userId }
            : { reason: "cancelled_by_agent", userId: null };
        const [cancelled] = rowsOf<FollowUpRow>(
          await tx.execute(sql`
            UPDATE conversation_follow_ups
            SET state = 'cancelled', note = NULL, ended_at = now(),
              end_reason = ${by.reason},
              ended_by_user_id = ${by.userId}::uuid
            WHERE workspace_id = ${input.workspaceId}::uuid
              AND state = 'pending' AND ${cancelTarget(input.target)}
            RETURNING *`),
        );
        return cancelled === undefined ? null : recordOf(cancelled);
      }),
  };
}
