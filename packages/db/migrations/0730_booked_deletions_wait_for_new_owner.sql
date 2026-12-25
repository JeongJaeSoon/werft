-- Whoever is named the primary owner, by a transfer or by the operator, has a
-- day at least to call off a deletion that was booked before them.
CREATE FUNCTION "workspaces_put_off_deletions"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "hidden_conversations" SET "delete_after" = now() + interval '1 day'
  WHERE "workspace_id" = NEW."id" AND "state" = 'delete_scheduled'
    AND "delete_after" < now() + interval '1 day';
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "workspaces_put_off_deletions" AFTER UPDATE OF "primary_owner_user_id" ON "workspaces" FOR EACH ROW WHEN (OLD."primary_owner_user_id" IS DISTINCT FROM NEW."primary_owner_user_id") EXECUTE FUNCTION "workspaces_put_off_deletions"();
