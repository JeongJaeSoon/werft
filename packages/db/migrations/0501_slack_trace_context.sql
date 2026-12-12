-- migrate:no-transaction
-- The traceparent of the request that delivered a Slack event, kept on its
-- inbox row (`slack_inbound_events.trace_context`) and on a mention's
-- conversation turn (`conversation_turns.trace_context`), so the session turn
-- the event becomes links back to that request's trace, as a turn the API
-- queues does through `turns.trace_context`. Both columns are nullable with
-- no default, so no row is rewritten; a row an older image writes, or one
-- written before this, leaves it null and its turn runs with no link. The
-- tables' writers would queue behind each ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN IF NOT EXISTS "trace_context" text;--> statement-breakpoint
ALTER TABLE "slack_inbound_events" ADD COLUMN IF NOT EXISTS "trace_context" text;--> statement-breakpoint
RESET lock_timeout;
