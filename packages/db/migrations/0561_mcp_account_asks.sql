-- migrate:no-transaction
-- A question to one turn's requester alone, in its Slack thread, about which
-- account to try an MCP server with again: a row per question, its buttons
-- carrying only the row's id. A new table nothing writes yet; an older image
-- neither reads nor writes it. Its foreign key to sessions takes a lock that
-- the sessions table's writers would queue behind while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_account_asks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_sequence" integer NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"requester_slack_user_id" text NOT NULL,
	"slack_team_id" text NOT NULL,
	"slack_channel_id" text NOT NULL,
	"slack_thread_ts" text NOT NULL,
	"offered" text[] NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"chosen" text,
	"remember" boolean,
	"chosen_at" timestamp with time zone,
	CONSTRAINT "mcp_account_asks_offered_check" CHECK (cardinality("mcp_account_asks"."offered") BETWEEN 1 AND 5 AND "mcp_account_asks"."offered" <@ ARRAY['agent', 'personal', 'allow', 'review', 'decline']::text[]),
	CONSTRAINT "mcp_account_asks_state_check" CHECK ("mcp_account_asks"."state" IN ('open', 'chosen') AND ("mcp_account_asks"."state" = 'chosen') = ("mcp_account_asks"."chosen" IS NOT NULL) AND ("mcp_account_asks"."chosen" IS NULL) = ("mcp_account_asks"."remember" IS NULL) AND ("mcp_account_asks"."chosen" IS NULL) = ("mcp_account_asks"."chosen_at" IS NULL) AND ("mcp_account_asks"."chosen" IS NULL OR "mcp_account_asks"."chosen" = ANY("mcp_account_asks"."offered"))),
	CONSTRAINT "mcp_account_asks_slack_check" CHECK ("mcp_account_asks"."requester_slack_user_id" ~ '^[A-Za-z0-9]{1,64}$' AND "mcp_account_asks"."slack_team_id" ~ '^[A-Za-z0-9]{1,64}$' AND "mcp_account_asks"."slack_channel_id" ~ '^[A-Za-z0-9]{1,64}$' AND "mcp_account_asks"."slack_thread_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'),
	CONSTRAINT "mcp_account_asks_expiry_check" CHECK ("mcp_account_asks"."expires_at" > "mcp_account_asks"."opened_at")
);
--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_server_id_workspace_mcp_servers_id_fk", ADD CONSTRAINT "mcp_account_asks_server_id_workspace_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."workspace_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_agent_fk", ADD CONSTRAINT "mcp_account_asks_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_account_asks" DROP CONSTRAINT IF EXISTS "mcp_account_asks_session_id_sessions_id_fk", ADD CONSTRAINT "mcp_account_asks_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_account_asks_session_idx" ON "mcp_account_asks" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_account_asks_server_idx" ON "mcp_account_asks" USING btree ("server_id");--> statement-breakpoint
RESET lock_timeout;
