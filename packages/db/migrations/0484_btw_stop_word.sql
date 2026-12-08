-- Whether a Slack inbox row is a stop word alone, and the backoff of a row
-- that waits for its By The Way turn's end: a stop word behind such a row in
-- its thread does not wait for it. No row is rewritten: the columns have no
-- default, and an image from before writes neither, which reads as waiting as
-- before. Slack intake would queue behind the statement while it waits on
-- another session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_inbound_events" ADD COLUMN IF NOT EXISTS "stop_word" boolean;--> statement-breakpoint
ALTER TABLE "slack_inbound_events" ADD COLUMN IF NOT EXISTS "answer_wait_until" timestamp with time zone;--> statement-breakpoint
RESET lock_timeout;
