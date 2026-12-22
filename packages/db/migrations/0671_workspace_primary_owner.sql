-- Every workspace names one primary owner: a live admin, the only one who
-- reads others' conversations for audit. The previous release reads none of
-- this, so it runs on the migrated database; it cannot disable, demote or
-- suspend the primary owner. Adding the foreign key and the triggers waits for
-- locks on users, memberships and workspaces; past 30 s the wait ends and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "primary_owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_primary_owner_user_id_users_id_fk" FOREIGN KEY ("primary_owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- So a running replica cannot turn off the admin picked below before it commits.
LOCK TABLE "users", "memberships" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- The start value: the account the last bootstrap or recovery made, while it
-- is still a live admin, else the oldest live admin, else nobody (the next
-- recovery fills it). The receipt records who was picked.
WITH "picked" AS (
	UPDATE "workspaces" AS w
	SET "primary_owner_user_id" = (
		SELECT m."user_id"
		FROM "memberships" AS m
		JOIN "users" AS u ON u."id" = m."user_id"
		WHERE m."workspace_id" = w."id"
			AND m."role" = 'admin'
			AND m."disabled_at" IS NULL
			AND u."disabled_at" IS NULL
		ORDER BY (
			m."user_id"::text = (
				SELECT r."result" ->> 'user_id'
				FROM "receipts" AS r
				WHERE r."owner_id" = w."id"::text
					AND r."operation" IN ('bootstrap_admin', 'bootstrap_owner', 'recover_admin', 'recover_owner')
				ORDER BY r."created_at" DESC, r."id" DESC
				LIMIT 1
			)
		) DESC NULLS LAST, m."created_at", m."user_id"
		LIMIT 1
	)
	RETURNING w."id", w."primary_owner_user_id"
)
INSERT INTO "receipts" ("id", "owner_id", "operation", "target_ref", "status", "result")
SELECT
	gen_random_uuid(),
	"id"::text,
	'set_primary_owner',
	jsonb_build_object('resource', jsonb_build_object('kind', 'workspace', 'id', "id"), 'workspace_id', "id"),
	'succeeded',
	jsonb_build_object('user_id', "primary_owner_user_id", 'via', 'upgrade')
FROM "picked"
WHERE "primary_owner_user_id" IS NOT NULL;--> statement-breakpoint
-- Naming someone holds their account and membership rows until commit, so a
-- disable, demotion or suspension at the same time either waits and then sees
-- the name, or is seen by the check below.
CREATE FUNCTION "workspaces_hold_primary_owner"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = NEW."primary_owner_user_id" FOR SHARE;
  PERFORM 1 FROM "memberships" WHERE "workspace_id" = NEW."id" AND "user_id" = NEW."primary_owner_user_id" FOR SHARE;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "workspaces_hold_primary_owner" AFTER INSERT OR UPDATE OF "primary_owner_user_id" ON "workspaces" FOR EACH ROW WHEN (NEW."primary_owner_user_id" IS NOT NULL) EXECUTE FUNCTION "workspaces_hold_primary_owner"();--> statement-breakpoint
-- Checked at commit, so one transaction may move the name and then demote.
CREATE FUNCTION "primary_owner_stays_admin"() RETURNS trigger LANGUAGE plpgsql AS $$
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
          AND m."role" = 'admin'
          AND m."disabled_at" IS NULL
          AND u."disabled_at" IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'the primary owner would no longer be a live admin'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "workspaces_primary_owner_is_admin" AFTER INSERT OR UPDATE OF "primary_owner_user_id" ON "workspaces" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."primary_owner_user_id" IS NOT NULL) EXECUTE FUNCTION "primary_owner_stays_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_primary_owner_update" AFTER UPDATE OF "role", "disabled_at", "workspace_id", "user_id" ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'admin' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "primary_owner_stays_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_primary_owner_delete" AFTER DELETE ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'admin' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "primary_owner_stays_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "users_keep_primary_owner" AFTER UPDATE OF "disabled_at" ON "users" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."disabled_at" IS NULL AND NEW."disabled_at" IS NOT NULL) EXECUTE FUNCTION "primary_owner_stays_admin"();--> statement-breakpoint
RESET lock_timeout;