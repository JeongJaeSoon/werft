-- The posts a person asked for handed work with. A nullable column with no
-- default, so no row is read or written, and the wait for the table ends.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "agent_handoffs" ADD COLUMN "asked_posts" jsonb;
