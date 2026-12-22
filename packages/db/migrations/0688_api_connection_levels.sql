-- migrate:no-transaction
-- A connection is the workspace's or one agent's. The names become unique
-- within a level, so an agent can override a workspace name: the narrower
-- indexes are built before the workspace-wide constraints go. Each statement
-- commits on its own and may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "api_connection_fields" ADD COLUMN IF NOT EXISTS "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "api_connections" ADD COLUMN IF NOT EXISTS "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "api_connections" ADD COLUMN IF NOT EXISTS "opens_hosts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "api_connections" DROP CONSTRAINT IF EXISTS "api_connections_agent_fk", ADD CONSTRAINT "api_connections_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "api_connections" VALIDATE CONSTRAINT "api_connections_agent_fk";--> statement-breakpoint
ALTER TABLE "api_connections" DROP CONSTRAINT IF EXISTS "api_connections_opens_hosts_check", ADD CONSTRAINT "api_connections_opens_hosts_check" CHECK ("api_connections"."opens_hosts" OR "api_connections"."agent_id" IS NOT NULL) NOT VALID;--> statement-breakpoint
ALTER TABLE "api_connections" VALIDATE CONSTRAINT "api_connections_opens_hosts_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "api_connection_fields_workspace_env_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "api_connection_fields_workspace_env_name_idx" ON "api_connection_fields" USING btree ("workspace_id","env_name") WHERE "api_connection_fields"."agent_id" IS NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "api_connection_fields_agent_env_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "api_connection_fields_agent_env_name_idx" ON "api_connection_fields" USING btree ("workspace_id","agent_id","env_name") WHERE "api_connection_fields"."agent_id" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "api_connections_workspace_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "api_connections_workspace_name_idx" ON "api_connections" USING btree ("workspace_id","name") WHERE "api_connections"."agent_id" IS NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "api_connections_agent_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "api_connections_agent_name_idx" ON "api_connections" USING btree ("workspace_id","agent_id","name") WHERE "api_connections"."agent_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "api_connection_fields" DROP CONSTRAINT IF EXISTS "api_connection_fields_env_name_key";--> statement-breakpoint
ALTER TABLE "api_connections" DROP CONSTRAINT IF EXISTS "api_connections_name_key";--> statement-breakpoint
RESET lock_timeout;
