-- migrate:no-transaction
-- Every access decision is kept from here on, the ordinary allows too (an
-- allowed read, an allowed session write). The new column marks those, so
-- the audit list goes on showing the rows it showed. Its default is a
-- constant: no row is rewritten, and a row from before, or one an older
-- image writes, reads false. The index is the list's default view, built
-- CONCURRENTLY so no write to authz_decisions waits on it; dropped first, as
-- a build that failed leaves an invalid index a second run would keep.
-- A wait on another session's lock ends rather than queue the table's
-- writers behind the ALTER, and the migration is run again: every statement
-- may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "authz_decisions" ADD COLUMN IF NOT EXISTS "ordinary_allow" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "authz_decisions_listed_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "authz_decisions_listed_idx" ON "authz_decisions" USING btree ("owner_id","at") WHERE NOT "authz_decisions"."ordinary_allow";--> statement-breakpoint
RESET lock_timeout;
