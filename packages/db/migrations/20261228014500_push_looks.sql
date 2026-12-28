-- migrate:no-transaction
-- A push says when a pull request of it was asked of GitHub, and when GitHub
-- was last asked what became of either; the index finds what is still open.
-- It also says when its sender last was at it, and what GitHub answered once
-- an end had been written that says otherwise. The new columns are nullable,
-- so no row is rewritten, and an older image writes none of them. The ALTER
-- would queue writers behind it while it waits on another session's lock, so
-- that wait ends. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_pushes" ADD COLUMN IF NOT EXISTS "pull_request_sent_at" timestamp with time zone, ADD COLUMN IF NOT EXISTS "asked_at" timestamp with time zone, ADD COLUMN IF NOT EXISTS "sending_at" timestamp with time zone, ADD COLUMN IF NOT EXISTS "later_answer" text;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "session_pushes_look_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "session_pushes_look_idx" ON "session_pushes" USING btree ("sent_at") WHERE "session_pushes"."state" = 'sent' OR "session_pushes"."pull_request_sent_at" IS NOT NULL OR "session_pushes"."later_answer" = 'unconfirmed';
