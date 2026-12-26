CREATE TABLE "slack_app_questions" (
	"slack_app_id" uuid PRIMARY KEY NOT NULL,
	"tried_of" text NOT NULL,
	"tried_at" timestamp with time zone NOT NULL,
	"made_of" text,
	"questions" jsonb,
	"sent" text
);
--> statement-breakpoint
ALTER TABLE "slack_app_questions" ADD CONSTRAINT "slack_app_questions_slack_app_id_slack_apps_id_fk" FOREIGN KEY ("slack_app_id") REFERENCES "public"."slack_apps"("id") ON DELETE cascade ON UPDATE no action;