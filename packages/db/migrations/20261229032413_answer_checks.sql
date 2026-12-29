-- migrate:no-transaction
-- What comparing a finished turn's answer with its own tool calls found, and
-- the model call that did it: `checked_session_id` on the call, `answer_check`
-- as its kind. An image before this one writes neither and ignores both.
--
-- No row is rewritten and none is backfilled. The new check of a growing table
-- is added without a scan and validated under a lock writers do not wait on.
-- The waits for other sessions' locks end, and every statement may run again
-- after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "answer_checks" (
	"turn_id" bigint PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"outcome" text,
	"mismatches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"discarded" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	CONSTRAINT "answer_checks_outcome_check" CHECK ("answer_checks"."outcome" IN ('agrees', 'differs', 'no_answer', 'no_budget', 'failed')),
	CONSTRAINT "answer_checks_finished_check" CHECK (("answer_checks"."outcome" IS NULL) = ("answer_checks"."checked_at" IS NULL) AND ("answer_checks"."outcome" IS NOT DISTINCT FROM 'differs') = ("answer_checks"."mismatches" <> '[]'::jsonb)),
	CONSTRAINT "answer_checks_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "answer_checks_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "answer_checks_session_idx" ON "answer_checks" USING btree ("session_id");--> statement-breakpoint
ALTER TABLE "conversation_calls" ADD COLUMN IF NOT EXISTS "checked_session_id" uuid;--> statement-breakpoint
ALTER TABLE "model_calls" DROP CONSTRAINT IF EXISTS "model_calls_kind_check", ADD CONSTRAINT "model_calls_kind_check" CHECK ("model_calls"."kind" IN ('session','session_title','m1','m2','summary','achievement_judgment','answer_check')) NOT VALID;--> statement-breakpoint
ALTER TABLE "model_calls" VALIDATE CONSTRAINT "model_calls_kind_check";--> statement-breakpoint
RESET lock_timeout;
