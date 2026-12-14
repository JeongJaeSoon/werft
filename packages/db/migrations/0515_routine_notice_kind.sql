-- migrate:no-transaction
-- The `routine_notice` outbox kind: Werft's own lines about a routine, a run's
-- first line with its [Pause] among them. The CHECK only widens, so no row a
-- release wrote fails it. It is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock. The outbox's writers would queue behind
-- the ALTER while it waits on another session's lock, so the wait ends, and
-- the migration is run again: every statement may run again. An image from
-- this release on claims only the kinds it knows, so a row of this kind waits
-- for an image that sends it; an older one claims every kind and fails on
-- this one, so no row of it is written until the release after this one.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
