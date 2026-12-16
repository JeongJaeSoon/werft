-- migrate:no-transaction
-- The `agent_account_notice` outbox kind: Werft's own lines that a guest
-- paused a channel's agent account, in the channel and in each agent admin's
-- direct message, so it may name a Slack user as its channel. Both CHECKs
-- only widen, so no row a release wrote fails them. Each is dropped and added
-- again NOT VALID in one statement, so no write lands between, then validated
-- in a statement of its own, so no scan holds a write lock. The outbox's
-- writers would queue behind the ALTER while it waits on another session's
-- lock, so the wait ends, and the migration is run again: every statement may
-- run again. An older image claims only the kinds it knows, so a row of this
-- kind waits for an image that sends it.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'agent_account_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check", ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm', 'agent_account_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";--> statement-breakpoint
RESET lock_timeout;
