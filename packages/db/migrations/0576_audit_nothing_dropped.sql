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
-- A refusal the egress proxy reports again is counted on its row, with the
-- first and the last time, where the 50 rows an attempt could hold used to
-- drop the rest. A row is now one turn, destination, method and reason, so a
-- second method or reason refused at the same address is a row of its own.
-- count has a constant default: no row is rewritten, and a row from before
-- reads 1. The two times have no default, so such a row reads null, which is
-- its created_at; a default of now() would stamp it with this migration's
-- time. The key is built CONCURRENTLY and only then made the constraint, in
-- the statement that drops the old one, so the table is never without a key
-- and no write waits on a build. Rows from before are one per turn and
-- destination already, so none of them collide under the wider key. An older
-- image's writes name no conflict target and go on working against it; they
-- do not count a repeat until the image is replaced.
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "count" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "first_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "last_at" timestamp with time zone;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "egress_denials_repeat_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "egress_denials_repeat_idx" ON "egress_denials" USING btree ("attempt_id","turn_id","host","port","method","reason") NULLS NOT DISTINCT;--> statement-breakpoint
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_turn_host_key", DROP CONSTRAINT IF EXISTS "egress_denials_repeat_key", ADD CONSTRAINT "egress_denials_repeat_key" UNIQUE USING INDEX "egress_denials_repeat_idx";--> statement-breakpoint
-- An ordinary allow of a read that comes again within the hour (UTC) is
-- counted here, beside the one authz_decisions row that hour keeps of it:
-- that table refuses every UPDATE, and goes on refusing. A row here only
-- counts up. The trigger refuses an update that does not raise the count,
-- that moves the last time back, or that changes what the row counts. The
-- apps' role gets no DELETE on the table (app-role.ts). The table is new, so
-- its keys are built with it.
CREATE TABLE IF NOT EXISTS "authz_decision_repeats" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"read_key" "bytea" NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "authz_decision_repeats_window_key" UNIQUE("read_key","window_start"),
	CONSTRAINT "authz_decision_repeats_count_check" CHECK ("authz_decision_repeats"."count" >= 1)
);--> statement-breakpoint
CREATE OR REPLACE FUNCTION "authz_decision_repeats_count_up"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."count" <= OLD."count"
    OR NEW."last_at" < OLD."last_at"
    OR NEW."decision_id" IS DISTINCT FROM OLD."decision_id"
    OR NEW."read_key" IS DISTINCT FROM OLD."read_key"
    OR NEW."window_start" IS DISTINCT FROM OLD."window_start" THEN
    RAISE EXCEPTION 'authz_decision_repeats only counts up';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "authz_decision_repeats_count_up" ON "authz_decision_repeats";--> statement-breakpoint
CREATE TRIGGER "authz_decision_repeats_count_up" BEFORE UPDATE ON "authz_decision_repeats"
  FOR EACH ROW EXECUTE FUNCTION "authz_decision_repeats_count_up"();--> statement-breakpoint
RESET lock_timeout;
