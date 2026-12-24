-- An answered request keeps what its answerer was. Null on an answer there
-- already and on one an image before this one writes. Adding the column waits
-- for a lock on pending_requests; past 30 s the wait ends and the migration is
-- run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "pending_requests" ADD COLUMN IF NOT EXISTS "answered_by_kind" text;--> statement-breakpoint
RESET lock_timeout;
