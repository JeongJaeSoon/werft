import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  SLACK_USER_KIND_VALUES,
  type SlackUserKind,
  type UserId,
} from "@werft-ai/contracts";
import {
  type FollowUpEndReason,
  type FollowUpState,
  followUpDueAt,
} from "@werft-ai/contracts/follow-ups";
import type {
  FollowUpCancel,
  FollowUpCancelInput,
  FollowUpListed,
  FollowUpRecord,
  FollowUpStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  lockTurnTopic,
} from "./conversation-turn-queue.ts";
import { followUpWakes } from "./follow-up-wake.ts";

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
  held_at: Date | string | null;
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
    heldAt: row.held_at === null ? null : ms(row.held_at),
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

// What a cancel ends a try with: the turn's reason and its queue row's.
const CANCELLED_TRY = "interrupted";

/**
 * Ends the try of a follow-up that has not started: one waiting in its
 * thread's line, or written and not queued yet, which the queue then finds
 * ended. One a runtime holds is left to run. Under the queue's shared lock
 * and the topic's, as a lease takes a turn, so a turn is ended here or
 * handed out, never both; its permit before the turn, as a turn's end takes
 * them.
 */
async function stopUnstartedTry(
  tx: Database,
  followUp: { id: string; topic_id: string; woken_turn_id: string | null },
): Promise<FollowUpCancel["turn"]> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
  );
  await lockTurnTopic(tx, followUp.topic_id);
  const [open] = rowsOf<{ turn_id: string; state: string }>(
    await tx.execute(sql`
      SELECT turn_id::text AS turn_id, state FROM conversation_turn_queue
      WHERE input_id = ${followUp.id}::uuid AND state IN ('queued', 'leased')
      ORDER BY attempt DESC
      LIMIT 1`),
  );
  if (open?.state === "leased") return "already_started";
  const [unqueued] =
    open !== undefined || followUp.woken_turn_id === null
      ? []
      : rowsOf<{ id: string }>(
          await tx.execute(sql`
            SELECT t.id::text AS id FROM conversation_turns t
            WHERE t.id = ${followUp.woken_turn_id}::uuid
              AND t.state = 'running'
              AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
                WHERE q.turn_id = t.id)`),
        );
  const turnId = open?.turn_id ?? unqueued?.id;
  if (turnId === undefined) return "none";
  await tx.execute(sql`
    SELECT 1 FROM conversation_turn_permits
    WHERE turn_id = ${turnId}::uuid FOR UPDATE`);
  await tx.execute(sql`
    UPDATE conversation_turns SET state = 'no_decision',
      ended_at = clock_timestamp(), end_reason = ${CANCELLED_TRY}
    WHERE id = ${turnId}::uuid AND state = 'running'`);
  await tx.execute(sql`
    UPDATE conversation_turn_permits
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE turn_id = ${turnId}::uuid`);
  const left = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_turn_queue SET state = 'ended',
        outcome = ${JSON.stringify({ outcome: "failed", reason: CANCELLED_TRY })}::jsonb,
        ended_at = clock_timestamp(), turn_nonce = NULL,
        turn_ciphertext = NULL
      WHERE turn_id = ${turnId}::uuid AND state = 'queued'
      RETURNING turn_id`),
  );
  if (left.length > 0) {
    await notifyAfterCommit(tx, CONVERSATION_TURN_QUEUE_CHANNEL, turnId);
  }
  return "stopped";
}

// A follow-up still open: one per thread, pending or held for a person.
const OPEN = sql`('pending', 'held')`;

/**
 * Ends the open one the target names, once, and with it its try that has
 * not started; null when none is open. `before`: the state it ended from.
 */
async function cancelOpen(
  tx: Database,
  input: FollowUpCancelInput,
): Promise<(FollowUpCancel & { before: FollowUpState }) | null> {
  const by =
    input.by.kind === "person"
      ? { reason: "cancelled_by_person", userId: input.by.userId }
      : { reason: "cancelled_by_agent", userId: null };
  const [open] = rowsOf<{
    id: string;
    topic_id: string;
    woken_turn_id: string | null;
    state: FollowUpState;
  }>(
    await tx.execute(sql`
      SELECT id::text AS id, topic_id::text AS topic_id,
        woken_turn_id::text AS woken_turn_id, state
      FROM conversation_follow_ups
      WHERE workspace_id = ${input.workspaceId}::uuid
        AND state IN ${OPEN} AND ${cancelTarget(input.target)}
      FOR UPDATE`),
  );
  if (open === undefined) return null;
  // With the cancel or not at all: a try ended and a follow-up left pending
  // would be queued again.
  const turn = await stopUnstartedTry(tx, open);
  // Cancelled at once even when its turn already runs: that turn runs to its
  // end, and stays named here, which shuts it out of setting the next one.
  const [cancelled] = rowsOf<FollowUpRow>(
    await tx.execute(sql`
      UPDATE conversation_follow_ups
      SET state = 'cancelled', note = NULL, ended_at = now(),
        held_at = NULL, end_reason = ${by.reason},
        ended_by_user_id = ${by.userId}::uuid
      WHERE id = ${open.id}::uuid AND state IN ${OPEN}
      RETURNING *`),
  );
  if (cancelled === undefined) throw new Error("follow-up not cancelled");
  return { followUp: recordOf(cancelled), turn, before: open.state };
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
    ...followUpWakes(db, recordOf),
    async armingOf(input) {
      const [row] = rowsOf<{
        mention_ts: string | null;
        author_kind: string | null;
        asked_by_kind: string | null;
        asked_by_id: string | null;
        woken_ts: string | null;
      }>(
        await db.execute(sql`
          SELECT
            (SELECT e.ts FROM conversation_engagements e
              WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'
              LIMIT 1) AS mention_ts,
            t.slack_subject #>> '{subject,surface,slack_user_kind}'
              AS author_kind,
            woke.asked_by_kind, woke.asked_by_id, woke.source_ts AS woken_ts
          FROM conversation_turns t
          LEFT JOIN LATERAL (
            SELECT f.asked_by_kind, f.asked_by_id, f.source_ts
            FROM conversation_follow_ups f
            WHERE f.woken_turn_id = t.id OR f.id IN (
              SELECT q.input_id FROM conversation_turn_queue q
              WHERE q.turn_id = t.id)
            LIMIT 1) woke ON true
          WHERE t.id = ${input.turnId}::uuid
            AND t.workspace_id = ${input.workspaceId}::uuid`),
      );
      if (row === undefined) return null;
      const askedKind = row.asked_by_kind;
      return {
        wokenFor:
          (askedKind === "user" || askedKind === "slack_user") &&
          row.asked_by_id !== null
            ? { kind: askedKind, id: row.asked_by_id }
            : null,
        sourceTs: row.mention_ts ?? row.woken_ts,
        authorKind: (SLACK_USER_KIND_VALUES as readonly string[]).includes(
          row.author_kind ?? "",
        )
          ? (row.author_kind as SlackUserKind)
          : null,
      };
    },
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
        // A person cancelled the follow-up that woke this turn while it
        // ran: their cancel ends the chain, so the turn sets no next one.
        const [shut] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_follow_ups
            WHERE woken_turn_id = ${input.armedTurnId}::uuid
              AND state = 'cancelled'
              AND end_reason = 'cancelled_by_person'
            LIMIT 1`),
        );
        if (shut !== undefined) return { outcome: "cancelled_by_person" };
        const [replaced] = rowsOf<{
          id: string;
          note: string;
          woken_turn_id: string | null;
        }>(
          await tx.execute(sql`
            UPDATE conversation_follow_ups f
            SET state = 'replaced', note = NULL, ended_at = now(),
              held_at = NULL, end_reason = NULL
            FROM conversation_follow_ups prev
            WHERE f.id = prev.id AND f.state IN ${OPEN}
              AND f.agent_id = ${turn.agent_id}::uuid
              AND f.topic_id = ${turn.topic_id}::uuid
            RETURNING f.id::text AS id, prev.note,
              f.woken_turn_id::text AS woken_turn_id`),
        );
        // As a cancel: a try of the one replaced that has not started ends
        // with it, so it does not run on the note handed back. The turn
        // setting this, when it is that try, is out to its runtime and left.
        if (replaced !== undefined) {
          await stopUnstartedTry(tx, { ...replaced, topic_id: turn.topic_id });
        }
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
        const cancelled = await cancelOpen(tx, input);
        return (
          cancelled && { followUp: cancelled.followUp, turn: cancelled.turn }
        );
      }),
    holdAtomic: (input) =>
      db.transaction(async (tx) => {
        const [pending] = rowsOf<{
          id: string;
          topic_id: string;
          woken_turn_id: string | null;
        }>(
          await tx.execute(sql`
            SELECT id::text AS id, topic_id::text AS topic_id,
              woken_turn_id::text AS woken_turn_id
            FROM conversation_follow_ups
            WHERE id = ${input.id}::uuid AND state = 'pending'
            FOR UPDATE`),
        );
        if (pending === undefined) return null;
        // As a cancel: a held one that left a try in the line would run it.
        await stopUnstartedTry(tx, pending);
        const [held] = rowsOf<FollowUpRow>(
          await tx.execute(sql`
            UPDATE conversation_follow_ups
            SET state = 'held', end_reason = ${input.reason}, held_at = now()
            WHERE id = ${pending.id}::uuid AND state = 'pending'
            RETURNING *`),
        );
        if (held === undefined) throw new Error("follow-up not held");
        return recordOf(held);
      }),
    cancelAudited: (input, audit) =>
      db.transaction(async (tx) => {
        const cancelled = await cancelOpen(tx, {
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
            state_before: cancelled.before,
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
            count(*) FILTER (WHERE f.state IN ${OPEN}) AS pending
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
      if (input.state === "pending") where.push(sql`f.state IN ${OPEN}`);
      if (input.state === "ended") where.push(sql`f.state NOT IN ${OPEN}`);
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
