-- migrate:no-transaction
-- What an agent's reads of other channels are kept by: each turn's reads, by
-- place, period and count and never a post; an agent's own switch for the
-- search; the permission Slack gives a mention to search with; how a
-- look-around run read each channel it watches; that no guest sees a session
-- told of channels other than its own; why a proposal for the home channel was
-- not posted; and an index to find an agent's post by where it is in Slack.
--
-- The columns are nullable or have a constant default, so no row is rewritten.
-- The two CHECKs only widen: each dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock. The outbox's index is built
-- concurrently. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_turn_channel_reads" (
	"turn_id" uuid NOT NULL,
	"team_id" text,
	"channel_id" text,
	"channel_name" text,
	"method" text NOT NULL,
	"since" timestamp with time zone,
	"until" timestamp with time zone,
	"posts" integer NOT NULL,
	"refused" text,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_turn_channel_reads_channel_key" UNIQUE NULLS NOT DISTINCT("turn_id","channel_id","method","refused"),
	CONSTRAINT "conversation_turn_channel_reads_method_check" CHECK ("conversation_turn_channel_reads"."method" IN ('history','search')),
	CONSTRAINT "conversation_turn_channel_reads_refused_check" CHECK ("conversation_turn_channel_reads"."refused" IN ('not_found','private_elsewhere','not_in_channel','outsiders_here','channel_off','external_shared','sharing_unconfirmed','unavailable','search_off','search_call_again','search_rate_limited','withheld')),
	CONSTRAINT "conversation_turn_channel_reads_channel_check" CHECK (("conversation_turn_channel_reads"."team_id" IS NULL) = ("conversation_turn_channel_reads"."channel_id" IS NULL)
        AND ("conversation_turn_channel_reads"."channel_id" IS NOT NULL OR ("conversation_turn_channel_reads"."refused" IS NOT NULL AND "conversation_turn_channel_reads"."channel_name" IS NULL))
        AND ("conversation_turn_channel_reads"."channel_id" IS NULL OR "conversation_turn_channel_reads"."refused" IS NULL OR "conversation_turn_channel_reads"."refused" NOT IN ('not_found', 'private_elsewhere'))
        AND ("conversation_turn_channel_reads"."channel_name" IS NULL OR char_length("conversation_turn_channel_reads"."channel_name") BETWEEN 1 AND 80)),
	CONSTRAINT "conversation_turn_channel_reads_period_check" CHECK (("conversation_turn_channel_reads"."since" IS NULL) = ("conversation_turn_channel_reads"."until" IS NULL) AND "conversation_turn_channel_reads"."posts" >= 0)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "look_around_channels" (
	"run_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"state" text DEFAULT 'queued' NOT NULL,
	"reason" text,
	"attempt" integer DEFAULT 0 NOT NULL,
	"turn_id" uuid,
	"posts" integer DEFAULT 0 NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "look_around_channels_pkey" PRIMARY KEY("run_id","source_id"),
	CONSTRAINT "look_around_channels_state_check" CHECK ("look_around_channels"."state" IN ('queued', 'turn_queued', 'read', 'skipped') AND ("look_around_channels"."state" = 'skipped') = ("look_around_channels"."reason" IS NOT NULL) AND ("look_around_channels"."reason" IS NULL OR "look_around_channels"."reason" IN ('private_channel', 'external_shared', 'sharing_unconfirmed', 'channel_off', 'not_in_channel', 'outsiders_here', 'unavailable')) AND ("look_around_channels"."turn_id" IS NOT NULL OR "look_around_channels"."state" NOT IN ('turn_queued', 'read')) AND ("look_around_channels"."state" <> 'skipped' OR "look_around_channels"."findings" = '[]'::jsonb)),
	CONSTRAINT "look_around_channels_value_check" CHECK ("look_around_channels"."channel_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND "look_around_channels"."posts" >= 0 AND "look_around_channels"."attempt" BETWEEN 0 AND 2)
);--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "channel_search_off" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "search_pass" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "closed_to_guests" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turn_channel_reads" DROP CONSTRAINT IF EXISTS "conversation_turn_channel_reads_turn_fk", ADD CONSTRAINT "conversation_turn_channel_reads_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."conversation_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "look_around_channels" DROP CONSTRAINT IF EXISTS "look_around_channels_run_fk", ADD CONSTRAINT "look_around_channels_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."routine_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "look_around_channels_turn_idx" ON "look_around_channels" USING btree ("turn_id") WHERE "look_around_channels"."turn_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_decision_check", ADD CONSTRAINT "conversation_turns_decision_check" CHECK ("conversation_turns"."decision" IN ('reply','route_to_task','spawn_task','no_reply','propose_task','propose_routine','introduce','report_channel')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_decision_check";--> statement-breakpoint
ALTER TABLE "task_proposals" DROP CONSTRAINT IF EXISTS "task_proposals_withdrawn_check", ADD CONSTRAINT "task_proposals_withdrawn_check" CHECK ("task_proposals"."withdrawn_reason" IS NULL OR ("task_proposals"."state" = 'withdrawn' AND "task_proposals"."withdrawn_reason" IN ('source_deleted','thread_work','target_gone','target_closed','unposted','no_home','home_off','home_outsiders','home_unconfirmed'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "task_proposals" VALIDATE CONSTRAINT "task_proposals_withdrawn_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "slack_outbox_post_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "slack_outbox_post_idx" ON "slack_outbox" USING btree ("channel_id","slack_ts") WHERE "slack_outbox"."slack_ts" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
