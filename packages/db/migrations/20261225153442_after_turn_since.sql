-- From when a thread that hears only of its work's ends takes what its agent
-- says after a turn ended: for the threads there now, from this migration on,
-- so no answer from before it is posted late. An image before this one
-- neither writes nor reads it.
--
-- now() is read once, so the default is kept in the catalog and no row is
-- rewritten. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_links" ADD COLUMN IF NOT EXISTS "after_turn_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
RESET lock_timeout;
