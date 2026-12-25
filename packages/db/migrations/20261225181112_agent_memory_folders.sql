-- migrate:no-transaction
-- An agent's memory in folders by who may read it. A file is in one folder;
-- the files from before are in none until the API puts those whose one place is
-- known in theirs (memory/sort-memory.ts), and no row is changed here. A turn
-- and an attempt keep which folders they were handed.
--
-- A new file has the scope `folder`, which an image before this one neither
-- reads nor writes; the files from before keep `agent`, and it reads them as it
-- did. A file from before and one in a folder may have the same path, so the
-- unique index over every path becomes one over the files from before.
--
-- The columns are nullable with no default, so no row is rewritten. The CHECKs
-- and the keys of growing tables are added NOT VALID and validated in
-- statements of their own, and the indexes are built concurrently. The old
-- unique index goes only once the new ones stand. Every statement may run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"team_id" uuid,
	"user_id" uuid,
	"slack_team_id" text,
	"channel_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_folders_agent_key" UNIQUE("agent_id","key"),
	CONSTRAINT "memory_folders_kind_check" CHECK ("memory_folders"."kind" IN ('everyone', 'team', 'person', 'channel', 'shared_channel')),
	CONSTRAINT "memory_folders_key_check" CHECK (("memory_folders"."team_id" IS NOT NULL) = ("memory_folders"."kind" = 'team') AND ("memory_folders"."user_id" IS NOT NULL) = ("memory_folders"."kind" = 'person') AND ("memory_folders"."slack_team_id" IS NOT NULL) = ("memory_folders"."kind" IN ('channel', 'shared_channel')) AND ("memory_folders"."channel_id" IS NOT NULL) = ("memory_folders"."kind" IN ('channel', 'shared_channel')) AND "memory_folders"."key" = CASE "memory_folders"."kind"
        WHEN 'everyone' THEN 'everyone'
        WHEN 'team' THEN 'team:' || "memory_folders"."team_id"
        WHEN 'person' THEN 'person:' || "memory_folders"."user_id"
        ELSE "memory_folders"."kind" || ':' || "memory_folders"."slack_team_id" || ':' || "memory_folders"."channel_id" END)
);--> statement-breakpoint
ALTER TABLE "memory_folders" DROP CONSTRAINT IF EXISTS "memory_folders_team_id_member_teams_id_fk", ADD CONSTRAINT "memory_folders_team_id_member_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."member_teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_folders" DROP CONSTRAINT IF EXISTS "memory_folders_user_id_users_id_fk", ADD CONSTRAINT "memory_folders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_folders" DROP CONSTRAINT IF EXISTS "memory_folders_agent_fk", ADD CONSTRAINT "memory_folders_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "memory_folder_ids" uuid[];--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "memory_folder_ids" uuid[], ADD COLUMN IF NOT EXISTS "memory_write_folder_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_documents" ADD COLUMN IF NOT EXISTS "folder_id" uuid, ADD COLUMN IF NOT EXISTS "sorted_revision" integer;--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" ADD COLUMN IF NOT EXISTS "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_documents" DROP CONSTRAINT IF EXISTS "memory_documents_folder_id_memory_folders_id_fk", ADD CONSTRAINT "memory_documents_folder_id_memory_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."memory_folders"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_documents" VALIDATE CONSTRAINT "memory_documents_folder_id_memory_folders_id_fk";--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" DROP CONSTRAINT IF EXISTS "memory_harvest_refusals_folder_id_memory_folders_id_fk", ADD CONSTRAINT "memory_harvest_refusals_folder_id_memory_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."memory_folders"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_harvest_refusals" VALIDATE CONSTRAINT "memory_harvest_refusals_folder_id_memory_folders_id_fk";--> statement-breakpoint
ALTER TABLE "memory_documents" DROP CONSTRAINT IF EXISTS "memory_documents_scope_check", ADD CONSTRAINT "memory_documents_scope_check" CHECK ("memory_documents"."scope" IN ('session', 'personal', 'agent', 'workspace', 'folder')) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_documents" VALIDATE CONSTRAINT "memory_documents_scope_check";--> statement-breakpoint
ALTER TABLE "memory_documents" DROP CONSTRAINT IF EXISTS "memory_documents_scope_key_check", ADD CONSTRAINT "memory_documents_scope_key_check" CHECK (CASE "memory_documents"."scope"
        WHEN 'session' THEN "memory_documents"."session_id" IS NOT NULL AND "memory_documents"."subject_user_id" IS NULL AND "memory_documents"."agent_id" IS NULL
        WHEN 'personal' THEN "memory_documents"."session_id" IS NULL AND "memory_documents"."subject_user_id" IS NOT NULL AND "memory_documents"."agent_id" IS NULL
        WHEN 'agent' THEN "memory_documents"."session_id" IS NULL AND "memory_documents"."subject_user_id" IS NULL AND "memory_documents"."agent_id" IS NOT NULL
        WHEN 'workspace' THEN "memory_documents"."session_id" IS NULL AND "memory_documents"."subject_user_id" IS NULL AND "memory_documents"."agent_id" IS NULL
        WHEN 'folder' THEN "memory_documents"."session_id" IS NULL AND "memory_documents"."subject_user_id" IS NULL AND "memory_documents"."agent_id" IS NOT NULL
        ELSE false END) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_documents" VALIDATE CONSTRAINT "memory_documents_scope_key_check";--> statement-breakpoint
ALTER TABLE "memory_documents" DROP CONSTRAINT IF EXISTS "memory_documents_folder_check", ADD CONSTRAINT "memory_documents_folder_check" CHECK (CASE "memory_documents"."scope"
        WHEN 'folder' THEN "memory_documents"."folder_id" IS NOT NULL AND "memory_documents"."sorted_revision" IS NULL
        WHEN 'agent' THEN ("memory_documents"."folder_id" IS NULL) = ("memory_documents"."sorted_revision" IS NULL)
        ELSE "memory_documents"."folder_id" IS NULL AND "memory_documents"."sorted_revision" IS NULL END) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_documents" VALIDATE CONSTRAINT "memory_documents_folder_check";--> statement-breakpoint
ALTER TABLE "memory_documents" DROP CONSTRAINT IF EXISTS "memory_documents_path_check", ADD CONSTRAINT "memory_documents_path_check" CHECK (("memory_documents"."path" IS NULL) = ("memory_documents"."scope" NOT IN ('agent', 'folder')) AND ("memory_documents"."path" IS NULL OR (char_length("memory_documents"."path") <= 200 AND "memory_documents"."path" ~ '^[^/\\]+(/[^/\\]+){0,2}$' AND "memory_documents"."path" ~ '\.md$' AND "memory_documents"."path" !~ '(^|/)\.\.?(/|$)'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_documents" VALIDATE CONSTRAINT "memory_documents_path_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_documents_agent_file_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "memory_documents_agent_file_uniq" ON "memory_documents" USING btree ("workspace_id","agent_id","path") WHERE "memory_documents"."scope" = 'agent';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_documents_folder_path_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "memory_documents_folder_path_uniq" ON "memory_documents" USING btree ("folder_id","path") WHERE "memory_documents"."folder_id" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_documents_agent_path_uniq";--> statement-breakpoint
RESET lock_timeout;
