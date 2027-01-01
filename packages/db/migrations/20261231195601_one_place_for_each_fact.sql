-- migrate:no-transaction
-- Five facts that were each written in two or three places have one place now:
-- the workspace servers and tools an agent manager turned on or off for an
-- agent, which identity holds a bot token's name, which repository a skill
-- comes from, the pull requests a session opened, and the words of a web
-- message (which an API's start moves, in web-input-texts.ts).
--
-- The old places stay for the release before this one, which may still be
-- running and may come back: the triggers here write what this release writes
-- there too. They go with those places, two releases on.
--
-- Each statement commits by itself, so no lock is held from one to the next,
-- and a wait for one ends. Every statement may run again after a failure part
-- way. Each trigger is there before the rows are copied, so nothing an API
-- still running writes in between is missed.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_mcp_server_settings" (
	"agent_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"state" text,
	"state_by_user_id" uuid,
	"state_at" timestamp with time zone,
	"blocked_tools" text[] DEFAULT '{}' NOT NULL,
	"blocked_by_user_id" uuid,
	"blocked_at" timestamp with time zone,
	CONSTRAINT "agent_mcp_server_settings_pk" PRIMARY KEY("agent_id","server_id"),
	CONSTRAINT "agent_mcp_server_settings_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "agent_mcp_server_settings_server_fk" FOREIGN KEY ("workspace_id","server_id") REFERENCES "public"."workspace_mcp_servers"("workspace_id","id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "agent_mcp_server_settings_state_check" CHECK (("agent_mcp_server_settings"."state" IS NULL) = ("agent_mcp_server_settings"."state_at" IS NULL) AND ("agent_mcp_server_settings"."state" IS NULL OR "agent_mcp_server_settings"."state" IN ('on', 'off')))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_mcp_server_settings_server_idx" ON "agent_mcp_server_settings" USING btree ("server_id");--> statement-breakpoint
-- What the three old tables say of a pair, into its one row. A pair in both the
-- on and the off table is off, as the releases that write them read it.
CREATE OR REPLACE FUNCTION "agent_mcp_server_settings_from_old"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pair record;
  turned_on record;
  turned_off record;
  tools record;
BEGIN
  IF TG_OP = 'DELETE' THEN pair := OLD; ELSE pair := NEW; END IF;
  SELECT * INTO turned_on FROM "agent_workspace_mcp_servers"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  SELECT * INTO turned_off FROM "agent_workspace_mcp_servers_off"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  SELECT * INTO tools FROM "agent_workspace_mcp_server_tools"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  DELETE FROM "agent_mcp_server_settings"
    WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  IF turned_on."agent_id" IS NULL AND turned_off."agent_id" IS NULL AND tools."agent_id" IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO "agent_mcp_server_settings" ("agent_id", "workspace_id", "server_id", "state", "state_by_user_id", "state_at", "blocked_tools", "blocked_by_user_id", "blocked_at")
  VALUES (pair."agent_id", pair."workspace_id", pair."server_id",
    CASE WHEN turned_off."agent_id" IS NOT NULL THEN 'off' WHEN turned_on."agent_id" IS NOT NULL THEN 'on' END,
    CASE WHEN turned_off."agent_id" IS NOT NULL THEN turned_off."turned_off_by_user_id" ELSE turned_on."added_by_user_id" END,
    CASE WHEN turned_off."agent_id" IS NOT NULL THEN turned_off."turned_off_at" ELSE turned_on."added_at" END,
    COALESCE(tools."blocked", '{}'), tools."changed_by_user_id", tools."changed_at");
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agent_mcp_server_settings_to_old"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pair record;
BEGIN
  IF TG_OP = 'DELETE' THEN pair := OLD; ELSE pair := NEW; END IF;
  IF TG_OP = 'DELETE' OR pair."state" IS DISTINCT FROM 'on' THEN
    DELETE FROM "agent_workspace_mcp_servers"
      WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  ELSE
    INSERT INTO "agent_workspace_mcp_servers" ("agent_id", "workspace_id", "server_id", "added_by_user_id", "added_at")
      VALUES (pair."agent_id", pair."workspace_id", pair."server_id", pair."state_by_user_id", pair."state_at")
      ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP = 'DELETE' OR pair."state" IS DISTINCT FROM 'off' THEN
    DELETE FROM "agent_workspace_mcp_servers_off"
      WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  ELSE
    INSERT INTO "agent_workspace_mcp_servers_off" ("agent_id", "workspace_id", "server_id", "turned_off_by_user_id", "turned_off_at")
      VALUES (pair."agent_id", pair."workspace_id", pair."server_id", pair."state_by_user_id", pair."state_at")
      ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP = 'DELETE' OR pair."blocked_tools" = '{}' THEN
    DELETE FROM "agent_workspace_mcp_server_tools"
      WHERE "agent_id" = pair."agent_id" AND "server_id" = pair."server_id";
  ELSE
    INSERT INTO "agent_workspace_mcp_server_tools" ("agent_id", "workspace_id", "server_id", "blocked", "changed_by_user_id", "changed_at")
      VALUES (pair."agent_id", pair."workspace_id", pair."server_id", pair."blocked_tools", pair."blocked_by_user_id", COALESCE(pair."blocked_at", now()))
      ON CONFLICT ("agent_id", "server_id") DO UPDATE SET
        "blocked" = excluded."blocked", "changed_by_user_id" = excluded."changed_by_user_id", "changed_at" = excluded."changed_at";
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
-- The depth is 0 for a server's own statement only: what one side's trigger
-- writes does not go back, and an agent's or a server's delete, which empties
-- all four tables by itself, sets none of them off.
DROP TRIGGER IF EXISTS "agent_workspace_mcp_servers_to_settings" ON "agent_workspace_mcp_servers";--> statement-breakpoint
CREATE TRIGGER "agent_workspace_mcp_servers_to_settings" AFTER INSERT OR UPDATE OR DELETE ON "agent_workspace_mcp_servers" FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION "agent_mcp_server_settings_from_old"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "agent_workspace_mcp_servers_off_to_settings" ON "agent_workspace_mcp_servers_off";--> statement-breakpoint
CREATE TRIGGER "agent_workspace_mcp_servers_off_to_settings" AFTER INSERT OR UPDATE OR DELETE ON "agent_workspace_mcp_servers_off" FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION "agent_mcp_server_settings_from_old"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "agent_workspace_mcp_server_tools_to_settings" ON "agent_workspace_mcp_server_tools";--> statement-breakpoint
CREATE TRIGGER "agent_workspace_mcp_server_tools_to_settings" AFTER INSERT OR UPDATE OR DELETE ON "agent_workspace_mcp_server_tools" FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION "agent_mcp_server_settings_from_old"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "agent_mcp_server_settings_to_old" ON "agent_mcp_server_settings";--> statement-breakpoint
CREATE TRIGGER "agent_mcp_server_settings_to_old" AFTER INSERT OR UPDATE OR DELETE ON "agent_mcp_server_settings" FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION "agent_mcp_server_settings_to_old"();--> statement-breakpoint
-- The copy: each old row's own trigger writes its pair.
UPDATE "agent_workspace_mcp_servers" SET "agent_id" = "agent_id";--> statement-breakpoint
UPDATE "agent_workspace_mcp_servers_off" SET "agent_id" = "agent_id";--> statement-breakpoint
UPDATE "agent_workspace_mcp_server_tools" SET "agent_id" = "agent_id";--> statement-breakpoint
-- An installation where two live identities have one name was refused before
-- any migration ran (`sharedCredentialRefs`), which names both.
CREATE UNIQUE INDEX IF NOT EXISTS "agent_identities_credential_ref_live_uniq" ON "agent_identities" USING btree ("workspace_id","credential_ref") WHERE "agent_identities"."status" = 'active';--> statement-breakpoint
-- The release before this one asks `credential_bindings` whether a name is
-- free: a live identity's row there is the name's only live one.
CREATE OR REPLACE FUNCTION "credential_bindings_follow_identity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'revoked' THEN
    UPDATE "credential_bindings" SET "revoked_at" = NEW."revoked_at"
      WHERE "target_id" = NEW."id" AND "revoked_at" IS NULL;
  ELSIF NOT EXISTS (SELECT 1 FROM "credential_bindings"
      WHERE "target_id" = NEW."id" AND "credential_ref" = NEW."credential_ref" AND "revoked_at" IS NULL) THEN
    UPDATE "credential_bindings" SET "revoked_at" = now()
      WHERE "workspace_id" = NEW."workspace_id" AND "credential_ref" = NEW."credential_ref" AND "revoked_at" IS NULL;
    INSERT INTO "credential_bindings" ("id", "workspace_id", "credential_ref", "target", "target_id", "bound_by", "bound_at")
      SELECT gen_random_uuid(), NEW."workspace_id", NEW."credential_ref", 'agent_identity', NEW."id", NEW."created_by", NEW."created_at"
      WHERE NEW."created_by" IS NOT NULL;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "agent_identities_to_credential_bindings" ON "agent_identities";--> statement-breakpoint
CREATE TRIGGER "agent_identities_to_credential_bindings" AFTER INSERT OR UPDATE OF "status" ON "agent_identities" FOR EACH ROW EXECUTE FUNCTION "credential_bindings_follow_identity"();--> statement-breakpoint
ALTER TABLE "skill_git_sources" ALTER COLUMN "connection_id" DROP NOT NULL, ALTER COLUMN "installation_id" DROP NOT NULL, ALTER COLUMN "access" DROP NOT NULL, ALTER COLUMN "repository_id" DROP NOT NULL, ALTER COLUMN "repository" DROP NOT NULL, ALTER COLUMN "ref" DROP NOT NULL;--> statement-breakpoint
-- A skill's row gets its repository's values whenever a check or a version
-- writes it, which is when the release before this one wrote them.
CREATE OR REPLACE FUNCTION "skill_git_sources_follow_repository"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT r."connection_id", r."installation_id", r."access", r."repository_id", r."repository", r."ref"
    INTO NEW."connection_id", NEW."installation_id", NEW."access", NEW."repository_id", NEW."repository", NEW."ref"
    FROM "skill_repositories" r WHERE r."id" = NEW."repository_source_id";
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "skill_git_sources_from_repository" ON "skill_git_sources";--> statement-breakpoint
CREATE TRIGGER "skill_git_sources_from_repository" BEFORE INSERT OR UPDATE ON "skill_git_sources" FOR EACH ROW EXECUTE FUNCTION "skill_git_sources_follow_repository"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "skill_repositories_move_sources"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "skill_git_sources" SET "updated_at" = now() WHERE "repository_source_id" = NEW."id";
  RETURN NULL;
END $$;--> statement-breakpoint
-- Another reader is a move of every skill at once, but for a repository that
-- comes back: its skills are checked again first.
DROP TRIGGER IF EXISTS "skill_repositories_move_sources" ON "skill_repositories";--> statement-breakpoint
CREATE TRIGGER "skill_repositories_move_sources" AFTER UPDATE OF "connection_id", "installation_id", "access" ON "skill_repositories" FOR EACH ROW WHEN (NEW."removed_at" IS NOT DISTINCT FROM OLD."removed_at" AND (NEW."connection_id", NEW."installation_id", NEW."access") IS DISTINCT FROM (OLD."connection_id", OLD."installation_id", OLD."access")) EXECUTE FUNCTION "skill_repositories_move_sources"();--> statement-breakpoint
-- The release before this one writes both rows itself, `pull_requests` first.
-- Whichever release records a pull request, its unread row goes for it.
CREATE OR REPLACE FUNCTION "pull_requests_follow_outcome"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "session_outcomes"
    WHERE "session_id" = NEW."session_id" AND "url" = NEW."url" AND "type" = 'github_pull_request_unread';
  INSERT INTO "pull_requests" ("session_id", "url", "owner_id", "repository_id", "number", "head", "base", "receipt_id", "created_at")
    VALUES (NEW."session_id", NEW."url", NEW."owner_id", NEW."repository_id", NEW."external_id"::integer, NEW."metadata" ->> 'head', NEW."metadata" ->> 'base', NEW."receipt_id", NEW."created_at")
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "session_outcomes_to_pull_requests" ON "session_outcomes";--> statement-breakpoint
CREATE TRIGGER "session_outcomes_to_pull_requests" AFTER INSERT ON "session_outcomes" FOR EACH ROW WHEN (NEW."type" = 'github_pull_request') EXECUTE FUNCTION "pull_requests_follow_outcome"();--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "session_outcomes_pull_request_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "session_outcomes_pull_request_idx" ON "session_outcomes" USING btree ("repository_id","external_id") WHERE "session_outcomes"."type" IN ('github_pull_request', 'github_pull_request_unread');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "session_outcomes_refresh_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "session_outcomes_refresh_idx" ON "session_outcomes" USING btree ("state_checked_at") WHERE "session_outcomes"."type" IN ('github_pull_request', 'github_pull_request_unread') AND "session_outcomes"."state" <> 'merged';--> statement-breakpoint
ALTER TABLE "session_outcomes" DROP CONSTRAINT IF EXISTS "session_outcomes_type_check", ADD CONSTRAINT "session_outcomes_type_check" CHECK ("session_outcomes"."type" IN ('github_pull_request','github_review','github_pull_request_unread')) NOT VALID;--> statement-breakpoint
ALTER TABLE "session_outcomes" VALIDATE CONSTRAINT "session_outcomes_type_check";--> statement-breakpoint
-- The pull requests of the first versions, which have no outcome; an outcome
-- that is there has all the other table says, and stays as it is. What became
-- of one is not known here, so it is no outcome yet: its first read makes it
-- one (session-outcomes.ts), and one whose repository is not known stays as it
-- is. One that has its URL alone is of its session's repository if the URL is.
INSERT INTO "session_outcomes" ("id", "owner_id", "session_id", "agent_release_id", "agent_id", "type", "url", "repository_id", "external_id", "state", "state_changed_at", "metadata", "receipt_id", "created_at")
SELECT gen_random_uuid(), COALESCE(p."owner_id", s."owner_id"), p."session_id", s."agent_release_id", r."agent_id", 'github_pull_request_unread', p."url",
	COALESCE(p."repository_id", CASE WHEN starts_with(lower(p."url"), lower(regexp_replace(s."repo_url", '(\.git)?/?$', '')) || '/pull/') THEN s."repository_id" END),
	COALESCE(p."number"::text, substring(p."url" from '/pull/([0-9]{1,9})$')),
	'open', COALESCE(p."created_at", s."created_at"), jsonb_strip_nulls(jsonb_build_object('head', p."head", 'base', p."base")), p."receipt_id", COALESCE(p."created_at", s."created_at")
FROM "pull_requests" p
JOIN "sessions" s ON s."id" = p."session_id"
LEFT JOIN "agent_releases" r ON r."id" = s."agent_release_id"
WHERE NOT EXISTS (SELECT 1 FROM "session_outcomes" o
	WHERE o."session_id" = p."session_id" AND o."type" = 'github_pull_request' AND o."url" = p."url")
ON CONFLICT ("session_id", "type", "url") DO NOTHING;--> statement-breakpoint
RESET lock_timeout;
