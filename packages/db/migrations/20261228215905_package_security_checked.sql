ALTER TABLE "package_advisory_list" ADD COLUMN "checked_sha256" text;--> statement-breakpoint
ALTER TABLE "repository_lockfiles" ADD COLUMN "checked_sha256" text;