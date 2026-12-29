-- Shares are written with every new session of a direct message or a private
-- channel, and their writers would queue behind this lock, so the wait ends and
-- the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_shares" ADD COLUMN "chosen_scope" text, ADD COLUMN "chosen_revision" integer;--> statement-breakpoint
RESET lock_timeout;
