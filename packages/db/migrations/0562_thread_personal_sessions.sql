-- Personal sessions attached to the Slack thread they were asked from, one
-- per thread and requester. A new table nothing writes yet. The foreign keys
-- lock sessions, agents and Slack installs while added; writes to those would
-- queue behind a wait on another session's lock, so the wait ends, and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "thread_personal_sessions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"thread_ts" text NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"post_mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_personal_sessions_post_mode_check" CHECK ("thread_personal_sessions"."post_mode" IN ('allow', 'review')),
	CONSTRAINT "thread_personal_sessions_slack_check" CHECK ("thread_personal_sessions"."channel_id" ~ '^[A-Za-z0-9]{1,64}$' AND "thread_personal_sessions"."thread_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$')
);
--> statement-breakpoint
ALTER TABLE "thread_personal_sessions" ADD CONSTRAINT "thread_personal_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_personal_sessions" ADD CONSTRAINT "thread_personal_sessions_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_personal_sessions" ADD CONSTRAINT "thread_personal_sessions_installation_fk" FOREIGN KEY ("workspace_id","installation_id") REFERENCES "public"."slack_installations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "thread_personal_sessions_thread_requester_uniq" ON "thread_personal_sessions" USING btree ("installation_id","channel_id","thread_ts","requester_user_id");--> statement-breakpoint
RESET lock_timeout;