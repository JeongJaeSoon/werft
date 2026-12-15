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
  FollowUpListed,
  FollowUpRecord,
  FollowUpStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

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

/** Ends the pending one the target names, once; null when none is pending. */
async function cancelPending(
  tx: Database,
  input: FollowUpCancelInput,
): Promise<FollowUpRecord | null> {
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
}

type ListedRow = FollowUpRow & {
  cursor_at: string;
  closed: boolean;
  team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
};

// A channel no binding calls public is held closed, as a DM is: as the
// conversation turns' list reads it.
const listedRows = (where: SQL, tail: SQL = sql``) => sql`
  SELECT f.*, f.created_at::text AS cursor_at,
    (c.kind <> 'channel'
      OR ${channelKindOf(sql`c`)} IS DISTINCT FROM 'public_channel') AS closed,
    tp.slack_team_id AS team_id, tp.slack_channel_id AS channel_id,
    tp.slack_thread_ts AS thread_ts
  FROM conversation_follow_ups f
  JOIN conversations c ON c.id = f.conversation_id
  JOIN conversation_topics tp ON tp.id = f.topic_id
  WHERE ${where}
  ${tail}`;

function listedOf(row: ListedRow): FollowUpListed {
  return {
    ...recordOf(row),
    closed: row.closed,
    thread:
      row.team_id === null || row.channel_id === null || row.thread_ts === null
        ? null
        : { teamId: row.team_id, channelId: row.channel_id, ts: row.thread_ts },
  };
}

async function findListed(tx: Database, workspaceId: string, id: string) {
  const [row] = rowsOf<ListedRow>(
    await tx.execute(
      listedRows(
        sql`f.id = ${id}::uuid AND f.workspace_id = ${workspaceId}::uuid`,
      ),
    ),
  );
  return row === undefined ? null : listedOf(row);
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
        return cancelPending(tx, input);
      }),
    cancelAudited: (input, audit) =>
      db.transaction(async (tx) => {
        const cancelled = await cancelPending(tx, {
          workspaceId: input.workspaceId,
          target: { id: input.id },
          by: { kind: "person", userId: input.userId },
        });
        const followUp = await findListed(tx, input.workspaceId, input.id);
        if (followUp === null) return null;
        if (cancelled === null) return { followUp, receiptId: null };
        const receiptId = await writeSucceededReceipt(tx, audit.principal, {
          id: audit.receiptId,
          operation: "cancel_follow_up",
          resource: { kind: "agent", id: followUp.agentId },
          workspaceId: input.workspaceId,
          result: {
            follow_up_id: followUp.id,
            conversation_id: followUp.conversationId,
            state_before: "pending",
            state_after: followUp.state,
          },
        });
        return { followUp, receiptId };
      }),
    find: (workspaceId, id) => findListed(db, workspaceId, id),
    async conversations(workspaceId, agentId) {
      const rows = rowsOf<{
        conversation_id: ConversationId;
        closed: boolean;
        pending: string | number;
      }>(
        await db.execute(sql`
          SELECT f.conversation_id,
            (c.kind <> 'channel'
              OR ${channelKindOf(sql`c`)} IS DISTINCT FROM 'public_channel')
              AS closed,
            count(*) FILTER (WHERE f.state = 'pending') AS pending
          FROM conversation_follow_ups f
          JOIN conversations c ON c.id = f.conversation_id
          WHERE f.workspace_id = ${workspaceId}::uuid
            AND f.agent_id = ${agentId}::uuid
          GROUP BY f.conversation_id, c.id`),
      );
      return rows.map((row) => ({
        conversationId: row.conversation_id,
        closed: row.closed,
        pending: Number(row.pending),
      }));
    },
    async page(input) {
      const cursor = input.cursor ? decodeCreatedAtCursor(input.cursor) : null;
      const where = [
        sql`f.workspace_id = ${input.workspaceId}::uuid`,
        sql`f.agent_id = ${input.agentId}::uuid`,
      ];
      if (input.state === "pending") where.push(sql`f.state = 'pending'`);
      if (input.state === "ended") where.push(sql`f.state <> 'pending'`);
      if (input.conversationIds !== null) {
        if (input.conversationIds.length === 0) {
          return { items: [], nextCursor: null };
        }
        where.push(
          sql`f.conversation_id IN (${sql.join(
            input.conversationIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      }
      if (cursor !== null) {
        where.push(
          sql`(f.created_at, f.id) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`,
        );
      }
      const rows = rowsOf<ListedRow>(
        await db
          .execute(
            listedRows(
              sql.join(where, sql` AND `),
              sql`ORDER BY f.created_at DESC, f.id DESC
              LIMIT ${input.limit + 1}`,
            ),
          )
          .catch(rethrowCursorCastError),
      );
      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        items: page.map(listedOf),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeCreatedAtCursor({ created_at: last.cursor_at, id: last.id })
            : null,
      };
    },
  };
}
