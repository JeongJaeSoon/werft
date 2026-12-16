-- migrate:no-transaction
-- Whose turn each row of a provider's line stands for, as the execution
-- slots key it, and a row each time a standing line lets a second-grade call
-- out, kept for a minute. A nullable column with no default, so no row is
-- rewritten, and every row from before, as every row an older image writes,
-- reads null. Every ask of a standing line writes provider_call_line, and
-- those writers would wait behind the ALTER while it waits on another
-- session's lock, so the wait ends, and the migration is run again: every
-- statement may run again. An older image neither reads nor writes either.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "provider_line_outs" (
	"connection_id" text NOT NULL,
	"model" text NOT NULL,
	"owner_key" text,
	"out_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
ALTER TABLE "provider_call_line" ADD COLUMN IF NOT EXISTS "owner_key" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "provider_line_outs_line_idx" ON "provider_line_outs" USING btree ("connection_id","model","owner_key","out_at");--> statement-breakpoint
RESET lock_timeout;
