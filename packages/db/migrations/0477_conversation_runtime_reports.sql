CREATE TABLE "conversation_runtime_reports" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"turns_at_once" integer,
	"reported_at" timestamp with time zone NOT NULL,
	CONSTRAINT "conversation_runtime_reports_single_row_check" CHECK ("conversation_runtime_reports"."id"),
	CONSTRAINT "conversation_runtime_reports_turns_at_once_check" CHECK ("conversation_runtime_reports"."turns_at_once" >= 1)
);
