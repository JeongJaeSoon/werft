-- migrate:no-transaction
-- Each statement commits on its own and may run again. In one transaction
-- the foreign keys' locks on sessions, attempts and turns are held together,
-- and live claims, replays and releases take those tables in both orders, so
-- they could deadlock with it. Here no statement contends for more than one
-- live table, and a wait on another session's lock ends rather than queue
-- that table's writers behind it; the migration is then run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "egress_access_reporters" (
	"instance_id" uuid PRIMARY KEY NOT NULL,
	"last_sequence" bigint NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "egress_accesses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid,
	"agent_id" uuid,
	"session_id" uuid NOT NULL,
	"attempt_id" text NOT NULL,
	"turn_id" bigint,
	"route" text NOT NULL,
	"route_ref" text,
	"host" text NOT NULL,
	"host_truncated" boolean DEFAULT false NOT NULL,
	"port" integer NOT NULL,
	"network" text NOT NULL,
	"first_allowed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	"connections" bigint DEFAULT 0 NOT NULL,
	"bytes_sent" bigint DEFAULT 0 NOT NULL,
	"bytes_received" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "egress_accesses_turn_route_key" UNIQUE NULLS NOT DISTINCT("attempt_id","turn_id","route","route_ref","host","port"),
	CONSTRAINT "egress_accesses_route_check" CHECK ("egress_accesses"."route" IN ('forward', 'repository', 'packages') AND ("egress_accesses"."route" = 'forward') = ("egress_accesses"."route_ref" IS NULL)),
	CONSTRAINT "egress_accesses_network_check" CHECK ("egress_accesses"."network" IN ('public', 'private')),
	CONSTRAINT "egress_accesses_port_check" CHECK ("egress_accesses"."port" BETWEEN 1 AND 65535),
	CONSTRAINT "egress_accesses_host_check" CHECK (char_length("egress_accesses"."host") <= 253),
	CONSTRAINT "egress_accesses_totals_check" CHECK ("egress_accesses"."connections" >= 0 AND "egress_accesses"."bytes_sent" >= 0 AND "egress_accesses"."bytes_received" >= 0)
);
--> statement-breakpoint
ALTER TABLE "egress_accesses" DROP CONSTRAINT IF EXISTS "egress_accesses_session_id_sessions_id_fk", ADD CONSTRAINT "egress_accesses_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_accesses" DROP CONSTRAINT IF EXISTS "egress_accesses_attempt_id_attempts_id_fk", ADD CONSTRAINT "egress_accesses_attempt_id_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_accesses" DROP CONSTRAINT IF EXISTS "egress_accesses_turn_id_turns_id_fk", ADD CONSTRAINT "egress_accesses_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "egress_accesses_agent_idx" ON "egress_accesses" USING btree ("workspace_id","agent_id","last_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "egress_accesses_session_idx" ON "egress_accesses" USING btree ("session_id","first_allowed_at");--> statement-breakpoint
-- A refusal's host is kept cut to a DNS name's 253 characters, with the
-- reason host_truncated. The host CHECK is NOT VALID and never validated:
-- a longer row from before stays until audit retention deletes it, and
-- every row written from here on is checked.
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_host_check", ADD CONSTRAINT "egress_denials_host_check" CHECK (char_length("egress_denials"."host") <= 253) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_reason_check", ADD CONSTRAINT "egress_denials_reason_check" CHECK (("egress_denials"."reason" IS NULL OR "egress_denials"."reason" IN ('blocked', 'method', 'path', 'traversal', 'rule_error', 'websocket', 'tls_handshake_failed', 'host_truncated')) AND ("egress_denials"."method" IS NULL OR "egress_denials"."method" ~ '^[A-Za-z]{1,32}$') AND ("egress_denials"."hint" IS NULL OR "egress_denials"."hint" IN ('git_fetch'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_denials" VALIDATE CONSTRAINT "egress_denials_reason_check";--> statement-breakpoint
RESET lock_timeout;
