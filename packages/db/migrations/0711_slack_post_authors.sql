-- migrate:no-transaction
-- Who wrote each Slack post Werft read, by id and never by name or text, and
-- on a turn who wrote what it was given beside its requester's own input. A
-- post with no row, and a turn with null, are from an image before this one,
-- which writes neither. Adding the column waits for a lock on turns; past
-- 30 s the wait ends and the migration is run again. Every statement may run
-- again.
CREATE TABLE IF NOT EXISTS "slack_post_authors" (
	"workspace_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"author_kind" text NOT NULL,
	"author_id" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_post_authors_pk" PRIMARY KEY("workspace_id","team_id","channel_id","ts"),
	CONSTRAINT "slack_post_authors_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "slack_post_authors_author_check" CHECK (CASE "slack_post_authors"."author_kind" WHEN 'slack_user' THEN "slack_post_authors"."author_id" IS NOT NULL WHEN 'agent' THEN "slack_post_authors"."author_id" IS NOT NULL WHEN 'bot' THEN true WHEN 'unknown' THEN "slack_post_authors"."author_id" IS NULL ELSE false END)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_post_authors_checked_idx" ON "slack_post_authors" USING btree ("checked_at");--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "text_authors" jsonb;--> statement-breakpoint
RESET lock_timeout;
