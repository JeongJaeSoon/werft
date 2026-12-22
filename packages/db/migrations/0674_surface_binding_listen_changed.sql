-- migrate:no-transaction
-- Who changed what a channel hears, when, and where (a button in Slack or a
-- save in the console), and the `listen_change` outbox kind: the line a
-- proposal's thread gets when a person sets its channel to mentions only.
-- The three columns are nullable with no default, so only the catalog
-- changes and no row is rewritten; they are null until a change is made, and
-- a row has all three or none. The foreign key and the CHECK are added NOT
-- VALID and validated in statements of their own, so no scan holds a write
-- lock; the kind CHECK of slack_outbox only widens, so no row a release wrote
-- fails it, and is dropped and added again in one statement so no write lands
-- between. The writers of the tables would queue behind each ALTER while it
-- waits on another session's lock, so the wait ends, and the migration is run
-- again: every statement may run again. An image before this one neither
-- writes nor claims the kind, and reads none of the columns. To go back for
-- good: drop the three columns and their constraints.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "listen_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "listen_changed_by" uuid;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "listen_changed_via" text;--> statement-breakpoint
ALTER TABLE "surface_bindings" DROP CONSTRAINT IF EXISTS "surface_bindings_listen_changed_by_users_id_fk", ADD CONSTRAINT "surface_bindings_listen_changed_by_users_id_fk" FOREIGN KEY ("listen_changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "surface_bindings" VALIDATE CONSTRAINT "surface_bindings_listen_changed_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "surface_bindings" DROP CONSTRAINT IF EXISTS "surface_bindings_listen_changed_check", ADD CONSTRAINT "surface_bindings_listen_changed_check" CHECK (num_nulls("surface_bindings"."listen_changed_at", "surface_bindings"."listen_changed_by", "surface_bindings"."listen_changed_via") IN (0, 3) AND "surface_bindings"."listen_changed_via" IN ('slack', 'web')) NOT VALID;--> statement-breakpoint
ALTER TABLE "surface_bindings" VALIDATE CONSTRAINT "surface_bindings_listen_changed_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal', 'routine_notice', 'channel_introduction', 'publish_notice', 'channel_scope_notice', 'agent_admin_dm', 'listen_change')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
RESET lock_timeout;
