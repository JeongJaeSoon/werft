-- migrate:no-transaction
-- What was decided for a session waiting for a worker: launch it in a runtime,
-- or hold it. A plan is never deleted (the apps' role holds no DELETE on it),
-- and a trigger lets only two columns change, each once: the launch the plan
-- was used for, and the time a newer plan took its place. A new table and a
-- nullable column with no default rewrite no row. The constraint on
-- worker_launches is added NOT VALID in one statement with the drop of any
-- earlier one, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock; every row reads null, so it is short. The
-- writers of worker_launches would queue behind each ALTER while it waits on
-- another session's lock, so the wait ends, and the migration is run again:
-- every statement may run again. An image before this one never reads a plan.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "launch_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"workspace_id" uuid,
	"agent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"level" text NOT NULL,
	"runtime" text,
	"deviation" text,
	"decided_by" text NOT NULL,
	"agent_level" text,
	"installed_standard" boolean NOT NULL,
	"installed_highest" boolean NOT NULL,
	"worker_launch_id" text,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "launch_plans_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "launch_plans_outcome_check" CHECK ("launch_plans"."outcome" IN ('launch', 'hold')),
	CONSTRAINT "launch_plans_level_check" CHECK ("launch_plans"."level" IN ('reduced', 'standard', 'highest')),
	CONSTRAINT "launch_plans_runtime_check" CHECK ("launch_plans"."runtime" IS NULL OR "launch_plans"."runtime" IN ('default', 'standard', 'highest')),
	CONSTRAINT "launch_plans_deviation_check" CHECK ("launch_plans"."deviation" IS NULL OR "launch_plans"."deviation" IN ('standard_unavailable', 'highest_unavailable')),
	CONSTRAINT "launch_plans_decided_by_check" CHECK ("launch_plans"."decided_by" IN ('agent_setting', 'installation')),
	CONSTRAINT "launch_plans_agent_level_check" CHECK ("launch_plans"."agent_level" IS NULL OR "launch_plans"."agent_level" IN ('reduced', 'standard', 'highest')),
	CONSTRAINT "launch_plans_runtime_outcome_check" CHECK (("launch_plans"."outcome" = 'launch') = ("launch_plans"."runtime" IS NOT NULL)),
	CONSTRAINT "launch_plans_hold_unused_check" CHECK ("launch_plans"."outcome" = 'launch' OR "launch_plans"."worker_launch_id" IS NULL),
	CONSTRAINT "launch_plans_used_or_superseded_check" CHECK ("launch_plans"."worker_launch_id" IS NULL OR "launch_plans"."superseded_at" IS NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "launch_plans_open_session_idx" ON "launch_plans" USING btree ("session_id") WHERE "launch_plans"."worker_launch_id" IS NULL AND "launch_plans"."superseded_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "launch_plans_worker_launch_idx" ON "launch_plans" USING btree ("worker_launch_id") WHERE "launch_plans"."worker_launch_id" IS NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "launch_plans_fill_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'worker_launch_id' - 'superseded_at')
    IS DISTINCT FROM (to_jsonb(OLD) - 'worker_launch_id' - 'superseded_at') THEN
    RAISE EXCEPTION 'launch_plans changes only worker_launch_id and superseded_at';
  END IF;
  IF OLD.worker_launch_id IS NOT NULL
    AND NEW.worker_launch_id IS DISTINCT FROM OLD.worker_launch_id THEN
    RAISE EXCEPTION 'launch_plans.worker_launch_id is set once';
  END IF;
  IF OLD.superseded_at IS NOT NULL
    AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at THEN
    RAISE EXCEPTION 'launch_plans.superseded_at is set once';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "launch_plans_fill_once" ON "launch_plans";--> statement-breakpoint
CREATE TRIGGER "launch_plans_fill_once" BEFORE UPDATE ON "launch_plans"
  FOR EACH ROW EXECUTE FUNCTION "launch_plans_fill_once"();--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN IF NOT EXISTS "plan_id" uuid;--> statement-breakpoint
ALTER TABLE "worker_launches" DROP CONSTRAINT IF EXISTS "worker_launches_plan_id_launch_plans_id_fk", ADD CONSTRAINT "worker_launches_plan_id_launch_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."launch_plans"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "worker_launches" VALIDATE CONSTRAINT "worker_launches_plan_id_launch_plans_id_fk";--> statement-breakpoint
RESET lock_timeout;
