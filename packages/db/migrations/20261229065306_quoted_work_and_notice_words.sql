ALTER TABLE "slack_post_removals" ADD COLUMN "says" text;--> statement-breakpoint
ALTER TABLE "slack_post_removals" ADD COLUMN "tells" text;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "quoted_after" integer;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "quoted_through" integer;