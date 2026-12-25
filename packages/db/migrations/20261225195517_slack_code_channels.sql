-- Work a person asked to move to a Slack code channel, and where a search found
-- the posts a routine, its proposal and a conversation turn were written from.
-- An image before this one neither writes nor reads them.
--
-- The new columns are nullable, so no row is rewritten and none is backfilled.
-- The ALTERs would queue writers behind them while they wait on another
-- session's lock, so that wait ends. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "code_channels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"origin_link_id" uuid NOT NULL,
	"origin_channel_id" text NOT NULL,
	"origin_thread_ts" text NOT NULL,
	"origin_private" boolean NOT NULL,
	"requested_by" uuid,
	"requested_slack_user_id" text NOT NULL,
	"locale" text NOT NULL,
	"state" text DEFAULT 'asked' NOT NULL,
	"refusal" text,
	"channel_id" text,
	"conversation_id" uuid,
	"link_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"pull_request_shown" text,
	CONSTRAINT "code_channels_state_check" CHECK ("code_channels"."state" IN ('asked','open','refused','ended','archived','returned')),
	CONSTRAINT "code_channels_refusal_check" CHECK (("code_channels"."state" = 'refused') = ("code_channels"."refusal" IS NOT NULL)
        AND ("code_channels"."refusal" IS NULL OR "code_channels"."refusal" IN ('not_approved','disabled','shared','direct','private_session','restricted','user_not_enabled','kind_unknown','no_thread','ended','not_permitted','open_failed'))),
	CONSTRAINT "code_channels_open_check" CHECK ("code_channels"."state" IN ('asked', 'refused')
        OR ("code_channels"."channel_id" IS NOT NULL AND "code_channels"."conversation_id" IS NOT NULL
          AND "code_channels"."link_id" IS NOT NULL AND "code_channels"."opened_at" IS NOT NULL)),
	CONSTRAINT "code_channels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "code_channels_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "code_channels_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "code_channels_installation_id_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."slack_installations"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "code_channels_active_session_uniq" ON "code_channels" USING btree ("session_id") WHERE "code_channels"."state" IN ('asked', 'open');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "code_channels_channel_uniq" ON "code_channels" USING btree ("installation_id","channel_id") WHERE "code_channels"."channel_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "code_channels_origin_idx" ON "code_channels" USING btree ("origin_link_id") WHERE "code_channels"."state" = 'open';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "code_channels_session_idx" ON "code_channels" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "code_channels_link_idx" ON "code_channels" USING btree ("link_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "code_channels_due_idx" ON "code_channels" USING btree ("next_attempt_at") WHERE "code_channels"."state" IN ('asked', 'ended') OR ("code_channels"."told_at" IS NULL AND "code_channels"."state" <> 'archived');--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "found_by_search" jsonb;--> statement-breakpoint
ALTER TABLE "routine_proposals" ADD COLUMN IF NOT EXISTS "found_by_search" jsonb;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "found_by_search" jsonb;--> statement-breakpoint
RESET lock_timeout;
