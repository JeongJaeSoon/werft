-- migrate:no-transaction
-- A channel chosen in the console is written as an introduction that awaits
-- its join (`awaiting_join`), with no inviter and no queue time until a person
-- invites the bot or the app joins a published agent's channel. The state
-- list and the queue-time rule only widen, and a row a release wrote has an
-- inviter, so none fails them; each CHECK is dropped and added again in one
-- statement, so no write lands between. channel_introductions is small, and
-- no row is backfilled: a channel that was already there is not written.
-- The ALTERs would queue the table's writers behind them while they wait on
-- another session's lock, so the wait ends, and the migration is run again:
-- every statement may run again. An image before this one never writes the
-- state, and its pass moves only the states it knows, so a row awaiting its
-- join waits for the new image.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "channel_introductions" ALTER COLUMN "inviter_slack_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_state_check", ADD CONSTRAINT "channel_introductions_state_check" CHECK ("channel_introductions"."state" IN ('awaiting_join', 'awaiting_approval', 'queued', 'turn_queued', 'recorded', 'posting', 'posted', 'silent', 'greeted', 'guests_present', 'withdrawn', 'expired'));--> statement-breakpoint
ALTER TABLE "channel_introductions" DROP CONSTRAINT IF EXISTS "channel_introductions_turn_check", ADD CONSTRAINT "channel_introductions_turn_check" CHECK (("channel_introductions"."queued_at" IS NULL) = ("channel_introductions"."state" IN ('awaiting_join', 'awaiting_approval')) AND ("channel_introductions"."turn_id" IS NOT NULL OR "channel_introductions"."state" NOT IN ('turn_queued', 'recorded', 'posting', 'posted', 'silent')) AND "channel_introductions"."attempt" BETWEEN 0 AND 3 AND ("channel_introductions"."posted_ts" IS NULL OR "channel_introductions"."posted_ts" ~ '^[0-9]{1,20}\.[0-9]{1,20}$'));--> statement-breakpoint
RESET lock_timeout;
