-- Every team is one kind of team: no rule below reads "holds_unassigned" any
-- more. The column stays as it is, for the previous release reads it; to go
-- back, run the SQL of the upgrade notes before the previous images start.
SET lock_timeout = '30s';--> statement-breakpoint
LOCK TABLE "users", "memberships", "agents", "member_teams", "member_team_members", "agent_admins", "agent_admin_teams" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- A team that agents may be managed by has an enabled manager. Where that
-- team has none, the workspace's primary owner, who is always enabled, manages
-- it from here on, and the audit log says so; a workspace with no primary
-- owner is left as it is, for an owner to name one.
WITH unmanaged AS (
  SELECT t."id", t."workspace_id", t."name", w."primary_owner_user_id" AS "user_id"
  FROM "member_teams" AS t
  JOIN "workspaces" AS w ON w."id" = t."workspace_id" AND w."primary_owner_user_id" IS NOT NULL
  WHERE t."holds_unassigned" AND t."archived_at" IS NULL AND NOT EXISTS (
    SELECT 1 FROM "member_team_members" AS mm
    JOIN "memberships" AS m ON m."workspace_id" = mm."workspace_id" AND m."user_id" = mm."user_id" AND m."disabled_at" IS NULL
    JOIN "users" AS u ON u."id" = mm."user_id" AND u."disabled_at" IS NULL
    WHERE mm."team_id" = t."id" AND mm."removed_at" IS NULL AND mm."role" = 'manager'
  )
), raised AS (
  UPDATE "member_team_members" AS mm SET "role" = 'manager'
  FROM unmanaged AS t
  WHERE mm."team_id" = t."id" AND mm."user_id" = t."user_id" AND mm."removed_at" IS NULL
  RETURNING mm."team_id"
), added AS (
  INSERT INTO "member_team_members" ("id", "workspace_id", "team_id", "user_id", "role")
  SELECT gen_random_uuid(), t."workspace_id", t."id", t."user_id", 'manager'
  FROM unmanaged AS t
  WHERE NOT EXISTS (
    SELECT 1 FROM "member_team_members" AS mm
    WHERE mm."team_id" = t."id" AND mm."user_id" = t."user_id" AND mm."removed_at" IS NULL
  )
), revised AS (
  UPDATE "member_teams" AS mt SET "revision" = mt."revision" + 1
  FROM unmanaged AS t
  WHERE mt."id" = t."id"
)
INSERT INTO "receipts" ("id", "owner_id", "operation", "target_ref", "status", "result")
SELECT gen_random_uuid(), t."workspace_id"::text,
  CASE WHEN r."team_id" IS NULL THEN 'add_team_member' ELSE 'set_team_member_role' END,
  jsonb_build_object('user_id', t."user_id", 'workspace_id', t."workspace_id"),
  'succeeded',
  jsonb_build_object('team_id', t."id", 'team_name', t."name", 'reason_code', 'team_without_manager')
    || CASE WHEN r."team_id" IS NULL THEN jsonb_build_object('role', 'manager')
       ELSE jsonb_build_object('from', 'member', 'to', 'manager') END
FROM unmanaged AS t
LEFT JOIN raised AS r ON r."team_id" = t."id";--> statement-breakpoint
-- An agent's managing team keeps its managers, so the agent's own may all go.
DROP TRIGGER IF EXISTS "agent_admins_keep_one" ON "agent_admins";--> statement-breakpoint
DROP TRIGGER IF EXISTS "agent_admin_teams_keep_one" ON "agent_admin_teams";--> statement-breakpoint
DROP FUNCTION IF EXISTS "agent_admins_keep_one"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agent_team_periods_follow"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed_at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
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
  UPDATE "public"."agent_team_periods" SET "ended_at" = changed_at
  WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
  INSERT INTO "public"."agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at")
  VALUES (NEW."id", NEW."workspace_id", NEW."managing_team_id", changed_at);
  RETURN NULL;
END;
$$;--> statement-breakpoint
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
-- As migration workspace_owner_team_manager has it, of every team.
CREATE OR REPLACE FUNCTION "team_managers_keep_one"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."role" = 'manager' AND NEW."removed_at" IS NULL
      AND NEW."team_id" = OLD."team_id" AND NEW."user_id" = OLD."user_id" THEN
      RETURN NULL;
    END IF;
  END IF;
  -- One already disabled managed nothing.
  IF NOT EXISTS (
    SELECT 1 FROM "public"."memberships" AS m
    JOIN "public"."users" AS u ON u."id" = m."user_id"
    WHERE m."workspace_id" = OLD."workspace_id" AND m."user_id" = OLD."user_id"
      AND m."disabled_at" IS NULL AND u."disabled_at" IS NULL
  ) THEN
    RETURN NULL;
  END IF;
  -- Locked before the members are read: two managers lowering each other
  -- queue here, and the second reads the first one's commit.
  PERFORM 1 FROM "public"."member_teams"
  WHERE "id" = OLD."team_id" AND "archived_at" IS NULL
  FOR NO KEY UPDATE;
  IF FOUND AND (
    SELECT count(*) > 0 AND NOT bool_or(mm."role" = 'manager')
    FROM "public"."member_team_members" AS mm
    JOIN "public"."memberships" AS m
      ON m."workspace_id" = mm."workspace_id" AND m."user_id" = mm."user_id"
    JOIN "public"."users" AS u ON u."id" = mm."user_id"
    WHERE mm."team_id" = OLD."team_id" AND mm."removed_at" IS NULL
      AND m."disabled_at" IS NULL AND u."disabled_at" IS NULL
  ) THEN
    RAISE EXCEPTION 'team % would be left with no manager', OLD."team_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
RESET lock_timeout;
