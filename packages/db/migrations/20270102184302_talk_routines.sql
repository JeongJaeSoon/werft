ALTER TABLE "routine_cards" ALTER COLUMN "channel_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "installation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "channel_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_cards" ADD COLUMN "talk_team_id" uuid;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "talk_team_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "talk_team_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "talk_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "talk_next_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_talk_team_id_member_teams_id_fk" FOREIGN KEY ("talk_team_id") REFERENCES "public"."member_teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routines_talk_due_idx" ON "routines" USING btree ("talk_next_run_at") WHERE "routines"."state" = 'on' AND "routines"."talk_next_run_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_place_check" CHECK (CASE WHEN "routines"."talk_team_id" IS NULL THEN "routines"."installation_id" IS NOT NULL AND "routines"."channel_id" IS NOT NULL AND "routines"."talk_by_user_id" IS NULL AND "routines"."talk_next_run_at" IS NULL ELSE "routines"."installation_id" IS NULL AND "routines"."channel_id" IS NULL AND "routines"."thread_ts" IS NULL AND "routines"."next_run_at" IS NULL AND "routines"."talk_by_user_id" IS NOT NULL AND "routines"."kind" = 'task' END);