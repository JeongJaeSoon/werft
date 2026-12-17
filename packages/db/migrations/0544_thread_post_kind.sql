-- migrate:no-transaction
-- The `thread_post` outbox kind: a result a personal session attached to a
-- Slack thread posts to that thread with its post tool. The CHECK only
-- widens, so no row a release wrote fails it. It is dropped and added again
-- NOT VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. The outbox's writers
-- would queue behind the ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again. An image claims only the kinds it knows, so a row of this kind waits
-- for an image that sends it, and no session is given the tool that writes
-- one until a release after this one.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'thread_post')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
