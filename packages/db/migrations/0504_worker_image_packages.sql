-- migrate:no-transaction
-- The package list each worker image announces by digest, kept once per
-- digest, and the digest each attempt's claim announced: a worker hands in
-- only the list its own claim named. The column is nullable with no default,
-- so no attempts row is rewritten and every attempt from before reads null
-- (announced none). attempts gains a row at every claim, and its writers
-- would queue behind the ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again. An older image neither reads nor writes either.
CREATE TABLE IF NOT EXISTS "worker_image_packages" (
	"digest" text PRIMARY KEY NOT NULL,
	"packages" jsonb NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "image_packages_digest" text;--> statement-breakpoint
RESET lock_timeout;
