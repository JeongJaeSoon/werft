ALTER TABLE "routines" ADD COLUMN "channel_shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN "shared_organizations" text[];--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN "shared_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN "shared_tools" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "surface_bindings" ADD COLUMN "shared_files" boolean DEFAULT false NOT NULL;