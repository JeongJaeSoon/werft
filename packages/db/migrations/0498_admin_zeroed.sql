-- Marks the calls charged nothing because the operator set their model to
-- cost nothing, apart from those of a model with no list price, so usage can
-- show their tokens. Rows from before stay false. The default is a constant,
-- so no row is rewritten; both tables are large and busy, so the wait for
-- their lock ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_calls" ADD COLUMN IF NOT EXISTS "admin_zeroed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_usage" ADD COLUMN IF NOT EXISTS "admin_zeroed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
