-- migrate:no-transaction
-- The `agent_admin_dm` outbox kind: the direct message to an admin of an
-- agent that its sessions ran at a lower security level. The kind CHECK of
-- slack_outbox only widens, and so does the channel CHECK, which lets a Slack
-- user id stand as the channel of this kind too, so no row a release wrote
-- fails either; each is dropped and added again NOT VALID in one statement, so
-- no write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. The index keeps the agent's last launch at the highest
-- level (the message is sent once for each run of lowered launches after it)
-- cheap to find, and covers only those plans. It is built CONCURRENTLY so no
-- write to launch_plans waits on it; dropped first, as a build that failed
-- leaves an invalid index a second run would keep. The writers of the tables
-- would queue behind each ALTER while it waits on another session's lock, so
-- the wait ends, and the migration is run again: every statement may run
-- again. A row of the new kind has no session (its session is in its body), so
-- an image before this one neither claims it, as it knows no such kind, nor
-- closes it as addressed to no thread: it stays pending.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_channel_check", ADD CONSTRAINT "slack_outbox_channel_check" CHECK ("slack_outbox"."channel_id" !~ '^[UW]' OR "slack_outbox"."kind" IN ('model_notice', 'approval_dm', 'agent_admin_dm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_channel_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "launch_plans_agent_highest_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "launch_plans_agent_highest_idx" ON "launch_plans" USING btree ("agent_id","created_at") WHERE "launch_plans"."runtime" = 'highest';--> statement-breakpoint
RESET lock_timeout;
