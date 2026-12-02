-- A skill is on or off for an agent: the optional mode, which only a session
-- that turned it on got (never one started from Slack), is gone. An agent's
-- optional attachment becomes required, so its sessions take the skill as
-- that agent's web sessions could. A workspace's optional attachment is
-- deleted rather than made required, which would put it in every agent's
-- every session; the notice names each one, and a manager attaches it again
-- (required in the workspace for every agent, or on the agents that use it).
-- Receipts stay. A host from before that writes optional fails on the CHECK.
DO $$
DECLARE
  moved integer;
  removed text;
BEGIN
  UPDATE "extension_attachments"
    SET "mode" = 'required'
    WHERE "scope" = 'agent' AND "mode" = 'optional';
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved > 0 THEN
    RAISE NOTICE '0429: % agent skill attachments moved from optional to required', moved;
  END IF;
  WITH gone AS (
    DELETE FROM "extension_attachments"
      WHERE "scope" = 'workspace' AND "mode" = 'optional'
      RETURNING "workspace_id", "name"
  )
  SELECT string_agg("workspace_id"::text || ' ' || "name", ', ' ORDER BY "workspace_id", "name")
    INTO removed FROM gone;
  IF removed IS NOT NULL THEN
    RAISE NOTICE '0429: workspace optional skill attachments removed (workspace name): %', removed;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "extension_attachments" DROP CONSTRAINT "extension_attachments_mode_check";--> statement-breakpoint
ALTER TABLE "extension_attachments" ADD CONSTRAINT "extension_attachments_mode_check" CHECK ("extension_attachments"."mode" IN ('required', 'forbidden'));
