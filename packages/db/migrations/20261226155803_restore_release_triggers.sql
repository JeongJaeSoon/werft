-- Releases and activation events are insert-only again for every writer: the
-- exception 0415 made for deleting the Codex engine's rows goes, since
-- nothing sets werft.codex_purge any more. A row that is left could never be
-- deleted after this, so an installation that still has one stops here. The
-- drops just before this one are undone with it, but a migration ahead of
-- them may have been committed: once its operator has deleted the rows, the
-- next run goes on from there.
DO $$
DECLARE
  releases bigint;
  events bigint;
BEGIN
  SELECT count(*) INTO releases FROM "agent_releases"
    WHERE "runtime_spec"->'runtime'->>'kind' = 'codex_app_server';
  SELECT count(*) INTO events FROM "agent_activation_events" e
    WHERE EXISTS (
      SELECT 1 FROM "agent_releases" r
      WHERE r."id" IN (e."release_id", e."previous_release_id")
        AND r."runtime_spec"->'runtime'->>'kind' = 'codex_app_server'
    );
  IF releases > 0 OR events > 0 THEN
    RAISE EXCEPTION 'Codex rows are left: % in agent_releases, % in agent_activation_events. The table and rows this release deletes are still there; migrations before that may stay applied. Delete the Codex rows as the upgrade guide says under "Upgrading past v0.6.20", then upgrade again: it goes on from where it stopped',releases, events
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "agent_releases_approve_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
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
  RAISE EXCEPTION '% rows are insert-only', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
