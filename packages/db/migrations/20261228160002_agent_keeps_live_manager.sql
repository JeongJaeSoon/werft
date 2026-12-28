-- An agent of the holding team keeps someone who is there to manage it: taking
-- off the last enabled person, or the last team with an enabled manager, is
-- refused also where the rows left name only people who are disabled. The rest
-- is as migration 0422 has it.
CREATE OR REPLACE FUNCTION "agent_admins_keep_one"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was_live boolean;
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
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'agent_admin_teams' THEN
    was_live := EXISTS (
      SELECT 1 FROM "public"."member_teams" AS t
      JOIN "public"."member_team_members" AS mm ON mm."team_id" = t."id"
      JOIN "public"."memberships" AS m
        ON m."workspace_id" = mm."workspace_id" AND m."user_id" = mm."user_id"
      JOIN "public"."users" AS u ON u."id" = mm."user_id"
      WHERE t."id" = OLD."team_id" AND t."archived_at" IS NULL
        AND mm."role" = 'manager' AND mm."removed_at" IS NULL
        AND m."disabled_at" IS NULL AND u."disabled_at" IS NULL
    );
  ELSE
    was_live := EXISTS (
      SELECT 1 FROM "public"."memberships" AS m
      JOIN "public"."users" AS u ON u."id" = m."user_id"
      WHERE m."workspace_id" = OLD."workspace_id" AND m."user_id" = OLD."user_id"
        AND m."disabled_at" IS NULL AND u."disabled_at" IS NULL
    );
  END IF;
  IF (NOT EXISTS (
    SELECT 1 FROM "agent_admins" WHERE "agent_id" = OLD."agent_id"
  ) AND NOT EXISTS (
    SELECT 1 FROM "agent_admin_teams" WHERE "agent_id" = OLD."agent_id"
  )) OR (was_live AND NOT EXISTS (
    SELECT 1 FROM (
      SELECT aa."user_id" FROM "public"."agent_admins" AS aa
      WHERE aa."agent_id" = OLD."agent_id"
      UNION ALL
      SELECT mm."user_id" FROM "public"."member_team_members" AS mm
      JOIN "public"."member_teams" AS t
        ON t."id" = mm."team_id" AND t."archived_at" IS NULL
      WHERE mm."role" = 'manager' AND mm."removed_at" IS NULL
        AND (t."id" IN (
          SELECT at."team_id" FROM "public"."agent_admin_teams" AS at
          WHERE at."agent_id" = OLD."agent_id"
        ) OR t."id" = (
          SELECT a."managing_team_id" FROM "public"."agents" AS a
          WHERE a."id" = OLD."agent_id"
        ))
    ) AS held
    JOIN "public"."memberships" AS m
      ON m."workspace_id" = OLD."workspace_id" AND m."user_id" = held."user_id"
    JOIN "public"."users" AS u ON u."id" = held."user_id"
    WHERE m."disabled_at" IS NULL AND u."disabled_at" IS NULL
  )) THEN
    RAISE EXCEPTION 'agent % would be left with no admin', OLD."agent_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;
