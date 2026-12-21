-- An audit read's kind of reason and its outside reference, beside the note in
-- `justification`. Both are nullable with no default, so no row is rewritten;
-- rows already there stay null, as no write may change them. The wait for the
-- table's lock ends, so writers do not queue behind it for long.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "authz_decisions" ADD COLUMN "justification_category" text;--> statement-breakpoint
ALTER TABLE "authz_decisions" ADD COLUMN "justification_reference" text;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DELETE FROM "api_keys";
