-- migrate:no-transaction
-- When a person first wrote in a proposal's thread while it was open, read
-- off that post's ts: no text, no author, no ts kept. An expired proposal no
-- person answered is told from one that was answered by this alone, so the
-- console reads it without asking Slack. Only a release that writes it opens
-- a row with replies_recorded true; every row opened before, and one an older
-- image opens, keeps false, its replies unrecorded, and stays plainly
-- expired. A nullable column and a constant default, so no row is rewritten.
-- The table's writers would queue behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again. Every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "first_reply_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "replies_recorded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
