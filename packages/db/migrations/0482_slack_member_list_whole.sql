-- A channel's member list is kept whole however many people are in it.
-- Dropping a check reads no row. Writers of the cache would queue behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_channel_member_cache" DROP CONSTRAINT IF EXISTS "slack_channel_member_cache_size_check";--> statement-breakpoint
RESET lock_timeout;
