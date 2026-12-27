ALTER TABLE "routine_runs" ADD COLUMN "manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;