-- The workspace's own Slack app (kind 'link') signs people in and sends
-- notices; no agent may speak through it. The previous release never installs
-- that app, so it never meets this trigger. Adding it waits for a lock on
-- agent_identities; past 30 s the wait ends and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agent_identities_refuse_system_app"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "slack_installations" AS i
    JOIN "slack_apps" AS a ON a."app_id" = i."app_id"
    WHERE i."id" = NEW."installation_id" AND a."kind" = 'link'
  ) THEN
    RAISE EXCEPTION 'the workspace''s own Slack app cannot be an agent''s'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "agent_identities_refuse_system_app" BEFORE INSERT OR UPDATE OF "installation_id" ON "agent_identities" FOR EACH ROW EXECUTE FUNCTION "agent_identities_refuse_system_app"();--> statement-breakpoint
RESET lock_timeout;
