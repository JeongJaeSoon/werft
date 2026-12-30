-- The ALTERs and the foreign key would queue writers behind them while they
-- wait on another session's lock, so that wait ends and the migration is run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "agent_routine_digests" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"starts_at" text NOT NULL,
	"ends_at" text NOT NULL,
	"time_zone" text NOT NULL,
	"handled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_routine_digests_value_check" CHECK ("agent_routine_digests"."starts_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "agent_routine_digests"."ends_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "agent_routine_digests"."starts_at" <> "agent_routine_digests"."ends_at" AND "agent_routine_digests"."time_zone" <> '')
);
--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "continued_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "continued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_routine_digests" ADD CONSTRAINT "agent_routine_digests_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;