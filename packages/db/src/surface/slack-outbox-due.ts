import { SURFACE_OUTBOX_KIND_VALUES } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";

/** Whether the outbox row `row` waits for a send that may start now, no claim on it. */
export const outboxRowDue = (row: SQL) =>
  // A kind a later release added waits for an image that sends it.
  sql`${row}.status = 'pending' AND ${row}.kind IN (${sqlLiterals(SURFACE_OUTBOX_KIND_VALUES)})
    AND (${row}.claim_token IS NULL OR ${row}.lease_expires_at <= now())
    AND (${row}.next_attempt_at IS NULL OR ${row}.next_attempt_at <= now())
    AND ${row}.held_for_input_id IS NULL`;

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

/**
 * The rows that wait, or are being sent, behind one of their thread that is no
 * progress update. Each status is read by itself, by its own partial index: the
 * two asked for at once would read every row ever sent.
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
  ) w WHERE w.behind`;
