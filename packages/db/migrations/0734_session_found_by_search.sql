-- migrate:no-transaction
-- A channel read may be kept as not used for one more reason: answer_late.
-- The CHECK only widens: it is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock. The channels a session was started with
-- posts of, found by a search, go in a nullable column with no default, which
-- rewrites no row. An ALTER would queue writers of its table behind it while
-- it waits on another session's lock, so the wait ends, and the migration is
-- run again: every statement may run again. An image before this one writes
-- neither.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_channel_reads" DROP CONSTRAINT IF EXISTS "conversation_turn_channel_reads_refused_check", ADD CONSTRAINT "conversation_turn_channel_reads_refused_check" CHECK ("conversation_turn_channel_reads"."refused" IN ('not_found','private_elsewhere','not_in_channel','outsiders_here','channel_off','external_shared','sharing_unconfirmed','unavailable','search_off','search_call_again','search_rate_limited','withheld','answer_late')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turn_channel_reads" VALIDATE CONSTRAINT "conversation_turn_channel_reads_refused_check";--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "found_by_search" jsonb;--> statement-breakpoint
RESET lock_timeout;
