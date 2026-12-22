-- migrate:no-transaction
-- A task proposal may come from a look-around routine's run as well as a
-- conversation turn: such a row has no thread, turn or message, and names its
-- run and its target instead. The new columns are nullable or have a constant
-- default, so no row is rewritten, and every row there reads `conversation`
-- with its four columns set. The CHECK and the foreign key are added NOT VALID
-- in one statement with the drop of any earlier one, so no write lands
-- between, then validated in a statement of their own, so no scan holds a
-- write lock; only then do the four columns take a null, which the CHECK
-- allows a look-around row alone. The indexes are built CONCURRENTLY so no
-- write waits on them, dropped first, as a build that failed leaves an invalid
-- index a second run would keep. The table's writers would queue behind each
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again. An image before this
-- one writes conversation rows alone and lists none of the others; go back to
-- one only with no look-around row left.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "source_kind" text DEFAULT 'conversation' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "routine_run_id" uuid;--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "target_key" text;--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_source_kind_check", ADD CONSTRAINT "task_proposals_source_kind_check" CHECK (CASE "task_proposals"."source_kind"
        WHEN 'conversation' THEN "task_proposals"."conversation_id" IS NOT NULL AND "task_proposals"."topic_id" IS NOT NULL AND "task_proposals"."turn_id" IS NOT NULL AND "task_proposals"."source_ts" IS NOT NULL AND "task_proposals"."routine_run_id" IS NULL AND "task_proposals"."target_key" IS NULL
        WHEN 'look_around' THEN "task_proposals"."conversation_id" IS NULL AND "task_proposals"."topic_id" IS NULL AND "task_proposals"."turn_id" IS NULL AND "task_proposals"."source_ts" IS NULL AND "task_proposals"."routine_run_id" IS NOT NULL AND "task_proposals"."target_key" IS NOT NULL AND char_length("task_proposals"."target_key") BETWEEN 1 AND 1024
        ELSE false
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_source_kind_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_routine_run_fk", ADD CONSTRAINT "task_proposals_routine_run_fk" FOREIGN KEY ("routine_run_id") REFERENCES "public"."routine_runs"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_routine_run_fk";--> statement-breakpoint
ALTER TABLE "task_proposals" ALTER COLUMN "conversation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" ALTER COLUMN "topic_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" ALTER COLUMN "turn_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_proposals" ALTER COLUMN "source_ts" DROP NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "task_proposals_target_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "task_proposals_target_idx" ON "task_proposals" USING btree ("workspace_id","agent_id","target_key") WHERE "task_proposals"."target_key" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "task_proposals_routine_run_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "task_proposals_routine_run_idx" ON "task_proposals" USING btree ("routine_run_id") WHERE "task_proposals"."routine_run_id" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
