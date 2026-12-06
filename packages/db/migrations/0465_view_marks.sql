CREATE TABLE "view_marks" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"view" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "view_marks_workspace_id_user_id_view_pk" PRIMARY KEY("workspace_id","user_id","view"),
	CONSTRAINT "view_marks_view_check" CHECK ("view_marks"."view" IN ('home'))
);
--> statement-breakpoint
ALTER TABLE "view_marks" ADD CONSTRAINT "view_marks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_marks" ADD CONSTRAINT "view_marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;