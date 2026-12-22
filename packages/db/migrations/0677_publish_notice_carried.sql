-- migrate:no-transaction
-- The outbox row of a channel introduction that carried an agent's publish
-- notice, by its dedupe key: null on every app that was there, and until one
-- carries it. A nullable column with no default rewrites no row. The ALTER
-- would queue the writers of the table behind it while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again. An image before this one never writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN IF NOT EXISTS "notice_outbox_key" text;--> statement-breakpoint
RESET lock_timeout;
