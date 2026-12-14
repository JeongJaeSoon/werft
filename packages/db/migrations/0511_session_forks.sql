-- migrate:no-transaction
-- Opening a new session from another session's checkpoint. session_forks is
-- one row per request, keyed by the id the new session will take; it is new,
-- so nothing waits on it, and it has no foreign key, so creating it locks no
-- other table. sessions gains where a forked session came from: two nullable
-- columns with no default and no foreign key, so no row is rewritten and
-- every session from before reads null. sessions is written at every claim
-- and finalize, and those writers would queue behind the ALTER while it waits
-- on another session's lock, so the wait ends, and the migration is run
-- again: every statement may run again. An older image neither reads nor
-- writes any of it.
CREATE TABLE IF NOT EXISTS "session_forks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"request_key" text NOT NULL,
	"source_session_id" uuid NOT NULL,
	"source_revision" integer NOT NULL,
	"source_manifest_ref" text NOT NULL,
	"source_manifest_sha256" text NOT NULL,
	"source_manifest_version" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"failure_reason" text,
	"copied" jsonb,
	"first_input" text,
	"requested_by" uuid NOT NULL,
	"origin" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"cleaned_at" timestamp with time zone,
	CONSTRAINT "session_forks_request_uniq" UNIQUE("owner_id","requested_by","request_key"),
	CONSTRAINT "session_forks_status_check" CHECK ("session_forks"."status" IN ('requested', 'copying', 'copied', 'opened', 'failed') AND ("session_forks"."status" = 'failed') = ("session_forks"."failure_reason" IS NOT NULL) AND ("session_forks"."status" IN ('copied', 'opened')) = ("session_forks"."copied" IS NOT NULL) AND ("session_forks"."status" IN ('opened', 'failed')) = ("session_forks"."settled_at" IS NOT NULL) AND ("session_forks"."cleaned_at" IS NULL OR "session_forks"."status" = 'failed'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_forks_copy_idx" ON "session_forks" USING btree ("updated_at") WHERE "session_forks"."status" IN ('requested', 'copying');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_forks_source_idx" ON "session_forks" USING btree ("source_session_id") WHERE "session_forks"."status" IN ('requested', 'copying');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_forks_uncleaned_idx" ON "session_forks" USING btree ("settled_at") WHERE "session_forks"."status" = 'failed' AND "session_forks"."cleaned_at" IS NULL;--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "forked_from_session_id" uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "forked_from_revision" integer;--> statement-breakpoint
RESET lock_timeout;
