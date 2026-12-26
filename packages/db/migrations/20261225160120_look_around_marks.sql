CREATE TABLE "look_around_marks" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"kind" text NOT NULL,
	"mark" text,
	"asked_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "look_around_marks_pkey" PRIMARY KEY("workspace_id","repository_id","kind"),
	CONSTRAINT "look_around_marks_kind_check" CHECK ("look_around_marks"."kind" IN ('code', 'issues', 'ci')),
	CONSTRAINT "look_around_marks_read_check" CHECK ("look_around_marks"."mark" IS NULL OR "look_around_marks"."read_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "task_proposals" ADD COLUMN "undated_changes" text;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "unread_targets" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "look_around_marks" ADD CONSTRAINT "look_around_marks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "look_around_marks" ADD CONSTRAINT "look_around_marks_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE cascade ON UPDATE no action;