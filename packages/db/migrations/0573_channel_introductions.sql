-- A channel's one introduction after a person invited the agent's bot to it.
-- A new table. The foreign keys lock agents and Slack installs while added;
-- writes to those would queue behind a wait on another session's lock, so
-- the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "channel_introductions" (
	"installation_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"inviter_slack_user_id" text NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_introductions_pkey" PRIMARY KEY("installation_id","channel_id"),
	CONSTRAINT "channel_introductions_state_check" CHECK ("channel_introductions"."state" IN ('awaiting_approval', 'queued')),
	CONSTRAINT "channel_introductions_slack_check" CHECK ("channel_introductions"."channel_id" ~ '^[A-Za-z0-9]{1,64}$' AND "channel_introductions"."inviter_slack_user_id" ~ '^[A-Za-z0-9]{1,64}$')
);
--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD CONSTRAINT "channel_introductions_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_introductions" ADD CONSTRAINT "channel_introductions_installation_fk" FOREIGN KEY ("workspace_id","installation_id") REFERENCES "public"."slack_installations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;