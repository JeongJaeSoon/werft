-- migrate:no-transaction
-- The `channel_scope_notice` outbox kind: the line telling a channel that
-- turned public who now sees its sessions. The kind CHECK of slack_outbox
-- only widens, so no row a release wrote fails it; it is dropped and added
-- again NOT VALID in one statement, so no write lands between, then validated
-- in a statement of its own, so no scan holds a write lock. The writers of the
-- table would queue behind the ALTER while it waits on another session's lock,
-- so the wait ends, and the migration is run again: every statement may run
-- again. An image before this one neither writes nor claims the kind.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction', 'publish_notice', 'channel_scope_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
