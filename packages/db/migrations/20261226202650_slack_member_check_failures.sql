CREATE TABLE "slack_member_check_failures" (
	"installation_id" uuid PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"cause" text NOT NULL,
	"check_again_at" timestamp with time zone NOT NULL,
	CONSTRAINT "slack_member_check_failures_cause_check" CHECK ("slack_member_check_failures"."cause" IN ('unreachable','timeout','rate_limited','disconnected','credentials','missing_scope','unreadable','unknown'))
);
--> statement-breakpoint
ALTER TABLE "slack_member_check_failures" ADD CONSTRAINT "slack_member_check_failures_installation_id_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE cascade ON UPDATE no action;