-- A judgment's call the egress proxy opens before calling upstream, settled
-- by its usage report or, once its lease runs out unreported, at an estimate;
-- estimated_calls counts the latter among a judgment's calls. The column's
-- default is a constant, so no row is rewritten. Usage reports would queue
-- behind the statement while it waits on a judgment's lock, so the wait ends,
-- and the migration is run again.
CREATE TABLE IF NOT EXISTS "achievement_judgment_exchanges" (
	"exchange_id" text PRIMARY KEY NOT NULL,
	"judgment_id" uuid NOT NULL,
	"reserve" jsonb NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "achievement_judgment_exchanges_lease_idx" ON "achievement_judgment_exchanges" USING btree ("lease_expires_at");--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "achievement_judgments" ADD COLUMN IF NOT EXISTS "estimated_calls" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
RESET lock_timeout;
