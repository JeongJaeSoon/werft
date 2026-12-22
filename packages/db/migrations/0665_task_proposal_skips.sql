-- The open task proposals each person passed over in their own inbox. A new
-- table no release writes yet. The foreign keys lock task_proposals and users
-- while added; writes to those would queue behind a wait on another
-- session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "task_proposal_skips" (
	"proposal_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"skipped_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_proposal_skips_pkey" PRIMARY KEY("proposal_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "task_proposal_skips" ADD CONSTRAINT "task_proposal_skips_proposal_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."task_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_proposal_skips" ADD CONSTRAINT "task_proposal_skips_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;