-- What an operator set a connection's models' charge to, beside the
-- definition as `models` is, and on each open session call the word its
-- model was under when it opened, which its report settles by. Both are
-- added with a constant default or none, so no row is rewritten; an older
-- image reads neither, and a call it opened keeps null, for which the
-- session's `unmetered` stands in. provider_exchanges is busy, so the wait
-- for its lock ends, and the migration is run again: every statement may
-- run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "provider_exchanges" ADD COLUMN IF NOT EXISTS "unmetered" boolean;--> statement-breakpoint
ALTER TABLE "provider_connections" ADD COLUMN IF NOT EXISTS "billing_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
RESET lock_timeout;
