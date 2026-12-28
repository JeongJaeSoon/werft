CREATE TABLE "model_call_archives" (
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"part" integer NOT NULL,
	"object_key" text NOT NULL,
	"version_id" text NOT NULL,
	"sha256" text NOT NULL,
	"call_count" integer NOT NULL,
	"bytes" bigint NOT NULL,
	"first_ended_at" timestamp with time zone NOT NULL,
	"last_ended_at" timestamp with time zone NOT NULL,
	"named_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_call_archives_workspace_id_day_part_pk" PRIMARY KEY("workspace_id","day","part"),
	CONSTRAINT "model_call_archives_calls_check" CHECK ("model_call_archives"."call_count" > 0 AND "model_call_archives"."first_ended_at" <= "model_call_archives"."last_ended_at")
);
--> statement-breakpoint
CREATE INDEX "model_call_archives_named_idx" ON "model_call_archives" USING gin ("named_ids");