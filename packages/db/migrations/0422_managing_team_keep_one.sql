-- An agent's managing team keeps at least one active member, a live row of an
-- enabled person; its members are the agent's admins. The admin rows are not
-- counted, save for agents the holding team of migration 0243 holds, which keep
-- the admin-row rule of agent_admins_keep_one. Checked at commit, on the changes
-- an admin chooses: taking a member off the team, giving the agent another
-- managing team, archiving the team. Disabling a person is never refused: a
-- departing person must always be cut off. An agent already left with no
-- active member stays as it is until one of these changes reaches it.
-- The store answers the same before the trigger, under the same team-row lock.
CREATE OR REPLACE FUNCTION "managing_team_keep_one"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  team uuid;
  only_agent uuid;
  emptied uuid[];
BEGIN
  IF TG_TABLE_NAME = 'member_team_members' THEN
    IF TG_OP = 'UPDATE' AND NEW."removed_at" IS NULL
      AND NEW."team_id" = OLD."team_id" AND NEW."user_id" = OLD."user_id" THEN
      RETURN NULL;
    END IF;
    IF OLD."removed_at" IS NOT NULL THEN
      RETURN NULL;
    END IF;
    -- Only an active person leaving can empty the team: one already disabled
    -- held nothing, and a team with no active member stays as it was.
    IF NOT EXISTS (
      SELECT 1 FROM "public"."memberships" AS m
      JOIN "public"."users" AS u ON u."id" = m."user_id"
      WHERE m."workspace_id" = OLD."workspace_id" AND m."user_id" = OLD."user_id"
        AND m."disabled_at" IS NULL AND u."disabled_at" IS NULL
    ) THEN
      RETURN NULL;
    END IF;
    team := OLD."team_id";
  ELSIF TG_TABLE_NAME = 'agents' THEN
    IF NEW."managing_team_id" = OLD."managing_team_id" THEN
      RETURN NULL;
    END IF;
    team := NEW."managing_team_id";
    only_agent := NEW."id";
  ELSE
    IF NEW."archived_at" IS NULL OR OLD."archived_at" IS NOT NULL THEN
      RETURN NULL;
    END IF;
    team := NEW."id";
  END IF;
  -- Locked before the members are read: the changes above take this row
  -- first, so two of them on one team queue here and the second reads the
  -- first one's commit.
  PERFORM 1 FROM "public"."member_teams" WHERE "id" = team FOR NO KEY UPDATE;
  SELECT array_agg(a."id" ORDER BY a."id") INTO emptied
  FROM "public"."agents" AS a
  JOIN "public"."member_teams" AS t ON t."id" = a."managing_team_id"
  WHERE a."managing_team_id" = team
    AND (only_agent IS NULL OR a."id" = only_agent)
    AND a."deleted_at" IS NULL
    AND a."status" <> 'archived'
    AND NOT t."holds_unassigned"
    AND (t."archived_at" IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM "public"."member_team_members" AS mm
      JOIN "public"."memberships" AS m
        ON m."workspace_id" = a."workspace_id" AND m."user_id" = mm."user_id"
      JOIN "public"."users" AS u ON u."id" = mm."user_id"
      WHERE mm."team_id" = t."id" AND mm."removed_at" IS NULL
        AND m."disabled_at" IS NULL AND u."disabled_at" IS NULL
    ));
  IF emptied IS NOT NULL THEN
    RAISE EXCEPTION 'agents % would be left with no admin', emptied
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME,
        DETAIL = array_to_string(emptied, ',');
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "member_team_members_keep_one" AFTER DELETE OR UPDATE OF "removed_at", "team_id", "user_id" ON "member_team_members" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "managing_team_keep_one"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "agents_managing_team_keep_one" AFTER UPDATE OF "managing_team_id" ON "agents" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "managing_team_keep_one"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "member_teams_keep_one" AFTER UPDATE OF "archived_at" ON "member_teams" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "managing_team_keep_one"();--> statement-breakpoint
-- The admin-row rule now holds only for agents of the holding team, whose
-- members are not their admins. The rest is as migration 0413 has it.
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
  PERFORM 1 FROM "agents" AS a
  JOIN "member_teams" AS t ON t."id" = a."managing_team_id"
  WHERE a."id" = OLD."agent_id" AND a."deleted_at" IS NULL
    AND t."holds_unassigned"
  FOR NO KEY UPDATE OF a;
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
$$;
