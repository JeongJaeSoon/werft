-- migrate:no-transaction
-- The `publish_dm` outbox kind: the direct message to the person who first
-- published an agent. The kind CHECK of slack_outbox only widens, and so does
-- the channel CHECK, which lets a Slack user id stand as the channel of this
-- kind too, so no row a release wrote fails either; each is dropped and added
-- again NOT VALID in one statement, so no write lands between, then validated
-- in a statement of its own, so no scan holds a write lock. The writers of the
-- table would queue behind each ALTER while it waits on another session's
-- lock, so the wait ends, and the migration is run again: every statement may
-- run again. An image before this one claims only the kinds it knows, so a
-- row of the new kind stays pending for an image that sends it.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change', 'publish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check", ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm', 'agent_admin_dm', 'publish_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";--> statement-breakpoint
RESET lock_timeout;
