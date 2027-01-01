import { SLACK_EPHEMERAL_UNREACHABLE } from "@werft-ai/contracts";
import {
  SURFACE_OUTBOX_KIND_VALUES,
  SURFACE_ROW_ERROR_CODE,
  type SurfaceOutboxSettle,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { unaskedOfHanded } from "./handed-posts.ts";
import { slackOutbox } from "./schema.ts";
import { slackOutboxRateBlocks } from "./schema-slack-rate-blocks.ts";
import { channelNotWaiting } from "./slack-channel-left.ts";
import { ms } from "./slack-shared.ts";

/** Whether the outbox row `row` waits for a send that may start now, no claim on it. */
export const outboxRowDue = (row: SQL) =>
  // A kind a later release added waits for an image that sends it.
  sql`${row}.status = 'pending' AND ${row}.kind IN (${sqlLiterals(SURFACE_OUTBOX_KIND_VALUES)})
    AND (${row}.claim_token IS NULL OR ${row}.lease_expires_at <= now())
    AND (${row}.next_attempt_at IS NULL OR ${row}.next_attempt_at <= now())
    AND ${row}.held_for_input_id IS NULL`;

/**
 * Whether row `row` is one `closeUnaddressed` closes once nothing takes it. A
 * held row has no thread to check yet; its hold ends it. A model notice an
 * earlier release wrote to a person is never sent; it is left pending rather
 * than closed.
 */
export const closable = (row: SQL) => sql`${row}.status = 'pending'
  AND ${row}.held_for_input_id IS NULL
  AND NOT (${row}.kind = 'model_notice' AND ${row}.channel_id ~ '^[UW]')`;

/**
 * Whether a row `o` meets `where`, the part of a large statement's condition
 * that reads the row alone. Asked before it, as most passes find none: the
 * statement takes some 300 ms to plan, whatever it finds.
 */
export const someRow = async (db: Database, where: SQL): Promise<boolean> =>
  rowsOf(
    await db.execute(sql`SELECT 1 FROM slack_outbox o WHERE ${where} LIMIT 1`),
  ).length > 0;

/**
 * The rate limits Slack's 429s set (slack_outbox_rate_blocks) that still
 * cover row `row`: its channel's posts (a reaction: the install's
 * reactions.add) and, for a progress update, which may edit, the install's
 * chat.update.
 */
export const rateBlocks = (row: SQL) => sql`
  SELECT b.blocked_until FROM slack_outbox_rate_blocks b
  WHERE b.installation_id = ${row}.installation_id
    AND b.scope IN (
      CASE WHEN ${row}.kind = 'reaction' THEN 'reactions.add'
        ELSE 'channel:' || ${row}.channel_id END,
      CASE WHEN ${row}.progress_key IS NOT NULL THEN 'chat.update' END)
    AND b.blocked_until > now()`;

/** Holds the install's sends of `scope` for as long as a 429 said. */
export async function blockRate(
  tx: Database,
  installationId: string,
  scope: string,
  limitedMs: number,
): Promise<void> {
  const blocks = slackOutboxRateBlocks;
  await tx
    .insert(blocks)
    .values({
      installationId,
      scope,
      blockedUntil: sql`now() + ${ms(limitedMs)}`,
    })
    .onConflictDoUpdate({
      target: [blocks.installationId, blocks.scope],
      set: {
        blockedUntil: sql`greatest(${blocks.blockedUntil}, excluded.blocked_until)`,
      },
    });
}

/**
 * The rows that wait, or are being sent, behind one of their thread that is no
 * progress update, nor a question's direct message, which is no post of it.
 * Each status is read by itself, by its own partial index: the two asked for at
 * once would read every row ever sent.
 */
export const rowsBehindInThread = sql`
  SELECT w.id FROM (
    SELECT o.id, o.seq > min(o.seq) FILTER (WHERE o.kind <> 'progress')
      OVER (PARTITION BY o.session_link_id) AS behind
    FROM (
      SELECT * FROM slack_outbox WHERE status = 'pending'
      UNION ALL
      SELECT * FROM slack_outbox WHERE status = 'sending'
    ) o
    WHERE o.session_link_id IS NOT NULL AND o.held_for_input_id IS NULL
      AND NOT (o.body ? 'by_dm')
  ) w WHERE w.behind`;

/**
 * A question that could not be shown to its person alone goes by direct message
 * at once, not after its while: `rowId` ended so, or was told so.
 */
export async function unshownByDm(
  tx: Database,
  rowId: string,
  outcome: SurfaceOutboxSettle,
): Promise<void> {
  const unshown =
    outcome.status === "failed" ||
    (outcome.status === "pending" &&
      SLACK_EPHEMERAL_UNREACHABLE.has(outcome.errorCode));
  if (!unshown) return;
  await tx.execute(sql`
    UPDATE slack_outbox d SET next_attempt_at = now()
    FROM slack_outbox o
    WHERE o.id = ${rowId}::uuid AND d.dedupe_key = 'dm:' || o.dedupe_key
      AND d.status = 'pending' AND d.attempts = 0`);
}

/**
 * Whether update `row` of a progress message still waits for the one before
 * it. A person's stop is shown at once: only a Retry-After holds it.
 */
export const waitsAfter = (row: string, earlier: string) =>
  sql.raw(`(${earlier}.next_attempt_at > now() AND NOT (
    ${earlier}.status = 'sent' AND ${row}.dedupe_key LIKE 'progress:%:stopped:%'))`);

/** A row working on which threw, spelled as slack_outbox_row_error_idx is. */
export const isRowError = (row: SQL) =>
  sql`${row}.error_code = ${sqlLiterals([SURFACE_ROW_ERROR_CODE])}`;

/** What a claim tells of its row for when working on it throws. */
export const claimedForThrows = {
  rowErrorForMs: sql<
    number | null
  >`(extract(epoch FROM now() - ${slackOutbox.rowErrorSince}) * 1000)::float8`,
  queuedForMs: sql<number>`(extract(epoch FROM now() - ${slackOutbox.createdAt}) * 1000)::float8`,
  personAsked: sql<boolean>`EXISTS (
    SELECT 1 FROM conversation_turns ct
    WHERE ct.id = ${slackOutbox.conversationTurnId}
      AND ct.requester_kind IN ('user', 'slack_user'))`,
};

/**
 * What a settle does to a row's tries. An error of its own takes none: those
 * are timed instead, from the first until a try ends without one.
 */
export const triesSettled = (
  outcome: SurfaceOutboxSettle,
  rateLimited: boolean,
) => {
  const { attempts, rowErrorSince, status } = slackOutbox;
  if (
    outcome.status !== "sent" &&
    outcome.errorCode === SURFACE_ROW_ERROR_CODE
  ) {
    return { rowErrorSince: sql`coalesce(${rowErrorSince}, now())` };
  }
  return {
    rowErrorSince: null,
    // SET reads the old status: still pending means beginSend never ran. A
    // rate-limited call gives back the attempt beginSend took.
    attempts: rateLimited
      ? sql`CASE WHEN ${status} = 'sending' THEN ${attempts} - 1 ELSE ${attempts} END`
      : sql`CASE WHEN ${status} = 'pending' THEN ${attempts} + 1 ELSE ${attempts} END`,
  };
};

/**
 * Whether neither a rate limit holds row `row` nor an earlier row of its
 * thread that is to be tried again after working on it threw, so the thread
 * reads in order. An update of a message or a reaction holds nothing back.
 */
export const nothingHoldsBack = (row: SQL) => sql`(
  NOT EXISTS (${rateBlocks(row)})
  AND (${row}.thread_ts = '' OR ${row}.kind = 'reaction' OR NOT EXISTS (
    SELECT 1 FROM slack_outbox e
    WHERE ${isRowError(sql.raw("e"))} AND e.status IN ('pending', 'sending')
      AND e.progress_key IS NULL AND e.kind <> 'reaction'
      AND NOT (e.body ? 'by_dm')
      AND e.installation_id = ${row}.installation_id
      AND e.channel_id = ${row}.channel_id
      AND e.thread_ts = ${row}.thread_ts AND e.seq < ${row}.seq)))`;

/**
 * The outbox's state for the metrics: the kept rows that ended on an error of
 * their own, and how long the oldest row that may go has waited. A row held
 * for its input's post, for its channel to be approved or listened to, or for
 * another agent handed its message, a question's direct message before its
 * time and a model notice that is never sent do not wait to go.
 */
export async function readSlackOutboxState(
  db: Database,
): Promise<{ rowErrors: number; oldestWaitSeconds: number }> {
  const [row] = rowsOf<{ errors: string; seconds: string | null }>(
    await db.execute(sql`
      SELECT
        (SELECT count(*) FROM slack_outbox e
         WHERE ${isRowError(sql.raw("e"))} AND e.status = 'failed') AS errors,
        (SELECT extract(epoch FROM clock_timestamp() - min(o.created_at))
         FROM slack_outbox o
         WHERE o.status = 'pending'
           AND o.kind IN (${sqlLiterals(SURFACE_OUTBOX_KIND_VALUES)})
           AND o.kind <> 'channel_notice'
           AND NOT (o.kind = 'model_notice' AND o.channel_id ~ '^[UW]')
           AND NOT (o.body ? 'by_dm' AND o.next_attempt_at > now())
           AND o.held_for_input_id IS NULL
           AND NOT ${unaskedOfHanded(sql.raw("o"))}
           AND ${channelNotWaiting(sql.raw("o"))}) AS seconds`),
  );
  return {
    rowErrors: Number(row?.errors ?? 0),
    oldestWaitSeconds: Math.max(Number(row?.seconds ?? 0), 0),
  };
}
