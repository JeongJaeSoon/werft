CREATE TABLE "agent_work_reads" (
	"turn_id" uuid,
	"session_id" uuid,
	"work_id" uuid NOT NULL,
	"channel_ids" text[],
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_work_reads_reader_check" CHECK (num_nonnulls("agent_work_reads"."turn_id", "agent_work_reads"."session_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "agent_work_reads" ADD CONSTRAINT "agent_work_reads_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_work_reads" ADD CONSTRAINT "agent_work_reads_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_work_reads_turn_idx" ON "agent_work_reads" USING btree ("turn_id","work_id") WHERE "agent_work_reads"."turn_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_work_reads_session_idx" ON "agent_work_reads" USING btree ("session_id","work_id") WHERE "agent_work_reads"."session_id" IS NOT NULL;