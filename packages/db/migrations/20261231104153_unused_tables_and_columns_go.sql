-- migrate:no-transaction
-- contract: memory_derivations last used by v0.6.7
-- contract: memory_tombstones last used by v0.6.7
-- contract: memory_candidate_releases last used by v0.6.7
-- contract: memory_candidates last used by v0.6.7
-- contract: memory_promotions last used by v0.6.7
-- contract: bootstrap_token_uses last used by v0.3.0
-- contract: judgment_buffer_overflows last used by v0.6.11
-- contract: slack_thread_bot_turns last used by v0.6.12
-- contract: workers last used by v0.6.10
-- contract: agent_pull_request_settings last used by v0.6.6
-- contract: provider_usage.first_header_ms last used by v0.6.21
-- contract: session_event_archives.activity last used by v0.6.21
-- contract: session_event_archives.activity_through last used by v0.6.21
-- contract: session_links.visibility last used by v0.6.21
-- contract: agent_github_settings.push_approval last used by v0.6.21
-- contract: agent_releases.note last used by v0.6.21
-- contract: provider_connections.auto_mode last used by v0.6.21
-- contract: provider_connections.model_families last used by v0.7.0
-- contract: agents.auto_model_migration last used by v0.7.0
-- contract: agents.model_migration_failed_revision last used by v0.7.0
-- contract: agents.model_migration_failure last used by v0.7.0
-- contract: agents.model_migration_failed_at last used by v0.7.0
-- contract: github_workspace_settings.pull_request last used by v0.7.0
-- contract: github_workspace_settings.pull_request_revision last used by v0.7.0
-- contract: login_settings.operator_key_max_days last used by v0.7.0
-- contract: login_settings.org_admin_key_max_days last used by v0.7.0
-- Each statement commits on its own, so no two tables are locked for longer
-- than one DROP takes, and a wait on another session's lock ends. Every one
-- may run again after a failure part way. No CASCADE: what someone else built
-- on one of these stops the upgrade and is not taken along.
SET lock_timeout = '30s';--> statement-breakpoint
DROP TABLE IF EXISTS "memory_candidate_releases";--> statement-breakpoint
DROP TABLE IF EXISTS "memory_candidates";--> statement-breakpoint
DROP TABLE IF EXISTS "memory_derivations";--> statement-breakpoint
DROP TABLE IF EXISTS "memory_promotions";--> statement-breakpoint
DROP TABLE IF EXISTS "memory_tombstones";--> statement-breakpoint
DROP TABLE IF EXISTS "agent_pull_request_settings";--> statement-breakpoint
DROP TABLE IF EXISTS "bootstrap_token_uses";--> statement-breakpoint
DROP TABLE IF EXISTS "judgment_buffer_overflows";--> statement-breakpoint
DROP TABLE IF EXISTS "slack_thread_bot_turns";--> statement-breakpoint
DROP TABLE IF EXISTS "workers";--> statement-breakpoint
-- A CHECK on a dropped column alone goes with it. The start repository's goes
-- by name: its column stays until no running release names it, and a save that
-- no longer clears the column may take that repository off the agent.
ALTER TABLE "agent_github_settings" DROP CONSTRAINT IF EXISTS "agent_github_settings_start_check", DROP COLUMN IF EXISTS "push_approval";--> statement-breakpoint
ALTER TABLE "agent_releases" DROP COLUMN IF EXISTS "note";--> statement-breakpoint
ALTER TABLE "agents" DROP COLUMN IF EXISTS "auto_model_migration", DROP COLUMN IF EXISTS "model_migration_failed_revision", DROP COLUMN IF EXISTS "model_migration_failure", DROP COLUMN IF EXISTS "model_migration_failed_at";--> statement-breakpoint
ALTER TABLE "github_workspace_settings" DROP COLUMN IF EXISTS "pull_request", DROP COLUMN IF EXISTS "pull_request_revision";--> statement-breakpoint
ALTER TABLE "login_settings" DROP CONSTRAINT IF EXISTS "login_settings_lifetime_days_check", DROP COLUMN IF EXISTS "operator_key_max_days", DROP COLUMN IF EXISTS "org_admin_key_max_days", ADD CONSTRAINT "login_settings_lifetime_days_check" CHECK ("login_settings"."web_session_max_days" BETWEEN 1 AND 365 AND "login_settings"."personal_key_max_days" BETWEEN 1 AND 365 AND "login_settings"."agent_key_max_days" BETWEEN 1 AND 365);--> statement-breakpoint
ALTER TABLE "provider_connections" DROP COLUMN IF EXISTS "model_families", DROP COLUMN IF EXISTS "auto_mode";--> statement-breakpoint
ALTER TABLE "provider_usage" DROP COLUMN IF EXISTS "first_header_ms";--> statement-breakpoint
ALTER TABLE "session_event_archives" DROP COLUMN IF EXISTS "activity", DROP COLUMN IF EXISTS "activity_through";--> statement-breakpoint
ALTER TABLE "session_links" DROP COLUMN IF EXISTS "visibility";--> statement-breakpoint
RESET lock_timeout;
