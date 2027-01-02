-- migrate:no-transaction
-- A question about a person's own account may come up in a session read on the
-- web, with no Slack thread; the work it allows, and what was posted of it.
-- Every statement may run again.
ALTER TABLE "mcp_account_asks" ALTER COLUMN "requester_slack_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" ALTER COLUMN "slack_team_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" ALTER COLUMN "slack_channel_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" ALTER COLUMN "slack_thread_ts" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_slack_check";--> statement-breakpoint
ALTER TABLE "mcp_account_asks" ADD CONSTRAINT "mcp_account_asks_slack_check" CHECK (num_nonnulls("mcp_account_asks"."requester_slack_user_id", "mcp_account_asks"."slack_team_id", "mcp_account_asks"."slack_channel_id", "mcp_account_asks"."slack_thread_ts") IN (0, 4) AND "mcp_account_asks"."requester_slack_user_id" ~ '^[A-Za-z0-9]{1,64}$' AND "mcp_account_asks"."slack_team_id" ~ '^[A-Za-z0-9]{1,64}$' AND "mcp_account_asks"."slack_channel_id" ~ '^[A-Za-z0-9]{1,64}$' AND "mcp_account_asks"."slack_thread_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$') NOT VALID;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" VALIDATE CONSTRAINT "mcp_account_asks_slack_check";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_own_work" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"of_session_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_own_work_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "session_own_work_of_session_id_sessions_id_fk" FOREIGN KEY ("of_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "session_own_work_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"ask_id" uuid NOT NULL,
	"turn_sequence" integer NOT NULL,
	"from_session_id" uuid NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"text_hash" text NOT NULL,
	"servers" text[] NOT NULL,
	"awaits_slack_post" uuid,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_posts_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_own_work_of_requester_uniq" ON "session_own_work" USING btree ("of_session_id","requester_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_posts_from_text_uniq" ON "session_posts" USING btree ("from_session_id","text_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_posts_session_idx" ON "session_posts" USING btree ("session_id","posted_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_posts_awaiting_idx" ON "session_posts" USING btree ("awaits_slack_post") WHERE "session_posts"."awaits_slack_post" IS NOT NULL;
