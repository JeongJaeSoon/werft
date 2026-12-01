-- An agent is made with its first admin, a person (agent_admins) or a team
-- (agent_admin_teams), in the same transaction. Checked at commit, so the
-- agent row may come first. Tables are named in their schema, so a temporary
-- table of the same name does not stand in for them.
CREATE OR REPLACE FUNCTION "agents_start_with_admin"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."agents" WHERE "id" = NEW."id" AND "deleted_at" IS NULL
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
CREATE CONSTRAINT TRIGGER "agents_start_with_admin" AFTER INSERT ON "agents" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "agents_start_with_admin"();
