-- migrate:no-transaction
-- Who each person of an install's Slack team is to it (member, guest or of
-- another organization), ids and kinds only, and when the install's latest
-- whole read of its people began. New tables: an older image neither reads
-- nor writes them. Adding each foreign key takes a lock on
-- slack_installations, whose writers (a verify, a revoke) would queue behind
-- it while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_people_kinds" (
	"installation_id" uuid NOT NULL,
	"slack_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "slack_people_kinds_pk" PRIMARY KEY("installation_id","slack_user_id"),
	CONSTRAINT "slack_people_kinds_kind_check" CHECK ("slack_people_kinds"."kind" IN ('member','guest','external'))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_people_reads" (
	"installation_id" uuid PRIMARY KEY NOT NULL,
	"read_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
ALTER TABLE "slack_people_kinds" DROP CONSTRAINT IF EXISTS "slack_people_kinds_installation_fk", ADD CONSTRAINT "slack_people_kinds_installation_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_people_reads" DROP CONSTRAINT IF EXISTS "slack_people_reads_installation_fk", ADD CONSTRAINT "slack_people_reads_installation_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;
