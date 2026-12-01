-- The owner role merges into admin: every owner row becomes an admin row, and
-- the role checks allow admin and member only. Locked first, so a running
-- replica's role write finishes before the update or waits for the commit.
LOCK TABLE "users", "memberships", "invites" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
UPDATE "memberships" SET "role" = 'admin' WHERE "role" = 'owner';--> statement-breakpoint
UPDATE "invites" SET "role" = 'admin' WHERE "role" = 'owner';--> statement-breakpoint
-- A setup link was issued for the owner it would make; none survives the merge.
DELETE FROM "setup_links";--> statement-breakpoint
ALTER TABLE "invites" DROP CONSTRAINT "invites_role_check";--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "memberships_role_check";--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_role_check" CHECK ("invites"."role" IN ('admin', 'member'));--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_check" CHECK ("memberships"."role" IN ('admin', 'member'));--> statement-breakpoint
-- A live admin that stops being one outdates every setup link issued before.
DROP TRIGGER "setup_link_epoch_on_membership_change" ON "memberships";--> statement-breakpoint
DROP TRIGGER "setup_link_epoch_on_membership_delete" ON "memberships";--> statement-breakpoint
CREATE TRIGGER "setup_link_epoch_on_membership_change" AFTER UPDATE OF "role", "disabled_at" ON "memberships" FOR EACH ROW WHEN (OLD."role" = 'admin' AND OLD."disabled_at" IS NULL AND (NEW."role" IS DISTINCT FROM 'admin' OR NEW."disabled_at" IS NOT NULL)) EXECUTE FUNCTION "setup_link_epoch_bump"();--> statement-breakpoint
CREATE TRIGGER "setup_link_epoch_on_membership_delete" AFTER DELETE ON "memberships" FOR EACH ROW WHEN (OLD."role" = 'admin' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "setup_link_epoch_bump"();--> statement-breakpoint
-- Every workspace keeps a live admin: an enabled admin membership of an
-- account that is not suspended. Checked at commit, so a transaction may swap
-- admins; only a write that takes a live admin away fires it, so the first
-- admin (bootstrap, recovery) is never refused. One advisory lock per
-- workspace, taken before the count: two transactions turning off its last
-- two admins queue, and under READ COMMITTED the second counts after the
-- first one's commit; under any other isolation the count would read the
-- transaction's own snapshot, so such a write is refused there. A suspension
-- locks every workspace the account belongs to, in id order: one where it is
-- a member may be making it an admin in a transaction not yet committed. It
-- counts only where, read after the lock, the account is an enabled admin, so
-- a workspace that had no live admin already does not stop it. A workspace
-- deleted in the same transaction has nobody left to manage, so it is not
-- counted.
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
    RAISE EXCEPTION 'a write that can take a live admin away runs under READ COMMITTED only'
      USING ERRCODE = 'invalid_transaction_state';
  END IF;
  FOREACH place IN ARRAY coalesce(places, '{}'::uuid[]) LOOP
    PERFORM pg_advisory_xact_lock(hashtext('memberships_keep_admin'), hashtext(place::text));
    IF account IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM "memberships" AS m
      WHERE m."workspace_id" = place
        AND m."user_id" = account
        AND m."role" = 'admin'
        AND m."disabled_at" IS NULL
    ) THEN
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM "workspaces" WHERE "id" = place) AND NOT EXISTS (
      SELECT 1
      FROM "memberships" AS m
      JOIN "users" AS u ON u."id" = m."user_id"
      WHERE m."workspace_id" = place
        AND m."role" = 'admin'
        AND m."disabled_at" IS NULL
        AND u."disabled_at" IS NULL
    ) THEN
      RAISE EXCEPTION 'workspace % would be left with no live admin', place
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_admin_update" AFTER UPDATE OF "role", "disabled_at", "workspace_id", "user_id" ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'admin' AND OLD."disabled_at" IS NULL AND (NEW."role" IS DISTINCT FROM 'admin' OR NEW."disabled_at" IS NOT NULL OR NEW."workspace_id" IS DISTINCT FROM OLD."workspace_id" OR NEW."user_id" IS DISTINCT FROM OLD."user_id")) EXECUTE FUNCTION "memberships_keep_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_keep_admin_delete" AFTER DELETE ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."role" = 'admin' AND OLD."disabled_at" IS NULL) EXECUTE FUNCTION "memberships_keep_admin"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "users_keep_admin" AFTER UPDATE OF "disabled_at" ON "users" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."disabled_at" IS NULL AND NEW."disabled_at" IS NOT NULL) EXECUTE FUNCTION "memberships_keep_admin"();--> statement-breakpoint
-- An account row deleted and inserted again suspended, in one statement, is a
-- suspension too.
CREATE CONSTRAINT TRIGGER "users_keep_admin_insert" AFTER INSERT ON "users" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."disabled_at" IS NOT NULL) EXECUTE FUNCTION "memberships_keep_admin"();--> statement-breakpoint
-- A suspension does not see an admin row another transaction has just made
-- live for the account (inserted, promoted, enabled, or moved to it), so that
-- transaction holds the account row until it commits and the suspension waits
-- to see the row.
CREATE OR REPLACE FUNCTION "memberships_hold_new_admin"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = NEW."user_id" FOR SHARE;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "memberships_hold_new_admin" AFTER INSERT OR UPDATE OF "role", "disabled_at", "user_id", "workspace_id" ON "memberships" FOR EACH ROW WHEN (NEW."role" = 'admin' AND NEW."disabled_at" IS NULL) EXECUTE FUNCTION "memberships_hold_new_admin"();
