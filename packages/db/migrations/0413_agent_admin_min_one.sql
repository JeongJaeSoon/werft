-- Every agent keeps at least one admin row, a person (agent_admins) or a team
-- (agent_admin_teams). Checked at commit, so a transaction may swap admins.
-- Archiving a team still drops the rows it lent, in the archive's transaction:
-- an agent that loses its last admin that way, or whose admins all leave, is
-- left to the ownerless mark.
-- Locked in the order an admin change takes them, the agent row and then its
-- admin rows: a change in flight on a running replica finishes first, and the
-- next one waits for the triggers.
LOCK TABLE "agents" IN EXCLUSIVE MODE;--> statement-breakpoint
LOCK TABLE "agent_admins", "agent_admin_teams" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- Backfill: a live agent with no admin row gets its creator, while they are
-- still an enabled member of its workspace. One without such a creator stays
-- as it is, under the ownerless mark.
DO $$
DECLARE
  filled bigint;
  left_without bigint;
BEGIN
  -- An agent given an admin is no longer ownerless, as with any admin added.
  WITH given AS (
  INSERT INTO "agent_admins" ("workspace_id", "agent_id", "user_id", "created_by")
  SELECT a."workspace_id", a."id", a."created_by", a."created_by"
  FROM "agents" AS a
  JOIN "memberships" AS m
    ON m."workspace_id" = a."workspace_id" AND m."user_id" = a."created_by"
  JOIN "users" AS u ON u."id" = a."created_by"
  WHERE a."deleted_at" IS NULL
    AND m."disabled_at" IS NULL
    AND u."disabled_at" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "agent_admins" AS x WHERE x."agent_id" = a."id")
    AND NOT EXISTS (SELECT 1 FROM "agent_admin_teams" AS t WHERE t."agent_id" = a."id")
  ON CONFLICT DO NOTHING
  RETURNING "agent_id"
  )
  UPDATE "agents" SET "ownerless_since" = NULL
  FROM given WHERE "agents"."id" = given."agent_id";
  GET DIAGNOSTICS filled = ROW_COUNT;
  SELECT count(*) INTO left_without
  FROM "agents" AS a
  WHERE a."deleted_at" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "agent_admins" AS x WHERE x."agent_id" = a."id")
    AND NOT EXISTS (SELECT 1 FROM "agent_admin_teams" AS t WHERE t."agent_id" = a."id");
  RAISE NOTICE 'agent_admins: % agents given their creator as admin, % left with no admin row', filled, left_without;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agent_admins_keep_one"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."agent_id" = OLD."agent_id" THEN
      RETURN NULL;
    END IF;
  END IF;
  -- Only a delete rides on its team's archive, and only one made in this
  -- transaction: the archive stamps now(), the transaction's start. A row
  -- moved to another agent is checked. Nested: OLD of agent_admins has no
  -- team_id to read.
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'agent_admin_teams' THEN
    IF EXISTS (
      SELECT 1 FROM "member_teams"
      WHERE "id" = OLD."team_id" AND "archived_at" = now()
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  -- Locked before the rows are read: two transactions taking the agent's last
  -- two rows queue here, and the second reads the first one's commit.
  PERFORM 1 FROM "agents"
  WHERE "id" = OLD."agent_id" AND "deleted_at" IS NULL
  FOR NO KEY UPDATE;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM "agent_admins" WHERE "agent_id" = OLD."agent_id"
  ) AND NOT EXISTS (
    SELECT 1 FROM "agent_admin_teams" WHERE "agent_id" = OLD."agent_id"
  ) THEN
    RAISE EXCEPTION 'agent % would be left with no admin', OLD."agent_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "agent_admins_keep_one" AFTER DELETE OR UPDATE OF "agent_id" ON "agent_admins" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "agent_admins_keep_one"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "agent_admin_teams_keep_one" AFTER DELETE OR UPDATE OF "agent_id" ON "agent_admin_teams" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "agent_admins_keep_one"();
