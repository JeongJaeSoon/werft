-- migrate:no-transaction
-- An admin's emergency stop of the whole agent: who stopped it, when and
-- why, set together while the agent is `paused` and cleared when it is
-- turned on again. An agent deleted while stopped is `archived` and keeps
-- them, as the record of its stop. Nullable columns with no default, so no
-- row is rewritten; every row has them null, so the check holds as it is
-- added. The agents
-- table's writers would queue behind each ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "emergency_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "emergency_stopped_by" uuid;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "emergency_stop_reason" text;--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT IF EXISTS "agents_emergency_stopped_by_users_id_fk", ADD CONSTRAINT "agents_emergency_stopped_by_users_id_fk" FOREIGN KEY ("emergency_stopped_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT IF EXISTS "agents_emergency_stop_check", ADD CONSTRAINT "agents_emergency_stop_check" CHECK (("agents"."emergency_stopped_at" IS NULL) = ("agents"."emergency_stopped_by" IS NULL) AND ("agents"."emergency_stopped_at" IS NULL) = ("agents"."emergency_stop_reason" IS NULL) AND ("agents"."emergency_stopped_at" IS NULL OR "agents"."status" IN ('paused', 'archived')));--> statement-breakpoint
RESET lock_timeout;
