import { CONVERSATION_TURN_LEASE_MS } from "@werft-ai/contracts";
import {
  JUDGMENT_BATCH_DEADLINE_MS,
  REQUESTER_TURNS_OUT,
  type SlotsInUse,
  slotFree,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The one lock a pick of the installation's slots holds while it counts them
 * and takes one: a turn's lease, a batch's close, a thread's claim. Taken last
 * in its transaction, and nothing is waited for after it, so it is short and
 * in no deadlock with the topic, channel and row locks taken before it.
 */
export async function lockSlots(tx: Database): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_slots'))`,
  );
}

const deadline = sql`make_interval(secs => ${JUDGMENT_BATCH_DEADLINE_MS / 1000})`;

/**
 * The slots taken at `at`: turns leased and not run out, batches judging and
 * threads whose replies are being judged, before their judge's deadline. A
 * thread's replies are judged one after another, so a thread is one slot.
 */
export async function slotsInUse(tx: Database, at: SQL): Promise<SlotsInUse> {
  const [row] = rowsOf<{
    turns: number;
    uncalled_turns: number;
    judgments: number;
  }>(
    await tx.execute(sql`
      SELECT
        count(*)::int AS turns,
        (count(*) FILTER (
          WHERE q.priority_class IS NOT NULL AND q.priority_class <> 'called'
        ))::int AS uncalled_turns,
        (SELECT count(*)::int FROM judgment_batches b
          WHERE b.state = 'judging' AND b.closed_at > ${at} - ${deadline})
        + (SELECT count(DISTINCT j.agent_id::text || ':'
              || COALESCE(i.topic_id::text, j.id::text))::int
            FROM conversation_judgments j
            LEFT JOIN conversation_inputs i ON i.id = j.input_id
            WHERE j.outcome IS NULL
              AND j.claimed_at > ${at} - ${deadline}) AS judgments
      FROM conversation_turn_queue q
      WHERE q.state = 'leased' AND q.lease_expires_at > ${at}`),
  );
  const judgments = row?.judgments ?? 0;
  return {
    total: (row?.turns ?? 0) + judgments,
    uncalled: (row?.uncalled_turns ?? 0) + judgments,
  };
}

/**
 * The called turns a lease could hand out at `at`: each free topic's first
 * waiting turn, as a lease reads it, of class `called` (or none, as an older
 * API image queued it), whose requester is under their limit and whose wait
 * is not over.
 */
async function calledWaiting(tx: Database, at: SQL): Promise<number> {
  const [row] = rowsOf<{ waiting: number }>(
    await tx.execute(sql`
      SELECT count(*)::int AS waiting FROM (
        SELECT DISTINCT ON (q.topic_id)
          q.topic_id, q.priority_class, q.requester_kind, q.requester_id,
          q.take_by, q.take_ms
        FROM conversation_turn_queue q
        WHERE q.state = 'queued'
          AND (q.usable_until IS NULL OR q.usable_until >=
            ${at} + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond')
          AND NOT EXISTS (
            SELECT 1 FROM conversation_turn_queue leased
            WHERE leased.state = 'leased' AND leased.topic_id = q.topic_id)
        ORDER BY q.topic_id, q.seq) head
      WHERE (head.priority_class IS NULL OR head.priority_class = 'called')
        AND NOT (head.requester_kind = 'user' AND (
          SELECT count(*) FROM conversation_turn_queue theirs
          WHERE theirs.state = 'leased' AND theirs.lease_expires_at > ${at}
            AND theirs.requester_kind = 'user'
            AND theirs.requester_id = head.requester_id
        ) >= ${REQUESTER_TURNS_OUT})
        AND ${at} < greatest(
          head.take_by,
          (SELECT max(ended.ended_at) FROM conversation_turn_queue ended
            WHERE ended.topic_id = head.topic_id
              AND ended.state IN ('ended', 'forgotten')
              AND ended.lease_id IS NOT NULL
          ) + head.take_ms * interval '1 millisecond')`),
  );
  return row?.waiting ?? 0;
}

/**
 * Whether a judgment may take one of the installation's `slots` at `at`, as
 * `slotFree` shares them. Takes the slots' lock, held until the caller's
 * transaction ends: the caller takes its slot in the same transaction.
 */
export async function judgmentSlotFree(
  tx: Database,
  at: SQL,
  slots: number,
): Promise<boolean> {
  await lockSlots(tx);
  const inUse = await slotsInUse(tx, at);
  return slotFree(
    { kind: "judgment", calledWaiting: await calledWaiting(tx, at) },
    inUse,
    slots,
  );
}
