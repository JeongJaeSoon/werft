ALTER TABLE "attempts" ADD COLUMN "retire_after_turn" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "retire_deadline" timestamp with time zone;