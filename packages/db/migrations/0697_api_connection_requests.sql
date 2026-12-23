-- migrate:no-transaction
-- Each statement commits on its own and may run again, so the foreign keys'
-- locks on sessions, attempts and turns are never held together (as
-- 0549_egress_accesses). A connection becomes the workspace's or one agent's:
-- the names become unique within a level, so an agent can override a
-- workspace name, and the narrower indexes are built before the
-- workspace-wide constraints go.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "egress_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"attempt_id" text NOT NULL,
	"turn_id" bigint,
	"requester_kind" text,
	"requester_id" text,
	"connection_id" uuid NOT NULL,
	"key_subject" text,
	"key_version" integer,
	"method" text NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"path" text NOT NULL,
	"path_truncated" boolean DEFAULT false NOT NULL,
	"allowed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"status" integer,
	"bytes_sent" bigint,
	"bytes_received" bigint,
	"end_reason" text,
	CONSTRAINT "egress_requests_value_check" CHECK (("egress_requests"."key_subject" IS NULL) = ("egress_requests"."key_version" IS NULL) AND "egress_requests"."port" BETWEEN 1 AND 65535 AND char_length("egress_requests"."host") <= 253 AND octet_length("egress_requests"."path") <= 2048)
);
--> statement-breakpoint
ALTER TABLE "egress_requests" DROP CONSTRAINT IF EXISTS "egress_requests_session_id_sessions_id_fk", ADD CONSTRAINT "egress_requests_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_requests" DROP CONSTRAINT IF EXISTS "egress_requests_attempt_id_attempts_id_fk", ADD CONSTRAINT "egress_requests_attempt_id_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_requests" DROP CONSTRAINT IF EXISTS "egress_requests_turn_id_turns_id_fk", ADD CONSTRAINT "egress_requests_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "egress_requests_agent_idx" ON "egress_requests" USING btree ("workspace_id","agent_id","allowed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "egress_requests_session_idx" ON "egress_requests" USING btree ("session_id","allowed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "egress_requests_connection_idx" ON "egress_requests" USING btree ("connection_id","allowed_at") WHERE "egress_requests"."key_subject" IS NOT NULL;--> statement-breakpoint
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
