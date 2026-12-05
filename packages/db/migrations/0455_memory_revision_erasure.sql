-- migrate:no-transaction
-- A person may erase an earlier revision's text: erased_at and erased_by say
-- when and who, the body is left empty and the unmerged lines null, and the
-- revision keeps its place (number, time, author). Both columns are nullable
-- with no default: no row is rewritten, and a control host from before them
-- writes revisions as it did. The constraints go in NOT VALID, then are
-- validated each in a statement of its own, outside a transaction, so the
-- scan holds no lock that stops reads or writes; every row before passes
-- them. The body check is dropped and added in one statement, so no write
-- lands between. The table's writers would queue behind an ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is
-- run again. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "erased_by" uuid;--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_erased_by_users_id_fk", ADD CONSTRAINT "memory_revisions_erased_by_users_id_fk" FOREIGN KEY ("erased_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_erased_check", ADD CONSTRAINT "memory_revisions_erased_check" CHECK (("memory_revisions"."erased_at" IS NULL) = ("memory_revisions"."erased_by" IS NULL) AND ("memory_revisions"."erased_at" IS NULL OR ("memory_revisions"."body" = '' AND "memory_revisions"."unmerged" IS NULL))) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_body_check", ADD CONSTRAINT "memory_revisions_body_check" CHECK (octet_length("memory_revisions"."body") BETWEEN 1 AND 32768 OR ("memory_revisions"."erased_at" IS NOT NULL AND "memory_revisions"."body" = '')) NOT VALID;--> statement-breakpoint
-- An erasure is the one change of a revision's text: once, from a revision
-- with its text, touching nothing but the body, the unmerged lines and the
-- two erasure columns (the checks above say what it leaves). After it the
-- revision changes no more, its scan status included.
CREATE OR REPLACE FUNCTION "memory_revisions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
  ELSIF OLD."erased_at" IS NULL AND NEW."erased_at" IS NOT NULL
    AND (NEW."document_id", NEW."revision", NEW."title", NEW."body_sha256", NEW."scan_status", NEW."author_user_id", NEW."author_session_id", NEW."author_turn_id", NEW."author_system", NEW."sources", NEW."reverted_to", NEW."adopted_at", NEW."created_at")
      IS NOT DISTINCT FROM (OLD."document_id", OLD."revision", OLD."title", OLD."body_sha256", OLD."scan_status", OLD."author_user_id", OLD."author_session_id", OLD."author_turn_id", OLD."author_system", OLD."sources", OLD."reverted_to", OLD."adopted_at", OLD."created_at") THEN
    RETURN NEW;
  ELSIF (NEW."document_id", NEW."revision", NEW."title", NEW."body", NEW."body_sha256", NEW."author_user_id", NEW."author_session_id", NEW."author_turn_id", NEW."author_system", NEW."sources", NEW."reverted_to", NEW."created_at", NEW."erased_at", NEW."erased_by")
      IS NOT DISTINCT FROM (OLD."document_id", OLD."revision", OLD."title", OLD."body", OLD."body_sha256", OLD."author_user_id", OLD."author_session_id", OLD."author_turn_id", OLD."author_system", OLD."sources", OLD."reverted_to", OLD."created_at", OLD."erased_at", OLD."erased_by")
    AND (OLD."adopted_at" IS NULL OR NEW."adopted_at" IS NOT DISTINCT FROM OLD."adopted_at")
    AND (OLD."erased_at" IS NULL OR NEW."scan_status" IS NOT DISTINCT FROM OLD."scan_status") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'memory revision %/% is immutable', OLD."document_id", OLD."revision"
    USING ERRCODE = 'check_violation', CONSTRAINT = 'memory_revisions_immutable';
END;
$$;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_erased_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_erased_check";--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_body_check";
