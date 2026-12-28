-- The time zone of the browser a message was sent from, so that "today" is the
-- writer's. Nullable with no default, so no row is rewritten; a message from
-- before, or from an older image, has none and is read as it was. The ALTERs
-- would queue writers behind them while they wait on another session's lock,
-- so that wait ends.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_inputs" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "time_zone" text;--> statement-breakpoint
RESET lock_timeout;
