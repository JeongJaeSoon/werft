-- migrate:no-transaction
-- The draft a person starts in their direct message, where their words do not
-- say the task, and the memory folders a conversation turn was handed.
--
-- The new column has no default, so no row is rewritten and none is
-- backfilled. The ALTER and the foreign key would queue writers behind them
-- while they wait on another session's lock, so that wait ends. Every
-- statement may run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "web_task_drafts" (
	"turn_id" uuid PRIMARY KEY NOT NULL,
	"body" text NOT NULL,
	"repository" text,
	"sources" jsonb NOT NULL,
	"accepted_body" text,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_task_drafts_accepted_check" CHECK (("web_task_drafts"."accepted_body" IS NULL) = ("web_task_drafts"."accepted_at" IS NULL)),
	CONSTRAINT "web_task_drafts_turn_id_conversation_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "memory_folder_ids" uuid[];--> statement-breakpoint
RESET lock_timeout;
