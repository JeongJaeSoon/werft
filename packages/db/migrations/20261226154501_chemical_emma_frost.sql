CREATE TABLE "monitoring_connections" (
	"source" text PRIMARY KEY NOT NULL,
	"target" jsonb,
	"signals" text[] NOT NULL,
	"environment_url" text,
	"has_credential" boolean NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_connections_source_check" CHECK ("monitoring_connections"."source" = 'werft'),
	CONSTRAINT "monitoring_connections_signals_check" CHECK ("monitoring_connections"."signals" <@ ARRAY['logs', 'metrics', 'traces'] AND ("monitoring_connections"."target" IS NULL OR cardinality("monitoring_connections"."signals") > 0))
);
--> statement-breakpoint
CREATE TABLE "monitoring_metric_turns" (
	"source" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"turn" bigint NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"told" jsonb
);
--> statement-breakpoint
CREATE TABLE "monitoring_signal_states" (
	"source" text NOT NULL,
	"signal" text NOT NULL,
	"revision" integer NOT NULL,
	"last_sent_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure_reason" text,
	"failure_status" integer,
	CONSTRAINT "monitoring_signal_states_source_signal_pk" PRIMARY KEY("source","signal"),
	CONSTRAINT "monitoring_signal_states_failure_check" CHECK (("monitoring_signal_states"."failed_at" IS NULL) = ("monitoring_signal_states"."failure_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "telemetry_sender_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"service" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "telemetry_sender_tokens_service_check" CHECK ("telemetry_sender_tokens"."service" IN ('werft-slack', 'werft-scheduler', 'werft-reconciler'))
);
--> statement-breakpoint
ALTER TABLE "monitoring_metric_turns" ADD CONSTRAINT "monitoring_metric_turns_source_monitoring_connections_source_fk" FOREIGN KEY ("source") REFERENCES "public"."monitoring_connections"("source") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_signal_states" ADD CONSTRAINT "monitoring_signal_states_source_monitoring_connections_source_fk" FOREIGN KEY ("source") REFERENCES "public"."monitoring_connections"("source") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telemetry_sender_tokens_expires_at_idx" ON "telemetry_sender_tokens" USING btree ("expires_at");