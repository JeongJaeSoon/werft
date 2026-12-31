CREATE TABLE "repository_dependabot_alerts" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"state" text,
	"packages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"tried_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	CONSTRAINT "repository_dependabot_alerts_pk" PRIMARY KEY("workspace_id","repository_id"),
	CONSTRAINT "repository_dependabot_alerts_state_check" CHECK ("repository_dependabot_alerts"."state" IN ('read','off','not_permitted','failed'))
);
--> statement-breakpoint
ALTER TABLE "agent_work_reads" ADD COLUMN "told_words" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_work_reads" ADD COLUMN "of_update" boolean;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "told_updates" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "includes_dependabot_alerts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_dependabot_alerts" ADD CONSTRAINT "repository_dependabot_alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_dependabot_alerts" ADD CONSTRAINT "repository_dependabot_alerts_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE no action ON UPDATE no action;