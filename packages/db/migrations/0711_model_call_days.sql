-- migrate:no-transaction
-- The model calls of a day added up, for a month of them to be told without
-- reading each. Empty until the reconciler adds the days up, the newest first,
-- those from before this too; until it has, each day is read from its calls.
-- An older image reads and writes none of these. The index is built
-- concurrently, as calls are being recorded; every statement may run again.
CREATE TABLE IF NOT EXISTS "model_call_added_days" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" integer NOT NULL,
	"checked" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_call_day_hours" (
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"open" boolean NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"connection_id" text,
	"model" text NOT NULL,
	"ended_as" text NOT NULL,
	"calls" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_call_day_places" (
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"open" boolean NOT NULL,
	"session_id" uuid,
	"conversation_id" uuid,
	"calls" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_call_day_sums" (
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"open" boolean NOT NULL,
	"agent_id" uuid,
	"connection_id" text,
	"model" text NOT NULL,
	"kind" text NOT NULL,
	"ended_as" text NOT NULL,
	"http_status" integer,
	"slow" boolean NOT NULL,
	"waits_ms" integer[] NOT NULL,
	"waits_calls" integer[] NOT NULL,
	"calls" integer NOT NULL,
	"input_tokens" bigint,
	"output_tokens" bigint,
	"cache_creation_input_tokens" bigint,
	"cache_read_input_tokens" bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_call_day_hours_idx" ON "model_call_day_hours" USING btree ("workspace_id","open","day");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_call_day_places_idx" ON "model_call_day_places" USING btree ("workspace_id","open","day");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_call_day_sums_idx" ON "model_call_day_sums" USING btree ("workspace_id","open","day");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "model_calls_rest_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "model_calls_rest_idx" ON "model_calls" USING btree ("workspace_id","ended_at") WHERE "model_calls"."ended_as" = 'unreported' OR "model_calls"."recorded_at" >= ((date_trunc('day', "model_calls"."ended_at" AT TIME ZONE 'UTC') + interval '25 hours') AT TIME ZONE 'UTC');
