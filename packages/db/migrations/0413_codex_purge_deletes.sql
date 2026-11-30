-- The Codex engine is gone, and so are the rows it left: its releases and
-- the activation events naming them. Both tables stay insert-only for every
-- writer but the purge pass, which sets werft.codex_purge for its own
-- transaction only. Even then a DELETE goes through only for a row that is
-- itself a Codex release, or an event naming one; the engine is read from
-- the stored row, never from the caller. UPDATE is as before. An image from
-- before never sets the setting, so nothing changes for it.
CREATE OR REPLACE FUNCTION "agent_releases_approve_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('werft.codex_purge', true) = 'on'
     AND (OLD."runtime_spec"->'runtime'->>'kind' = 'codex_app_server'
       OR OLD."runtime_spec"->'connection'->>'kind' = 'openai_responses') THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."approved_by" IS NULL
     AND (to_jsonb(NEW) - 'approved_by' - 'approved_at')
       = (to_jsonb(OLD) - 'approved_by' - 'approved_at') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."runtime_spec" IS NULL
     AND (to_jsonb(NEW) - 'runtime_spec' - 'spec_source' - 'spec_source_digest' - 'spec_digest')
       = (to_jsonb(OLD) - 'runtime_spec' - 'spec_source' - 'spec_source_digest' - 'spec_digest') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'agent_releases rows are insert-only apart from their first approval and their first spec'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agents_reject_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Nested: an agent_versions row has no release columns to read.
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'agent_activation_events'
     AND current_setting('werft.codex_purge', true) = 'on' THEN
    IF EXISTS (
      SELECT 1 FROM "agent_releases" r
      WHERE r."id" IN (OLD."release_id", OLD."previous_release_id")
        AND (r."runtime_spec"->'runtime'->>'kind' = 'codex_app_server'
          OR r."runtime_spec"->'connection'->>'kind' = 'openai_responses')
    ) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION '% rows are insert-only', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
