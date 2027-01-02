import { SURFACE_CARD_SETTLE_WINDOW_MS } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { slackOutbox } from "../schema.ts";

export type Raw = Record<string, unknown>;

export const ms = (value: number) =>
  sql`make_interval(secs => ${value / 1000})`;

export const released = { claimToken: null, leaseExpiresAt: null } as const;

export const CARD_RELEASED = sql`
  settle_claim_token = NULL, settle_lease_expires_at = NULL,
  settle_inflight_at = NULL`;

/** What is kept of a post still up whose row was written again: what it shows. */
export const saidMark = (row: SQL) =>
  sql`('said:' || coalesce(${row}.body ->> 'tells', ''))`;

/**
 * For a write that changes what a post says: a draw under way may have read
 * the row before it, so its edit is taken as uncertain and the post is drawn
 * again a window later. Without `settleNextAt` it is claimed again at once,
 * over and over, until the window has passed.
 */
export const outdatesDraw = () => {
  const o = slackOutbox;
  const drawing = sql`${o.settleClaimToken} IS NOT NULL`;
  return {
    settleUncertainRev: sql`${o.settleUncertainRev} + CASE WHEN ${drawing} THEN 1 ELSE 0 END`,
    settleUncertainLatestAt: sql`CASE WHEN ${drawing}
      THEN greatest(${o.settleUncertainLatestAt}, now())
      ELSE ${o.settleUncertainLatestAt} END`,
    settleNextAt: sql`CASE WHEN ${drawing}
      THEN greatest(${o.settleNextAt},
        greatest(${o.settleUncertainLatestAt}, now()) + ${ms(SURFACE_CARD_SETTLE_WINDOW_MS)})
      ELSE ${o.settleNextAt} END`,
  };
};

/**
 * A row that names what it tells (`body.tells`) in a post of its own: one its
 * person alone was shown takes no edit, a message edited in place says itself
 * what it shows, and a reply's line is `OWED_REPLY`'s.
 */
const TOLD_POST = sql.raw(
  "(o.body ? 'tells' AND o.progress_key IS NULL AND o.kind <> 'reply' AND (o.kind <> 'notice' OR o.body ? 'by_dm'))",
);

// A sent reply whose line, of whom the work waits for, is owed a redraw.
export const OWED_REPLY = sql`
  o.kind = 'reply' AND o.status = 'sent' AND o.slack_ts IS NOT NULL
  AND (o.settle_state = 'due' OR (o.settle_uncertain_latest_at IS NOT NULL
    AND o.settle_state IS DISTINCT FROM 'abandoned'))`;

// The posts a redraw may still be owed, not one emptied (settle_idx).
export const SENT_CARD = sql`
  (o.kind IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction', 'look_around_proposal') OR o.body ->> 'wait_id' IS NOT NULL OR o.body ->> 'called' IS NOT NULL OR ${TOLD_POST}) AND o.status = 'sent' AND o.slack_ts IS NOT NULL
  AND o.settle_state IS DISTINCT FROM 'abandoned' AND o.body ->> 'text' <> ''`;
