-- migrate:no-transaction
-- Where the platform asks a running turn to stop before its next tool, why,
-- and when its worker said it will not. Three nullable columns with no
-- default, so no row is rewritten; an older image neither reads nor writes
-- them. turns grows with use, so the constraint is added NOT VALID and
-- validated in a statement of its own, which holds no write lock. Every
-- statement may run again.
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "boundary_stop_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "boundary_stop_reason" text;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "boundary_stop_declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "turns" DROP CONSTRAINT IF EXISTS "turns_boundary_stop_check", ADD CONSTRAINT "turns_boundary_stop_check" CHECK (("turns"."boundary_stop_requested_at" IS NULL) = ("turns"."boundary_stop_reason" IS NULL) AND ("turns"."boundary_stop_reason" IS NULL OR "turns"."boundary_stop_reason" IN ('yield')) AND ("turns"."boundary_stop_declined_at" IS NULL OR "turns"."boundary_stop_requested_at" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "turns" VALIDATE CONSTRAINT "turns_boundary_stop_check";
