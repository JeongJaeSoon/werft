CREATE TABLE "agent_work_reads" (
	"turn_id" uuid,
	"session_id" uuid,
	"work_id" uuid NOT NULL,
	"channel_ids" text[],
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_work_reads_reader_check" CHECK (num_nonnulls("agent_work_reads"."turn_id", "agent_work_reads"."session_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "told_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"attempt_id" text NOT NULL,
	"digest" "bytea" NOT NULL,
	"error" jsonb NOT NULL,
	"names" text[] DEFAULT '{}' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_work_reads" ADD CONSTRAINT "agent_work_reads_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_work_reads" ADD CONSTRAINT "agent_work_reads_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "told_errors" ADD CONSTRAINT "told_errors_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "told_errors" ADD CONSTRAINT "told_errors_attempt_id_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_work_reads_turn_idx" ON "agent_work_reads" USING btree ("turn_id","work_id") WHERE "agent_work_reads"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_work_reads_session_idx" ON "agent_work_reads" USING btree ("session_id","work_id") WHERE "agent_work_reads"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "told_errors_session_idx" ON "told_errors" USING btree ("session_id","digest");--> statement-breakpoint
CREATE INDEX "told_errors_attempt_idx" ON "told_errors" USING btree ("attempt_id","at");