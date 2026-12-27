-- The workspace's admin becomes its owner, and a team's lead its manager. A
-- plain member of a team that agents are on was their admin until now: they
-- are made that team's managers here, so nobody loses what they had. Every
-- server is stopped first; a server of the previous release that still runs
-- knows neither value and refuses what an admin may do.
--
-- To go back, run the SQL of the upgrade notes before the previous images
-- start. The previous release alone reads no owner as an admin, so nobody who
-- manages the workspace could sign in to manage it.
SET lock_timeout = '30s';--> statement-breakpoint
LOCK TABLE "users", "memberships", "invites", "agents", "member_teams", "member_team_members", "agent_admins", "agent_admin_teams" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- Which enabled people manage which agent now, by the previous release's
-- rule; compared with the new rule's answer below.
CREATE TEMP TABLE "agent_managers_before" ON COMMIT DROP AS
SELECT held."user_id", held."agent_id" FROM (
SELECT aa."user_id", aa."agent_id"
FROM "agent_admins" AS aa
UNION
SELECT mm."user_id", a."id"
FROM "agents" AS a
JOIN "member_teams" AS t ON t."id" = a."managing_team_id" AND t."archived_at" IS NULL
JOIN "member_team_members" AS mm ON mm."team_id" = t."id" AND mm."removed_at" IS NULL
WHERE NOT t."holds_unassigned" OR mm."role" = 'lead'
UNION
SELECT mm."user_id", at."agent_id"
FROM "agent_admin_teams" AS at
JOIN "member_teams" AS t ON t."id" = at."team_id" AND t."archived_at" IS NULL
JOIN "member_team_members" AS mm ON mm."team_id" = t."id" AND mm."removed_at" IS NULL
) AS held
JOIN "agents" AS a ON a."id" = held."agent_id"
JOIN "memberships" AS m ON m."workspace_id" = a."workspace_id" AND m."user_id" = held."user_id" AND m."disabled_at" IS NULL
JOIN "users" AS u ON u."id" = held."user_id" AND u."disabled_at" IS NULL;--> statement-breakpoint
DROP TRIGGER IF EXISTS "setup_link_epoch_on_membership_change" ON "memberships";--> statement-breakpoint
DROP TRIGGER IF EXISTS "setup_link_epoch_on_membership_delete" ON "memberships";--> statement-breakpoint
DROP TRIGGER IF EXISTS "memberships_keep_admin_update" ON "memberships";--> statement-breakpoint
DROP TRIGGER IF EXISTS "memberships_keep_admin_delete" ON "memberships";--> statement-breakpoint
DROP TRIGGER IF EXISTS "memberships_hold_new_admin" ON "memberships";--> statement-breakpoint
DROP TRIGGER IF EXISTS "memberships_keep_primary_owner_update" ON "memberships";--> statement-breakpoint
DROP TRIGGER IF EXISTS "memberships_keep_primary_owner_delete" ON "memberships";--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT IF EXISTS "memberships_role_check";--> statement-breakpoint
ALTER TABLE "invites" DROP CONSTRAINT IF EXISTS "invites_role_check";--> statement-breakpoint
ALTER TABLE "member_team_members" DROP CONSTRAINT IF EXISTS "member_team_members_role_check";--> statement-breakpoint
UPDATE "memberships" SET "role" = 'owner' WHERE "role" = 'admin';--> statement-breakpoint
UPDATE "invites" SET "role" = 'owner' WHERE "role" = 'admin';--> statement-breakpoint
-- A setup link was issued for the admin it would make; none survives.
DELETE FROM "setup_links";--> statement-breakpoint
-- The holding team of migration 0243 made only its leads the admins of the
-- agents it keeps, but everyone in it the admins of an agent it was added to:
-- those of them who are enabled are named on that agent themselves.
INSERT INTO "agent_admins" ("workspace_id", "agent_id", "user_id")
SELECT at."workspace_id", at."agent_id", mm."user_id"
FROM "agent_admin_teams" AS at
JOIN "member_teams" AS t ON t."id" = at."team_id" AND t."archived_at" IS NULL AND t."holds_unassigned"
JOIN "member_team_members" AS mm ON mm."team_id" = t."id" AND mm."removed_at" IS NULL AND mm."role" <> 'lead'
JOIN "memberships" AS m ON m."workspace_id" = at."workspace_id" AND m."user_id" = mm."user_id" AND m."disabled_at" IS NULL
JOIN "users" AS u ON u."id" = mm."user_id" AND u."disabled_at" IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "member_team_members" AS mm
SET "role" = 'manager'
FROM "member_teams" AS t
WHERE t."id" = mm."team_id" AND (NOT t."holds_unassigned" OR mm."role" = 'lead');--> statement-breakpoint
-- When it happened, for the console to tell the owners to pick who stays a
-- manager; where every team has one person there is nothing to pick.
UPDATE "workspaces" AS w
SET "settings" = w."settings" || jsonb_build_object('team_managers_made_at', now())
WHERE w."id" IN (
  SELECT t."workspace_id"
  FROM "member_teams" AS t
  JOIN "member_team_members" AS mm ON mm."team_id" = t."id" AND mm."removed_at" IS NULL
  WHERE t."archived_at" IS NULL AND NOT t."holds_unassigned"
  GROUP BY t."id"
  HAVING count(*) > 1
);--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_check" CHECK ("memberships"."role" IN ('owner', 'member'));--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_role_check" CHECK ("invites"."role" IN ('owner', 'member'));--> statement-breakpoint
ALTER TABLE "member_team_members" ADD CONSTRAINT "member_team_members_role_check" CHECK ("member_team_members"."role" IN ('manager','member'));--> statement-breakpoint
DO $$
DECLARE
  lost bigint;
BEGIN
  SELECT count(*) INTO lost FROM (
    SELECT "user_id", "agent_id" FROM "agent_managers_before"
    EXCEPT
    (SELECT aa."user_id", aa."agent_id"
    FROM "agent_admins" AS aa
    UNION
    SELECT mm."user_id", a."id"
    FROM "agents" AS a
    JOIN "member_teams" AS t ON t."id" = a."managing_team_id" AND t."archived_at" IS NULL
    JOIN "member_team_members" AS mm ON mm."team_id" = t."id" AND mm."removed_at" IS NULL AND mm."role" = 'manager'
    UNION
    SELECT mm."user_id", at."agent_id"
    FROM "agent_admin_teams" AS at
    JOIN "member_teams" AS t ON t."id" = at."team_id" AND t."archived_at" IS NULL
    JOIN "member_team_members" AS mm ON mm."team_id" = t."id" AND mm."removed_at" IS NULL AND mm."role" = 'manager')
  ) AS gone;
  IF lost > 0 THEN
    RAISE EXCEPTION '% people would no longer manage an agent they manage now; nothing was changed', lost;
  END IF;
END $$;--> statement-breakpoint
-- Bodies as migrations 0417 and 0671 have them, of the new value.
CREATE OR REPLACE FUNCTION "memberships_keep_admin"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  places uuid[];
  place uuid;
  account uuid;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    IF TG_OP = 'INSERT' THEN
      account := NEW."id";
    ELSE
      account := OLD."id";
    END IF;
    SELECT array_agg(DISTINCT m."workspace_id" ORDER BY m."workspace_id")
    INTO places
    FROM "memberships" AS m
    WHERE m."user_id" = account;
  ELSE
    places := ARRAY[OLD."workspace_id"];
  END IF;
  IF cardinality(places) > 0 AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a write that can take a live owner away runs under READ COMMITTED only'
      USING ERRCODE = 'invalid_transaction_state';
  END IF;
  FOREACH place IN ARRAY coalesce(places, '{}'::uuid[]) LOOP
    PERFORM pg_advisory_xact_lock(hashtext('memberships_keep_admin'), hashtext(place::text));
    IF account IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM "memberships" AS m
      WHERE m."workspace_id" = place
        AND m."user_id" = account
        AND m."role" = 'owner'
        AND m."disabled_at" IS NULL
    ) THEN
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM "workspaces" WHERE "id" = place) AND NOT EXISTS (
      SELECT 1
      FROM "memberships" AS m
      JOIN "users" AS u ON u."id" = m."user_id"
      WHERE m."workspace_id" = place
        AND m."role" = 'owner'
        AND m."disabled_at" IS NULL
        AND u."disabled_at" IS NULL
    ) THEN
      RAISE EXCEPTION 'workspace % would be left with no live owner', place
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "primary_owner_stays_admin"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  place uuid;
  account uuid;
BEGIN
  IF TG_TABLE_NAME = 'workspaces' THEN
    place := NEW."id";
  ELSIF TG_TABLE_NAME = 'memberships' THEN
    place := OLD."workspace_id";
  ELSE
    account := OLD."id";
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "workspaces" AS w
    WHERE (w."id" = place OR w."primary_owner_user_id" = account)
      AND w."primary_owner_user_id" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM "memberships" AS m
        JOIN "users" AS u ON u."id" = m."user_id"
        WHERE m."workspace_id" = w."id"
          AND m."user_id" = w."primary_owner_user_id"
          AND m."role" = 'owner'
          AND m."disabled_at" IS NULL
          AND u."disabled_at" IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'the primary owner would no longer be a live owner'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "setup_link_epoch_on_membership_change" AFTER UPDATE OF "role", "disabled_at" ON "memberships" FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."disabled_at" IS NULL AND (NEW."role" IS DISTINCT FROM 'owner' OR NEW."disabled_at" IS NOT NULL)) EXECUTE FUNCTION "setup_link_epoch_bump"();--> statement-breakpoint
CREATE TRIGGER "setup_link_epoch_on_membership_delete" AFTER DELETE ON "memberships" FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "setup_link_epoch_bump"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_admin_update" AFTER UPDATE OF "role", "disabled_at", "workspace_id", "user_id" ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."disabled_at" IS NULL AND (NEW."role" IS DISTINCT FROM 'owner' OR NEW."disabled_at" IS NOT NULL OR NEW."workspace_id" IS DISTINCT FROM OLD."workspace_id" OR NEW."user_id" IS DISTINCT FROM OLD."user_id")) EXECUTE FUNCTION "memberships_keep_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_admin_delete" AFTER DELETE ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "memberships_keep_admin"();--> statement-breakpoint
CREATE TRIGGER "memberships_hold_new_admin" AFTER INSERT OR UPDATE OF "role", "disabled_at", "user_id", "workspace_id" ON "memberships" FOR EACH ROW WHEN (NEW."role" = 'owner' AND NEW."disabled_at" IS NULL) EXECUTE FUNCTION "memberships_hold_new_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_primary_owner_update" AFTER UPDATE OF "role", "disabled_at", "workspace_id", "user_id" ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "primary_owner_stays_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_primary_owner_delete" AFTER DELETE ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "primary_owner_stays_admin"();--> statement-breakpoint
-- A team with people in it keeps one who manages it: an enabled person with
-- the manager's role. Checked at commit, on the changes someone chooses:
-- lowering a manager, taking them off the team. Disabling a person is never
-- refused, and a team left without a manager that way stays as it is; so do a
-- team everybody leaves, an archived one, and the holding team of 0243.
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
  WHERE "id" = OLD."team_id" AND "archived_at" IS NULL AND NOT "holds_unassigned"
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
CREATE CONSTRAINT TRIGGER "team_managers_keep_one" AFTER DELETE OR UPDATE OF "role", "removed_at", "team_id", "user_id" ON "member_team_members" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'manager' AND OLD."removed_at" IS NULL) EXECUTE FUNCTION "team_managers_keep_one"();--> statement-breakpoint
-- While passwords are closed the primary owner is the one who still signs in
-- with one, where they have one and it signs them in here (as 0277 picks).
UPDATE "login_settings" SET "emergency_admin_user_id" = first."primary_owner_user_id"
FROM (
  SELECT "id", "primary_owner_user_id" FROM "workspaces" ORDER BY "created_at", "id" LIMIT 1
) AS first
JOIN "users" AS u ON u."id" = first."primary_owner_user_id" AND u."password_hash" IS NOT NULL
JOIN "memberships" AS m ON m."workspace_id" = first."id" AND m."user_id" = u."id"
WHERE "login_settings"."password_login" = 'emergency_only'
  AND NOT EXISTS (
    SELECT 1 FROM "memberships" AS older
    WHERE older."user_id" = m."user_id" AND older."disabled_at" IS NULL
      AND (older."created_at", older."workspace_id") < (m."created_at", m."workspace_id")
  );--> statement-breakpoint
-- As when it moves on a running server: nobody else stays signed in by one.
UPDATE "web_sessions" AS s SET "revoked_at" = now()
FROM "login_settings" AS l
WHERE l."password_login" = 'emergency_only'
  AND s."user_id" <> l."emergency_admin_user_id"
  AND s."revoked_at" IS NULL
  AND (s."login_method_id" IS NULL OR s."login_method_id" IN (
    SELECT "id" FROM "login_methods" WHERE "kind" = 'password'
  ));--> statement-breakpoint
RESET lock_timeout;
