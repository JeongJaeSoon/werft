-- migrate:no-transaction
-- Who revoked a session's execution: 'operator' (the grants command) or
-- 'admin' (a workspace admin through the API). A nullable column with no
-- default rewrites no row; a row revoked before it reads null, which is the
-- operator's, so an admin cannot lift it. The CHECK is dropped and added
-- again NOT VALID in one statement, so no write lands between, then
-- validated in a statement of its own, so no scan holds a write lock. Every
-- statement may run again. An older image never writes the column; its
-- restore of an admin's revocation fails the CHECK and is asked again on
-- the new image.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "execution_revoked_by" text;--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT IF EXISTS "sessions_execution_revoked_check", ADD CONSTRAINT "sessions_execution_revoked_check" CHECK (("sessions"."execution_revoked_at" IS NULL) = ("sessions"."execution_revoked_reason" IS NULL) AND ("sessions"."execution_revoked_by" IS NULL OR ("sessions"."execution_revoked_at" IS NOT NULL AND "sessions"."execution_revoked_by" IN ('operator', 'admin')))) NOT VALID;--> statement-breakpoint
ALTER TABLE "sessions" VALIDATE CONSTRAINT "sessions_execution_revoked_check";--> statement-breakpoint
RESET lock_timeout;
