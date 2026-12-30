import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  type SessionId,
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
  FollowUpArm,
  FollowUpArmInput,
  FollowUpCancel,
  FollowUpCancelInput,
  FollowUpListed,
  FollowUpRecord,
  FollowUpStore,
  FollowUpsSeen,
  FollowUpTurnAsker,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { conversationSeenBy, uuidIn } from "../access-control/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { TxSignal } from "../tx-abort.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { followUpWorkStopped } from "./follow-up-rest.ts";
import {
  followUpSources,
  followUpWakes,
  stopUnstartedTry,
} from "./follow-up-wake.ts";
import { topicHidden, topicIdHidden } from "./hidden-conversations.ts";
import { leftForLaterTurns } from "./input-texts.ts";
import { leaseHeldUnder } from "./runtime-tokens.ts";
import { threadWorkSession } from "./session-work.ts";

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
export const lockFollowUpThread = (topicId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${`conversation_follow_ups:${topicId}`}, 0))`;

/** Whether the follow-up is one the turn's asker asked for. */
const askedForBy = ({ askedBy, turnId }: FollowUpTurnAsker) => sql`(
  (asked_by_kind = ${askedBy.kind} AND asked_by_id = ${askedBy.id})
  OR (asked_by_kind = 'slack_user' AND asked_by_id IN (
    SELECT heard.slack_subject ->> 'slackUserId' FROM conversation_turns heard
    WHERE heard.id = ${turnId}::uuid)))`;

const ofThread = (target: { agentId: string; topicId: string }) =>
  sql`agent_id = ${target.agentId}::uuid AND topic_id = ${target.topicId}::uuid`;

const cancelTarget = (target: FollowUpCancelInput["target"]) =>
  "id" in target
    ? sql`id = ${target.id}::uuid`
    : sql`${ofThread(target)} AND ${askedForBy(target.asker)}`;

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

const notHeld = new TxSignal<FollowUpArm>("follow_up_not_held");

/**
 * Why the turn's thread is no place to leave something for later, or null.
 * The posts' marks, then the binding, before any row of what is left: the
 * order a delete and an app's close take them, so either waits for this or
 * is seen by it.
 */
export async function armingPlaceGone(
  tx: Database,
  input: { workspaceId: string; sourceTs: string },
  turn: {
    agent_id: string;
    sources: unknown;
    team_id: string | null;
    channel_id: string | null;
  },
): Promise<"source_deleted" | "unbound" | null> {
  const deleted = await lockedDeletedSource(tx, {
    workspaceId: input.workspaceId,
    sessionId: null,
    sources: followUpSources(turn.sources, {
      teamId: turn.team_id,
      channelId: turn.channel_id,
      ts: input.sourceTs,
    }),
    throughTurn: null,
  });
  if (deleted !== null) return "source_deleted";
  const [bound] = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM surface_bindings b
      JOIN slack_installations i ON i.id = b.installation_id
      WHERE b.agent_id = ${turn.agent_id}::uuid AND b.surface = 'slack'
        AND b.external_surface_id = ${turn.channel_id}
        AND i.team_id = ${turn.team_id} AND b.revoked_at IS NULL
      FOR SHARE OF b`),
  );
  return bound === undefined ? "unbound" : null;
}

/**
 * Whether the turn still runs under the holder's lease and permit, read as a
 * decision reads it: locked, then the clock in a statement of its own.
 */
export async function heldNow(
  tx: Database,
  { armedTurnId, holder }: Pick<FollowUpArmInput, "armedTurnId" | "holder">,
): Promise<boolean> {
  await tx.execute(sql`
    SELECT 1 FROM conversation_turn_permits
    WHERE turn_id = ${armedTurnId}::uuid FOR UPDATE`);
  const [turn] = rowsOf<{ state: string }>(
    await tx.execute(sql`
      SELECT state FROM conversation_turns
      WHERE id = ${armedTurnId}::uuid FOR UPDATE`),
  );
  if (turn?.state !== "running") return false;
  const [lease] = rowsOf<{ held: boolean }>(
    await tx.execute(sql`
      SELECT p.expires_at > clock_timestamp() AND EXISTS (
        SELECT 1 FROM conversation_turn_queue q
        WHERE q.turn_id = p.turn_id AND q.state = 'leased'
          AND q.lease_id = ${holder.leaseId}::uuid
          AND q.runtime_id = ${holder.runtimeId}::uuid
          AND ${leaseHeldUnder(sql.raw("q.runtime_token_id"), holder.token)}
          AND q.lease_expires_at > clock_timestamp()
      ) AS held
      FROM conversation_turn_permits p
      WHERE p.turn_id = ${armedTurnId}::uuid`),
  );
  return lease?.held === true;
}

type ListedRow = FollowUpRow & {
  session_id: SessionId | null;
  work_stopped: boolean;
  at: string;
  cursor_at: string;
  team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
};

const sessionOfThread = () =>
  threadWorkSession(sql`f.agent_id`, sql`f.topic_id`);

/** The conditions on `f` and its conversation `c` of what the viewer may see. */
function seenRows(input: FollowUpsSeen): SQL[] {
  const where = [
    sql`f.workspace_id = ${input.workspaceId}::uuid`,
    uuidIn(sql`f.agent_id`, input.agentIds),
    conversationSeenBy(input.viewer, sql`c`),
    sql`NOT ${topicIdHidden(sql`f.topic_id`)}`,
  ];
  if (input.askedBy !== undefined) {
    where.push(
      sql`f.asked_by_kind = 'user' AND f.asked_by_id = ${input.askedBy}`,
    );
  }
  if (input.sessionId !== undefined) {
    where.push(sql`${sessionOfThread()} = ${input.sessionId}::uuid`);
  }
  return where;
}

// The note as another turn may have it: a list tells it outside its thread.
const listedRows = (db: Database, where: SQL, tail: SQL = sql``) => sql`
  SELECT f.*, ${leftForLaterTurns(sql`f.note`)} AS note,
    ${followUpWorkStopped(db)} AS work_stopped,
    ${sessionOfThread()} AS session_id, f.created_at::text AS cursor_at,
    extract(epoch FROM f.created_at)::text AS at,
    tp.slack_team_id AS team_id, tp.slack_channel_id AS channel_id,
    tp.slack_thread_ts AS thread_ts
  FROM conversation_follow_ups f
  JOIN conversations c ON c.id = f.conversation_id
  JOIN conversation_topics tp ON tp.id = f.topic_id
  JOIN conversation_turns ct ON ct.id = f.armed_turn_id
  WHERE ${where}
  ${tail}`;

function listedOf(row: ListedRow): FollowUpListed {
  return {
    ...recordOf(row),
    sessionId: row.session_id,
    workStopped: row.work_stopped,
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
        tx,
        sql`f.id = ${id}::uuid AND f.workspace_id = ${workspaceId}::uuid
          AND NOT ${topicHidden("tp")}`,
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
      db
        .transaction(async (tx): Promise<FollowUpArm> => {
          const [turn] = rowsOf<{
            agent_id: string;
            topic_id: string;
            sources: unknown;
            team_id: string | null;
            channel_id: string | null;
            now: Date | string;
          }>(
            await tx.execute(sql`
            SELECT t.agent_id, t.topic_id, t.sources, c.team_id, c.channel_id,
              now() AS now
            FROM conversation_turns t
            JOIN conversations c ON c.id = t.conversation_id
            WHERE t.id = ${input.armedTurnId}::uuid
              AND t.workspace_id = ${input.workspaceId}::uuid`),
          );
          if (turn === undefined) return { outcome: "unknown_turn" };
          const now = ms(turn.now);
          const dueAt = followUpDueAt(now, input.afterMinutes);
          if (dueAt === null) return { outcome: "bad_time" };
          const gone = await armingPlaceGone(tx, input, turn);
          if (gone !== null) return { outcome: gone };
          await tx.execute(lockFollowUpThread(turn.topic_id));
          // A person cancelled the follow-up that woke this turn while it
          // ran, or started its thread's session over: that ends the chain,
          // so the turn sets no next one.
          const [shut] = rowsOf(
            await tx.execute(sql`
            SELECT 1 FROM conversation_follow_ups
            WHERE woken_turn_id = ${input.armedTurnId}::uuid
              AND end_reason IN ('cancelled_by_person', 'restarted')
            LIMIT 1`),
          );
          if (shut !== undefined) return { outcome: "cancelled_by_person" };
          // Nobody moves another person's to another time.
          const [another] = rowsOf(
            await tx.execute(sql`
            SELECT 1 FROM conversation_follow_ups
            WHERE state IN ${OPEN}
              AND ${ofThread({ agentId: turn.agent_id, topicId: turn.topic_id })}
              AND ${askedForBy({
                askedBy: input.askedBy,
                turnId: input.armedTurnId,
              })} IS NOT TRUE`),
          );
          if (another !== undefined) return { outcome: "set_by_another" };
          const [replaced] = rowsOf<{
            id: string;
            note: string | null;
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
            RETURNING f.id::text AS id,
              (SELECT ${leftForLaterTurns(sql`prev.note`)}
                FROM conversation_turns ct
                WHERE ct.id = prev.armed_turn_id) AS note,
              f.woken_turn_id::text AS woken_turn_id`),
          );
          // As a cancel: a try of the one replaced that has not started ends
          // with it, so it does not run on the note handed back. The turn
          // setting this, when it is that try, is out to its runtime and left.
          if (replaced !== undefined) {
            await stopUnstartedTry(tx, {
              ...replaced,
              topic_id: turn.topic_id,
            });
          }
          const [armed] = rowsOf<FollowUpRow>(
            await tx.execute(sql`
            INSERT INTO conversation_follow_ups (
              id, workspace_id, agent_id, conversation_id, topic_id,
              armed_turn_id, asked_by_kind, asked_by_id, source_ts, due_at,
              note, state, end_reason, held_at
            )
            SELECT ${input.id}::uuid, workspace_id, agent_id, conversation_id,
              topic_id, id, ${input.askedBy.kind}, ${input.askedBy.id},
              ${input.sourceTs},
              now() + ${dueAt.getTime() - now} * interval '1 millisecond',
              ${input.note}, ${input.hold === null ? "pending" : "held"},
              ${input.hold}, ${input.hold === null ? sql`NULL` : sql`now()`}
            FROM conversation_turns WHERE id = ${input.armedTurnId}::uuid
            RETURNING *`),
          );
          if (armed === undefined) throw new Error("follow-up not written");
          // Read last, as the turn's rows come after the queue's lock that
          // ending a try takes; a turn no longer held rolls the writes back.
          if (!(await heldNow(tx, input))) {
            throw notHeld.abort({ outcome: "not_holder" });
          }
          return {
            outcome: "armed",
            followUp: recordOf(armed),
            replacedNote: replaced?.note ?? null,
          };
        })
        .catch((error) => {
          if (notHeld.caught(error)) return error.value;
          throw error;
        }),
    cancelAtomic: (input) =>
      db.transaction(async (tx) => {
        if (!("id" in input.target)) {
          await tx.execute(lockFollowUpThread(input.target.topicId));
        }
        const cancelled = await cancelOpen(tx, input);
        return (
          cancelled && { followUp: cancelled.followUp, turn: cancelled.turn }
        );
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
    async openIn(thread) {
      const [open] = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM conversation_follow_ups
          WHERE state IN ${OPEN} AND ${ofThread(thread)}`),
      );
      return open !== undefined;
    },
    find: (workspaceId, id) => findListed(db, workspaceId, id),
    async agentIdsAskedBy(workspaceId, userId) {
      const rows = rowsOf<{ agent_id: string }>(
        await db.execute(sql`
          SELECT DISTINCT f.agent_id FROM conversation_follow_ups f
          WHERE f.workspace_id = ${workspaceId}::uuid
            AND f.asked_by_kind = 'user' AND f.asked_by_id = ${userId}`),
      );
      return rows.map((row) => row.agent_id);
    },
    async counts(input) {
      const [row] = rowsOf<{ open: string | number; ended: string | number }>(
        await db.execute(sql`
          SELECT count(*) FILTER (WHERE f.state IN ${OPEN}) AS open,
            count(*) FILTER (WHERE f.state NOT IN ${OPEN}) AS ended
          FROM conversation_follow_ups f
          JOIN conversations c ON c.id = f.conversation_id
          WHERE ${sql.join(seenRows(input), sql` AND `)}`),
      );
      return { open: Number(row?.open ?? 0), ended: Number(row?.ended ?? 0) };
    },
    async page(input) {
      const cursor = input.cursor ? decodeCreatedAtCursor(input.cursor) : null;
      const where = seenRows(input);
      if (input.state === "pending") where.push(sql`f.state IN ${OPEN}`);
      if (input.state === "ended") where.push(sql`f.state NOT IN ${OPEN}`);
      if (cursor !== null) {
        where.push(
          sql`(f.created_at, f.id) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`,
        );
      }
      const rows = rowsOf<ListedRow>(
        await db
          .execute(
            listedRows(
              db,
              sql.join(where, sql` AND `),
              sql`ORDER BY f.created_at DESC, f.id DESC LIMIT ${input.limit}`,
            ),
          )
          .catch(rethrowCursorCastError),
      );
      return rows.map((row) => ({
        at: row.at,
        cursor: encodeCreatedAtCursor({
          created_at: row.cursor_at,
          id: row.id,
        }),
        row: listedOf(row),
      }));
    },
  };
}
