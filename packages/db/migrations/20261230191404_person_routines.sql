-- Before the foreign key that references it.
ALTER TABLE "agents" ADD CONSTRAINT "agents_workspace_id_kind_key" UNIQUE("workspace_id","id","kind");--> statement-breakpoint
CREATE TABLE "person_routine_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"routine_id" uuid NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"missed_count" integer DEFAULT 0 NOT NULL,
	"session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "person_routine_runs_scheduled_uniq" UNIQUE("routine_id","scheduled_at"),
	CONSTRAINT "person_routine_runs_state_check" CHECK ("person_routine_runs"."state" IN ('open','ended','skipped','failed') AND ("person_routine_runs"."state" = 'open') = ("person_routine_runs"."ended_at" IS NULL)),
	CONSTRAINT "person_routine_runs_reason_check" CHECK (("person_routine_runs"."state" IN ('skipped', 'failed')) = ("person_routine_runs"."reason" IS NOT NULL) AND ("person_routine_runs"."reason" IS NULL OR "person_routine_runs"."reason" IN ('previous_run_open','server_down','failed','agent_stopped','budget_refused','budget_zero','provider_refused')) AND ("person_routine_runs"."reason" IS NOT DISTINCT FROM 'server_down') = ("person_routine_runs"."missed_count" >= 1))
);
--> statement-breakpoint
CREATE TABLE "person_routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_kind" text DEFAULT 'assistant' NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"instructions" text NOT NULL,
	"asked_on" jsonb,
	"replaces_id" uuid,
	"came_of" text[],
	"revision" integer DEFAULT 0 NOT NULL,
	"schedule" jsonb NOT NULL,
	"time_zone" text NOT NULL,
	"state" text NOT NULL,
	"paused_reason" text,
	"next_run_at" timestamp with time zone,
	"consecutive_misses" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "person_routines_value_check" CHECK ("person_routines"."agent_kind" = 'assistant' AND ("person_routines"."state" = 'deleted') = ("person_routines"."name" = '') AND ("person_routines"."state" = 'deleted') = ("person_routines"."instructions" = '') AND "person_routines"."time_zone" <> '' AND "person_routines"."consecutive_misses" >= 0),
	CONSTRAINT "person_routines_state_check" CHECK ("person_routines"."state" IN ('draft','on','paused','ended','deleted') AND ("person_routines"."state" = 'paused') = ("person_routines"."paused_reason" IS NOT NULL) AND ("person_routines"."paused_reason" IS NULL OR "person_routines"."paused_reason" IN ('person','misses','unable')) AND ("person_routines"."state" = 'deleted') = ("person_routines"."deleted_at" IS NOT NULL) AND ("person_routines"."state" IN ('draft', 'deleted') OR "person_routines"."asked_on" IS NOT NULL) AND ("person_routines"."state" <> 'draft' OR ("person_routines"."asked_on" IS NULL AND "person_routines"."next_run_at" IS NULL)))
);
--> statement-breakpoint
ALTER TABLE "person_routine_runs" ADD CONSTRAINT "person_routine_runs_routine_id_person_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."person_routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_routine_runs" ADD CONSTRAINT "person_routine_runs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_routines" ADD CONSTRAINT "person_routines_replaces_id_person_routines_id_fk" FOREIGN KEY ("replaces_id") REFERENCES "public"."person_routines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_routines" ADD CONSTRAINT "person_routines_assistant_fk" FOREIGN KEY ("workspace_id","agent_id","agent_kind") REFERENCES "public"."agents"("workspace_id","id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "person_routine_runs_open_uniq" ON "person_routine_runs" USING btree ("routine_id") WHERE "person_routine_runs"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "person_routine_runs_session_uniq" ON "person_routine_runs" USING btree ("session_id") WHERE "person_routine_runs"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "person_routines_person_idx" ON "person_routines" USING btree ("agent_id","user_id");--> statement-breakpoint
CREATE INDEX "person_routines_draft_came_of_idx" ON "person_routines" USING gin ("came_of") WHERE "person_routines"."state" = 'draft';--> statement-breakpoint
CREATE INDEX "person_routines_due_idx" ON "person_routines" USING btree ("next_run_at") WHERE "person_routines"."state" = 'on' AND "person_routines"."next_run_at" IS NOT NULL;