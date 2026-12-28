ALTER TABLE "agents" ALTER COLUMN "managing_team_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "kind" text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agents_one_assistant_idx" ON "agents" USING btree ("workspace_id") WHERE "agents"."kind" = 'assistant' AND "agents"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_kind_check" CHECK ("agents"."kind" IN ('agent','assistant'));--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_managing_team_check" CHECK (("agents"."kind" = 'assistant') = ("agents"."managing_team_id" IS NULL));--> statement-breakpoint
CREATE FUNCTION agents_keep_kind() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'agent % keeps its kind', OLD."id"
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER agents_keep_kind BEFORE UPDATE OF kind ON agents
FOR EACH ROW WHEN (NEW.kind IS DISTINCT FROM OLD.kind)
EXECUTE FUNCTION agents_keep_kind();--> statement-breakpoint
-- A row the assistant never has. The argument names the column that ends in
-- its agent's id.
CREATE FUNCTION assistant_refuses_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."agents"
    WHERE "id" = right(to_jsonb(NEW) ->> TG_ARGV[0], 36)::uuid
      AND "kind" = 'assistant'
  ) THEN
    RAISE EXCEPTION 'the assistant has no row in %', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER agent_admins_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id ON agent_admins
FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
CREATE TRIGGER agent_admin_teams_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id ON agent_admin_teams
FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
CREATE TRIGGER api_keys_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id ON api_keys
FOR EACH ROW WHEN (NEW.agent_id IS NOT NULL) EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
CREATE TRIGGER agent_handoffs_not_to_assistant BEFORE INSERT OR UPDATE OF receiver_agent_id ON agent_handoffs
FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('receiver_agent_id');--> statement-breakpoint
CREATE TRIGGER surface_bindings_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id, surface_kind ON surface_bindings
FOR EACH ROW WHEN (NEW.surface = 'slack' AND NEW.surface_kind IS DISTINCT FROM 'dm') EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
CREATE TRIGGER conversations_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id, kind ON conversations
FOR EACH ROW WHEN (NEW.kind <> 'dm') EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
CREATE TRIGGER memory_folders_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id, kind ON memory_folders
FOR EACH ROW WHEN (NEW.kind <> 'person') EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
-- A subject that names no uuid is left to its column's check.
CREATE TRIGGER workspace_mcp_connections_not_of_assistant BEFORE INSERT OR UPDATE OF subject ON workspace_mcp_connections
FOR EACH ROW WHEN (NEW.subject ~ '^agent:[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$') EXECUTE FUNCTION assistant_refuses_row('subject');--> statement-breakpoint
CREATE TRIGGER api_connection_keys_not_of_assistant BEFORE INSERT OR UPDATE OF subject ON api_connection_keys
FOR EACH ROW WHEN (NEW.subject ~ '^agent:[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$') EXECUTE FUNCTION assistant_refuses_row('subject');--> statement-breakpoint
CREATE TRIGGER agent_github_settings_not_of_assistant BEFORE INSERT ON agent_github_settings
FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('agent_id');--> statement-breakpoint
CREATE FUNCTION session_shares_keep_assistant_private() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."sessions" AS s
    JOIN "public"."agent_releases" AS r ON r."id" = s."agent_release_id"
    JOIN "public"."agents" AS a ON a."id" = r."agent_id"
    WHERE s."id" = NEW."session_id" AND a."kind" = 'assistant'
  ) THEN
    RAISE EXCEPTION 'session % is of the assistant and stays private', NEW."session_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER session_shares_keep_assistant_private BEFORE INSERT OR UPDATE OF scope ON session_shares
FOR EACH ROW WHEN (NEW.scope <> 'private') EXECUTE FUNCTION session_shares_keep_assistant_private();--> statement-breakpoint
CREATE OR REPLACE FUNCTION agents_start_with_admin() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."agents"
    WHERE "id" = NEW."id" AND "deleted_at" IS NULL AND "kind" <> 'assistant'
  ) AND NOT EXISTS (
    SELECT 1 FROM "public"."agent_admins" WHERE "agent_id" = NEW."id"
  ) AND NOT EXISTS (
    SELECT 1 FROM "public"."agent_admin_teams" WHERE "agent_id" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'agent % was made with no admin', NEW."id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION agent_team_periods_follow() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed_at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The assistant has no team, so no period of one.
    IF NEW."managing_team_id" IS NULL THEN
      RETURN NULL;
    END IF;
    INSERT INTO "public"."agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at")
    VALUES (NEW."id", NEW."workspace_id", NEW."managing_team_id", '-infinity');
    RETURN NULL;
  END IF;
  -- The clock, not the transaction's start: a session made while this waited
  -- for the agent's row was still made for the team it leaves. Never at or
  -- before the period it ends, should the clock have gone back.
  SELECT greatest(clock_timestamp(), "started_at" + interval '1 microsecond') INTO changed_at
  FROM "public"."agent_team_periods"
  WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
  INSERT INTO "public"."agent_team_changes" ("agent_id", "workspace_id", "from_team_id", "to_team_id", "changed_at")
  VALUES (NEW."id", NEW."workspace_id", OLD."managing_team_id", NEW."managing_team_id", changed_at)
  ON CONFLICT ("agent_id") DO UPDATE SET
    "from_team_id" = excluded."from_team_id", "to_team_id" = excluded."to_team_id",
    "changed_at" = excluded."changed_at", "record" = NULL,
    "connections_reviewed_at" = NULL, "repositories_reviewed_at" = NULL,
    "routines_reviewed_at" = NULL, "keys_reviewed_at" = NULL;
  IF EXISTS (
    SELECT 1 FROM "public"."member_teams"
    WHERE "id" = OLD."managing_team_id" AND "holds_unassigned"
  ) THEN
    UPDATE "public"."agent_team_periods" SET "team_id" = NEW."managing_team_id"
    WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
    RETURN NULL;
  END IF;
  UPDATE "public"."agent_team_periods" SET "ended_at" = changed_at
  WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
  INSERT INTO "public"."agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at")
  VALUES (NEW."id", NEW."workspace_id", NEW."managing_team_id", changed_at);
  RETURN NULL;
END;
$$;
