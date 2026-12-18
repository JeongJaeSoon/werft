-- migrate:no-transaction
-- The publish notice: the `publish_notice` outbox kind its card goes out as,
-- and the mark on an agent's Slack app of why the card waits on the team's
-- channel. The kind CHECK of slack_outbox only widens, so no row a release
-- wrote fails it; it is dropped and added again NOT VALID in one statement, so
-- no write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. The two columns are nullable with no default, so no row
-- is rewritten: every app starts with no mark. The writers of the tables would
-- queue behind each ALTER while it waits on another session's lock, so the
-- wait ends, and the migration is run again: every statement may run again.
-- An image before this one writes neither the kind nor the mark, and claims
-- only the kinds it knows.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction', 'publish_notice')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN IF NOT EXISTS "notice_hold" text;--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN IF NOT EXISTS "notice_hold_channel_id" text;--> statement-breakpoint
ALTER TABLE "slack_apps" DROP CONSTRAINT IF EXISTS "slack_apps_notice_hold_check", ADD CONSTRAINT "slack_apps_notice_hold_check" CHECK (("slack_apps"."notice_hold" IS NULL) = ("slack_apps"."notice_hold_channel_id" IS NULL) AND ("slack_apps"."notice_hold" IS NULL OR "slack_apps"."notice_hold" = 'invite_needed')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_apps" VALIDATE CONSTRAINT "slack_apps_notice_hold_check";--> statement-breakpoint
RESET lock_timeout;
