-- migrate:no-transaction
-- The `approval_dm` outbox kind: a parked turn's approval wait told to one
-- approver in their direct message with the agent, its channel the person's
-- Slack user id. The channel CHECK lets this kind name a Slack user beside a
-- model notice. Both CHECKs only widen, so no row a release wrote fails them;
-- they are added NOT VALID and validated in statements of their own, so no
-- scan holds a write lock. Every statement may run again.
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";
