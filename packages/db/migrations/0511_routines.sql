-- Routines and their runs. One row per scheduled time of a routine, and one
-- open run per routine; several runs may name one session, since a thread
-- routine's runs share its thread's session. Deleting a routine keeps the
-- row. The foreign keys lock workspaces, agents, Slack installs and sessions
-- while added; writes to those would queue behind a wait on another
-- session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "routine_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"routine_id" uuid NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"missed_count" integer DEFAULT 0 NOT NULL,
	"notice_ts" text,
	"session_id" uuid,
	"turn_sequence" integer,
	"session_tokens_at_start" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "routine_runs_scheduled_uniq" UNIQUE("routine_id","scheduled_at"),
	CONSTRAINT "routine_runs_state_check" CHECK ("routine_runs"."state" IN ('open','ended','skipped','failed') AND ("routine_runs"."state" = 'open') = ("routine_runs"."ended_at" IS NULL)),
	CONSTRAINT "routine_runs_reason_check" CHECK (("routine_runs"."state" = 'skipped') = ("routine_runs"."reason" IS NOT NULL) AND ("routine_runs"."reason" IS NULL OR "routine_runs"."reason" IN ('previous_run_open','server_down','failed'))),
	CONSTRAINT "routine_runs_missed_check" CHECK ("routine_runs"."missed_count" >= 0 AND ("routine_runs"."reason" IS NOT DISTINCT FROM 'server_down') = ("routine_runs"."missed_count" >= 1)),
	CONSTRAINT "routine_runs_value_check" CHECK (("routine_runs"."notice_ts" IS NULL OR "routine_runs"."notice_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$') AND ("routine_runs"."turn_sequence" IS NULL OR "routine_runs"."turn_sequence" >= 1) AND ("routine_runs"."session_tokens_at_start" IS NULL OR "routine_runs"."session_tokens_at_start" >= 0))
);
--> statement-breakpoint
CREATE TABLE "routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"name" text NOT NULL,
	"instructions" text NOT NULL,
	"schedule" jsonb NOT NULL,
	"time_zone" text NOT NULL,
	"installation_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"thread_ts" text,
	"run_token_max" bigint,
	"state" text NOT NULL,
	"paused_reason" text,
	"next_run_at" timestamp with time zone,
	"consecutive_misses" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "routines_value_check" CHECK ("routines"."name" <> '' AND "routines"."instructions" <> '' AND "routines"."time_zone" <> '' AND "routines"."schedule"->>'kind' IN ('once','daily','weekdays','weekly','monthly','every_hours') AND "routines"."channel_id" ~ '^[A-Za-z0-9_-]{1,64}$' AND ("routines"."thread_ts" IS NULL OR "routines"."thread_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$') AND "routines"."consecutive_misses" >= 0),
	CONSTRAINT "routines_run_token_max_check" CHECK ("routines"."run_token_max" IS NULL OR "routines"."run_token_max" > 0),
	CONSTRAINT "routines_state_check" CHECK ("routines"."state" IN ('on','paused','deleted') AND ("routines"."state" = 'paused') = ("routines"."paused_reason" IS NOT NULL) AND ("routines"."paused_reason" IS NULL OR "routines"."paused_reason" IN ('person','misses')) AND ("routines"."state" = 'deleted') = ("routines"."deleted_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_installation_fk" FOREIGN KEY ("workspace_id","installation_id") REFERENCES "public"."slack_installations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_runs_open_uniq" ON "routine_runs" USING btree ("routine_id") WHERE "routine_runs"."state" = 'open';--> statement-breakpoint
CREATE INDEX "routine_runs_session_idx" ON "routine_runs" USING btree ("session_id") WHERE "routine_runs"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "routines_agent_idx" ON "routines" USING btree ("workspace_id","agent_id");--> statement-breakpoint
CREATE INDEX "routines_due_idx" ON "routines" USING btree ("next_run_at") WHERE "routines"."state" = 'on' AND "routines"."next_run_at" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;