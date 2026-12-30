-- migrate:no-transaction
-- A look-around may be on before anyone chose where it looks, and a proposal
-- may be withdrawn because the home channel was archived. Both CHECKs allow
-- more than before, so rows there pass and an older image's writes do too:
-- each is added NOT VALID, dropped first in the same statement so no write
-- lands between, then validated in a statement of its own. The ALTERs would
-- queue writers behind them while they wait on another session's lock, so that
-- wait ends. Every statement may run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routines" DROP CONSTRAINT IF EXISTS "routines_kind_check", ADD CONSTRAINT "routines_kind_check" CHECK ("routines"."kind" IN ('task','look_around') AND CASE WHEN "routines"."kind" = 'look_around' THEN "routines"."thread_ts" IS NULL AND "routines"."sources" IS NOT NULL AND jsonb_typeof("routines"."sources") = 'array' ELSE "routines"."sources" IS NULL END) NOT VALID;--> statement-breakpoint
ALTER TABLE "routines" VALIDATE CONSTRAINT "routines_kind_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work','target_gone','target_closed','unposted','no_home','home_off','home_outsiders','home_unconfirmed','home_archived'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
RESET lock_timeout;
