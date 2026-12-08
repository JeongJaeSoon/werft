-- How long a session's model call waited for its answer's head, as the
-- egress proxy timed it. No row is rewritten: the column has no default, and
-- a proxy from before reports none, which reads null. Usage reports would
-- queue behind the statement while it waits on another session's lock, so
-- the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "provider_usage" ADD COLUMN IF NOT EXISTS "first_header_ms" integer;--> statement-breakpoint
RESET lock_timeout;
