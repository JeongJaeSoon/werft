import { CONVERSATION_TURN_LEASE_MS } from "@werft-ai/contracts";
import {
  type CellsInUse,
  cellFree,
  JUDGMENT_BATCH_DEADLINE_MS,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { topicCallInProgress, unknownCallHolders } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { judgedReplyThreads, repliesJudgedOnTopic } from "../surface/index.ts";

/**
 * The one lock a pick of the installation's cells holds while it counts them
 * and takes one: a turn's lease, a batch's close, a thread's claim. Taken last
 * in its transaction, and nothing is waited for after it, so it is short and
 * in no deadlock with the topic, channel and row locks taken before it.
 *
 * The lock's name stays `conversation_slots`: during a rolling upgrade an
 * older process takes the lock under that name, and two names would let a
 * lease and a judgment count the cells at once.
 */
export async function lockCells(tx: Database): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_slots'))`,
  );
}

const deadline = sql`make_interval(secs => ${JUDGMENT_BATCH_DEADLINE_MS / 1000})`;

/**
 * The cells taken at `at`: turns leased and not run out, batches judging and
 * threads whose replies are being judged, before their judge's deadline (a
 * batch's from its wait's end, when it waited) and not waiting on a 429 or
 * in line, and what holds calls of unknown end. A thread's
 * replies are judged one after another, so a thread is one cell. A call is
 * marked unknown only past the provider exchange lease (5 min), when no
 * judgment counts it any more; a turn still leased is counted once, as leased.
 */
export async function cellsInUse(tx: Database, at: SQL): Promise<CellsInUse> {
  const stillLeased = (turnId: SQL) => sql`EXISTS (
    SELECT 1 FROM conversation_turn_queue l
    WHERE l.turn_id = ${turnId} AND l.state = 'leased'
      AND l.lease_expires_at > ${at})`;
  const [row] = rowsOf<{ leased: number; judging: number; unknown: number }>(
    await tx.execute(sql`
      SELECT
        count(*)::int AS leased,
        (SELECT count(*)::int FROM judgment_batches b
          WHERE b.state = 'judging'
            AND greatest(b.closed_at, b.waiting_until) > ${at} - ${deadline}
            AND (b.waiting_until IS NULL OR b.waiting_until <= ${at}))
        + ${judgedReplyThreads(sql`${at} - ${deadline}`, at)} AS judging,
        ${unknownCallHolders(stillLeased)} AS unknown
      FROM conversation_turn_queue q
      WHERE q.state = 'leased' AND q.lease_expires_at > ${at}`),
  );
  return {
    total: (row?.leased ?? 0) + (row?.judging ?? 0) + (row?.unknown ?? 0),
  };
}

/**
 * The turns a lease could hand out at `at` ahead of a judgment: each free
 * topic's first waiting turn, as a lease reads it, of class `called` (or
 * none, as an older API image queued it) or `engaged`, whose wait is not
 * over. A topic whose one call place is taken (a call in progress, its
 * replies judged) is left out, as a lease passes it by: its turn could not
 * run, and no cell is kept for it.
 */
async function waitingAhead(tx: Database, at: SQL): Promise<number> {
  const [row] = rowsOf<{ waiting: number }>(
    await tx.execute(sql`
      SELECT count(*)::int AS waiting FROM (
        SELECT DISTINCT ON (q.topic_id)
          q.topic_id, q.priority_class, q.take_by, q.take_ms
        FROM conversation_turn_queue q
        WHERE q.state = 'queued'
          AND (q.usable_until IS NULL OR q.usable_until >=
            ${at} + ${CONVERSATION_TURN_LEASE_MS}::int * interval '1 millisecond')
          AND NOT EXISTS (
            SELECT 1 FROM conversation_turn_queue leased
            WHERE leased.state = 'leased' AND leased.topic_id = q.topic_id)
        ORDER BY q.topic_id, q.seq) head
      WHERE (head.priority_class IS NULL
          OR head.priority_class IN ('called', 'engaged'))
        AND NOT ${topicCallInProgress(sql`head.topic_id`)}
        AND NOT ${repliesJudgedOnTopic(sql`head.topic_id`, sql`${at} - ${deadline}`, at)}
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
 * Whether a judgment may take one of the installation's `cells` at `at`, as
 * `cellFree` shares them. Takes the cells' lock, held until the caller's
 * transaction ends: the caller takes its cell in the same transaction.
 */
export async function judgmentCellFree(
  tx: Database,
  at: SQL,
  cells: number,
): Promise<boolean> {
  await lockCells(tx);
  const inUse = await cellsInUse(tx, at);
  return cellFree(
    { kind: "judgment", waitingAhead: await waitingAhead(tx, at) },
    inUse,
    cells,
  );
}
