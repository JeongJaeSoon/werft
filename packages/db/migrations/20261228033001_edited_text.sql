-- migrate:no-transaction
-- What an edited Slack message says now, kept sealed until its turn takes it.
-- Every statement may run again.
ALTER TABLE "edited_sources" ADD COLUMN IF NOT EXISTS "edited_nonce" "bytea";--> statement-breakpoint
ALTER TABLE "edited_sources" ADD COLUMN IF NOT EXISTS "edited_ciphertext" "bytea";--> statement-breakpoint
ALTER TABLE "edited_sources" DROP CONSTRAINT IF EXISTS "edited_sources_text_check";--> statement-breakpoint
ALTER TABLE "edited_sources" ADD CONSTRAINT "edited_sources_text_check" CHECK (("edited_sources"."edited_nonce" IS NULL) = ("edited_sources"."edited_ciphertext" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "edited_sources" VALIDATE CONSTRAINT "edited_sources_text_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "edited_sources_text_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "edited_sources_text_idx" ON "edited_sources" USING btree ("marked_at") WHERE "edited_sources"."edited_ciphertext" IS NOT NULL;
