-- migrate:no-transaction
-- Agent memory as one folder per agent: a file is a memory_documents row with
-- a path, its history the revisions. Agents start with memory off; a turn
-- records the access it was judged to have. memory_documents, memory_revisions
-- and turns grow with use, so their new constraints are added NOT VALID and
-- validated in statements of their own, and their indexes are built
-- concurrently. Every statement may run again.
CREATE TABLE IF NOT EXISTS "memory_index_lines" (
	"document_id" uuid NOT NULL,
	"line_sha256" text NOT NULL,
	"sources" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_index_lines_pk" PRIMARY KEY("document_id","line_sha256"),
	CONSTRAINT "memory_index_lines_sha256_check" CHECK ("memory_index_lines"."line_sha256" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_mounts" (
	"attempt_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_mounts_pk" PRIMARY KEY("attempt_id","document_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_workspace_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"access_ceiling" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_workspace_settings_access_ceiling_check" CHECK ("memory_workspace_settings"."access_ceiling" IN ('off', 'read_only', 'read_write'))
);--> statement-breakpoint
ALTER TABLE "memory_index_lines" DROP CONSTRAINT IF EXISTS "memory_index_lines_document_id_memory_documents_id_fk", ADD CONSTRAINT "memory_index_lines_document_id_memory_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."memory_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_mounts" DROP CONSTRAINT IF EXISTS "memory_mounts_attempt_id_attempts_id_fk", ADD CONSTRAINT "memory_mounts_attempt_id_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_workspace_settings" DROP CONSTRAINT IF EXISTS "memory_workspace_settings_workspace_id_workspaces_id_fk", ADD CONSTRAINT "memory_workspace_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memory_index_lines_sources_idx" ON "memory_index_lines" USING gin ("sources" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memory_mounts_document_idx" ON "memory_mounts" USING btree ("document_id");--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "memory_access" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT IF EXISTS "agents_memory_access_check", ADD CONSTRAINT "agents_memory_access_check" CHECK ("agents"."memory_access" IN ('off', 'read_only', 'read_write'));--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "memory_access" text;--> statement-breakpoint
ALTER TABLE "turns" DROP CONSTRAINT IF EXISTS "turns_memory_access_check", ADD CONSTRAINT "turns_memory_access_check" CHECK ("turns"."memory_access" IN ('off', 'read_only', 'read_write')) NOT VALID;--> statement-breakpoint
ALTER TABLE "turns" VALIDATE CONSTRAINT "turns_memory_access_check";--> statement-breakpoint
ALTER TABLE "memory_documents" ADD COLUMN IF NOT EXISTS "path" text;--> statement-breakpoint
ALTER TABLE "memory_documents" DROP CONSTRAINT IF EXISTS "memory_documents_path_check", ADD CONSTRAINT "memory_documents_path_check" CHECK (("memory_documents"."path" IS NULL) = ("memory_documents"."scope" <> 'agent') AND ("memory_documents"."path" IS NULL OR (char_length("memory_documents"."path") <= 200 AND "memory_documents"."path" ~ '^[^/\\]+(/[^/\\]+){0,2}$' AND "memory_documents"."path" ~ '\.md$' AND "memory_documents"."path" !~ '(^|/)\.\.?(/|$)'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_documents" VALIDATE CONSTRAINT "memory_documents_path_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_documents_agent_path_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "memory_documents_agent_path_uniq" ON "memory_documents" USING btree ("workspace_id","agent_id","path") WHERE "memory_documents"."path" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "author_turn_id" bigint;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "author_system" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "sources" jsonb;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD COLUMN IF NOT EXISTS "reverted_to" integer;--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_author_check", ADD CONSTRAINT "memory_revisions_author_check" CHECK (CASE WHEN "memory_revisions"."author_system" THEN "memory_revisions"."author_user_id" IS NULL AND "memory_revisions"."author_session_id" IS NULL AND "memory_revisions"."author_turn_id" IS NULL ELSE ("memory_revisions"."author_user_id" IS NOT NULL OR "memory_revisions"."author_session_id" IS NOT NULL) AND ("memory_revisions"."author_turn_id" IS NULL OR "memory_revisions"."author_session_id" IS NOT NULL) END) NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_author_check";--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_reverted_to_check", ADD CONSTRAINT "memory_revisions_reverted_to_check" CHECK ("memory_revisions"."reverted_to" < "memory_revisions"."revision") NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_reverted_to_check";--> statement-breakpoint
ALTER TABLE "memory_revisions" DROP CONSTRAINT IF EXISTS "memory_revisions_reverted_to_fk", ADD CONSTRAINT "memory_revisions_reverted_to_fk" FOREIGN KEY ("document_id","reverted_to") REFERENCES "public"."memory_revisions"("document_id","revision") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "memory_revisions" VALIDATE CONSTRAINT "memory_revisions_reverted_to_fk";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "memory_revisions_sources_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "memory_revisions_sources_idx" ON "memory_revisions" USING gin ("sources" jsonb_path_ops) WHERE "memory_revisions"."sources" IS NOT NULL;--> statement-breakpoint
-- The new revision columns are content too: none changes once written.
CREATE OR REPLACE FUNCTION "memory_revisions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
  ELSIF (NEW."document_id", NEW."revision", NEW."title", NEW."body", NEW."body_sha256", NEW."author_user_id", NEW."author_session_id", NEW."author_turn_id", NEW."author_system", NEW."sources", NEW."reverted_to", NEW."created_at")
      IS NOT DISTINCT FROM (OLD."document_id", OLD."revision", OLD."title", OLD."body", OLD."body_sha256", OLD."author_user_id", OLD."author_session_id", OLD."author_turn_id", OLD."author_system", OLD."sources", OLD."reverted_to", OLD."created_at")
    AND (OLD."adopted_at" IS NULL OR NEW."adopted_at" IS NOT DISTINCT FROM OLD."adopted_at") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'memory revision %/% is immutable', OLD."document_id", OLD."revision"
    USING ERRCODE = 'check_violation', CONSTRAINT = 'memory_revisions_immutable';
END;
$$;
