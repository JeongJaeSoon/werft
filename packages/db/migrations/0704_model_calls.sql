-- How each model call ended, a row a try, beside the money's tables. A new
-- table, empty until an API of this version runs: calls from before it have
-- no row, and an image before it never reads or writes one.
CREATE TABLE "model_calls" (
	"exchange_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"workspace_id" uuid,
	"agent_id" uuid,
	"connection_id" text,
	"session_id" uuid,
	"conversation_id" uuid,
	"requester_user_id" uuid,
	"attempt_id" text,
	"turn_sequence" integer,
	"model" text NOT NULL,
	"ended_as" text NOT NULL,
	"http_status" integer,
	"stream_error" text,
	"provider_request_id" text,
	"provider_message_id" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_creation_input_tokens" integer,
	"cache_read_input_tokens" integer,
	"first_header_ms" integer,
	"duration_ms" integer,
	"ended_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "model_calls_kind_check" CHECK ("model_calls"."kind" IN ('session','session_title','m1','m2','summary','achievement_judgment')),
	CONSTRAINT "model_calls_ended_as_check" CHECK ("model_calls"."ended_as" IN ('succeeded','busy','error','unreached','broken','stopped','cut','unreported')),
	CONSTRAINT "model_calls_stream_error_check" CHECK ("model_calls"."stream_error" IS NULL OR ("model_calls"."ended_as" = 'broken' AND "model_calls"."stream_error" IN ('overloaded_error','rate_limit_error','api_error','timeout_error','authentication_error','permission_error','billing_error','invalid_request_error','not_found_error','request_too_large','other'))),
	CONSTRAINT "model_calls_times_check" CHECK ("model_calls"."first_header_ms" >= 0 AND "model_calls"."duration_ms" >= 0)
);
--> statement-breakpoint
-- Rows are only added, and a month is counted from the index alone where
-- vacuum has been: after a hundredth more of them, not the fifth it waits for.
ALTER TABLE "model_calls" SET (autovacuum_vacuum_insert_scale_factor = 0.01);--> statement-breakpoint
CREATE INDEX "model_calls_workspace_idx" ON "model_calls" USING btree ("workspace_id","ended_at","session_id","conversation_id","agent_id","connection_id","model","ended_as","http_status","first_header_ms","input_tokens","output_tokens","cache_creation_input_tokens","cache_read_input_tokens","kind","duration_ms","requester_user_id") WHERE "model_calls"."workspace_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "model_calls_session_idx" ON "model_calls" USING btree ("session_id","ended_at","workspace_id","agent_id","connection_id","model","kind","ended_as","http_status","first_header_ms","duration_ms","input_tokens","output_tokens","cache_creation_input_tokens","cache_read_input_tokens","recorded_at") WHERE "model_calls"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "model_calls_conversation_idx" ON "model_calls" USING btree ("conversation_id","ended_at","workspace_id","agent_id","connection_id","model","kind","ended_as","http_status","first_header_ms","duration_ms","input_tokens","output_tokens","cache_creation_input_tokens","cache_read_input_tokens","recorded_at") WHERE "model_calls"."conversation_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "model_calls_requester_idx" ON "model_calls" USING btree ("requester_user_id","ended_at") WHERE "model_calls"."requester_user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "model_calls_provider_request_idx" ON "model_calls" USING btree ("provider_request_id") WHERE "model_calls"."provider_request_id" IS NOT NULL;