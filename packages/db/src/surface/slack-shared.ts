import { sql } from "drizzle-orm";

export type Raw = Record<string, unknown>;

export const ms = (value: number) =>
  sql`make_interval(secs => ${value / 1000})`;

export const released = { claimToken: null, leaseExpiresAt: null } as const;

// The sent cards a redraw may still be owed, not one emptied (settle_idx).
export const SENT_CARD = sql`
  (o.kind IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction', 'look_around_proposal') OR o.body ->> 'wait_id' IS NOT NULL) AND o.status = 'sent' AND o.slack_ts IS NOT NULL
  AND o.settle_state IS DISTINCT FROM 'abandoned' AND o.body ->> 'text' <> ''`;
