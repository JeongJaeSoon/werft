-- migrate:no-transaction
-- An emergency stop keeps the mode it found on each binding it turns off, so
-- a channel member who turns the channel on again puts back only an on: a
-- channel its manager had off stays off. One nullable column, no row
-- rewritten; a row stopped before it reads as one found off. An older image
-- neither reads nor writes it. The check is dropped and added again NOT
-- VALID in one statement, so no write lands between, then validated in a
-- statement of its own, so no scan holds a write lock. Every statement may
-- run again.
ALTER TABLE "surface_bindings" ADD COLUMN IF NOT EXISTS "emergency_stop_prior_mode" text;--> statement-breakpoint
ALTER TABLE "surface_bindings" DROP CONSTRAINT IF EXISTS "surface_bindings_emergency_stop_check", ADD CONSTRAINT "surface_bindings_emergency_stop_check" CHECK (("surface_bindings"."emergency_stopped_at" IS NULL) = ("surface_bindings"."emergency_stop_reason" IS NULL) AND ("surface_bindings"."emergency_stopped_at" IS NULL OR "surface_bindings"."mode" = 'off') AND ("surface_bindings"."emergency_stop_prior_mode" IS NULL OR "surface_bindings"."emergency_stop_prior_mode" IN ('off', 'on'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "surface_bindings" VALIDATE CONSTRAINT "surface_bindings_emergency_stop_check";
