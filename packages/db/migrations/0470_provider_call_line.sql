CREATE TABLE "provider_call_line" (
	"connection_id" text NOT NULL,
	"model" text NOT NULL,
	"line_key" text NOT NULL,
	"grade" text NOT NULL,
	"waiting_since" timestamp with time zone NOT NULL,
	"last_asked_at" timestamp with time zone NOT NULL,
	"passed_at" timestamp with time zone,
	"passed_exchange_id" uuid,
	CONSTRAINT "provider_call_line_connection_id_model_line_key_pk" PRIMARY KEY("connection_id","model","line_key"),
	CONSTRAINT "provider_call_line_grade_check" CHECK ("provider_call_line"."grade" IN ('first', 'second'))
);
--> statement-breakpoint
ALTER TABLE "provider_throttles" ADD COLUMN "probe_out_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "provider_call_line_exchange_idx" ON "provider_call_line" USING btree ("passed_exchange_id");