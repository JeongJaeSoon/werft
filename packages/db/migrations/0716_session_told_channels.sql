-- migrate:no-transaction
-- The Slack channels a session closed to guests was told of, by id. A nullable
-- column with no default rewrites no row; such a session from before it reads
-- null, which channels being unknown. The ALTER would queue writers of the
-- table behind it while it waits on another session's lock, so the wait ends,
-- and the migration is run again: every statement may run again. An image
-- before this one never writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "told_channel_ids" text[];--> statement-breakpoint
RESET lock_timeout;
