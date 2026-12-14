-- migrate:no-transaction
-- Six more reasons a routine's scheduled time did not run: the agent is
-- stopped, no one administers it, its channel cannot be reached, the work in
-- its thread is stopped, its team budget takes no more, Slack could not say
-- who is in its private channel. The CHECK only
-- widens, so no row a release wrote fails it. It is dropped and added again
-- NOT VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Every statement may
-- run again. No release writes these reasons yet: an image from this release
-- on reads them, and the pass that records them comes in the release after.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "routine_runs" DROP CONSTRAINT IF EXISTS "routine_runs_reason_check", ADD CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" = 'skipped') = ("routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','no_agent_admin','place_unreachable','thread_work_stopped','budget_refused','membership_unconfirmed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "routine_runs" VALIDATE CONSTRAINT "routine_runs_reason_check";--> statement-breakpoint
RESET lock_timeout;
