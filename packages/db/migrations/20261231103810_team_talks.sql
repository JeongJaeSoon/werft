-- migrate:no-transaction
-- A conversation that is a team's talk with its agent, and which ended session
-- a session goes on from. The two CHECKs of `conversations` allow more than
-- before, so rows there pass and an older image's writes do too: each is added
-- NOT VALID, dropped first in the same statement so no write lands between,
-- then validated in a statement of its own. The index is built concurrently: a
-- failed build leaves an invalid one, so it is dropped first. An ALTER would
-- queue writers behind it while it waits on another session's lock, so that
-- wait ends. Every statement may run again after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_continuations" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"from_session_id" uuid NOT NULL,
	"not_carried" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_continuations_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "session_continuations_from_session_id_sessions_id_fk" FOREIGN KEY ("from_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "session_continuations_not_carried_check" CHECK ("session_continuations"."not_carried" IS NULL OR "session_continuations"."not_carried" IN ('audience','nothing_said'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_continuations_from_idx" ON "session_continuations" USING btree ("from_session_id","created_at");--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "managing_team_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" DROP CONSTRAINT IF EXISTS "conversations_managing_team_id_member_teams_id_fk", ADD CONSTRAINT "conversations_managing_team_id_member_teams_id_fk" FOREIGN KEY ("managing_team_id") REFERENCES "public"."member_teams"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "conversations" VALIDATE CONSTRAINT "conversations_managing_team_id_member_teams_id_fk";--> statement-breakpoint
ALTER TABLE "conversations" DROP CONSTRAINT IF EXISTS "conversations_kind_check", ADD CONSTRAINT "conversations_kind_check" CHECK ("conversations"."kind" IN ('channel','dm','team')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversations" VALIDATE CONSTRAINT "conversations_kind_check";--> statement-breakpoint
ALTER TABLE "conversations" DROP CONSTRAINT IF EXISTS "conversations_place_check", ADD CONSTRAINT "conversations_place_check" CHECK (("conversations"."kind" = 'channel' AND "conversations"."team_id" IS NOT NULL AND "conversations"."channel_id" IS NOT NULL AND "conversations"."person_user_id" IS NULL AND "conversations"."managing_team_id" IS NULL) OR ("conversations"."kind" = 'dm' AND "conversations"."person_user_id" IS NOT NULL AND "conversations"."team_id" IS NULL AND "conversations"."channel_id" IS NULL AND "conversations"."managing_team_id" IS NULL) OR ("conversations"."kind" = 'team' AND "conversations"."managing_team_id" IS NOT NULL AND "conversations"."person_user_id" IS NULL AND "conversations"."team_id" IS NULL AND "conversations"."channel_id" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversations" VALIDATE CONSTRAINT "conversations_place_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversations_team_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "conversations_team_uniq" ON "conversations" USING btree ("agent_id","managing_team_id") WHERE "conversations"."managing_team_id" IS NOT NULL;--> statement-breakpoint
RESET lock_timeout;
