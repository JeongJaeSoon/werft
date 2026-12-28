-- Builds in an empty database what the migrations up to v0.6.21 built, which
-- baseline.json lists: the dump of a database they made, with its first rows.
-- Ten conditions are put as those migrations put them (BETWEEN, a row IS
-- DISTINCT FROM): what a dump writes for them reads back as another nesting.
-- A function may name a table that comes after it.
SET LOCAL check_function_bodies = false;--> statement-breakpoint
CREATE SCHEMA werft_private;--> statement-breakpoint
CREATE TYPE public.admission_state AS ENUM (
    'active',
    'pausing',
    'paused',
    'resuming',
    'stopping',
    'stopped',
    'recovery_required',
    'closing',
    'closed'
);--> statement-breakpoint
CREATE TYPE public.receipt_status AS ENUM (
    'accepted',
    'succeeded',
    'failed',
    'unknown'
);--> statement-breakpoint
CREATE TYPE public.session_status AS ENUM (
    'queued',
    'running',
    'needs_input',
    'idle',
    'failed',
    'stopped'
);--> statement-breakpoint
CREATE FUNCTION public.agent_admins_keep_one() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."agent_id" = OLD."agent_id" THEN
      RETURN NULL;
    END IF;
  END IF;
  -- Only a delete rides on its team's archive, and only one made in this
  -- transaction: the archive stamps now(), the transaction's start. A row
  -- moved to another agent is checked. Nested: OLD of agent_admins has no
  -- team_id to read.
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'agent_admin_teams' THEN
    IF EXISTS (
      SELECT 1 FROM "member_teams"
      WHERE "id" = OLD."team_id" AND "archived_at" = now()
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  -- Locked before the rows are read: two transactions taking the agent's last
  -- two rows queue here, and the second reads the first one's commit.
  PERFORM 1 FROM "agents" AS a
  JOIN "member_teams" AS t ON t."id" = a."managing_team_id"
  WHERE a."id" = OLD."agent_id" AND a."deleted_at" IS NULL
    AND t."holds_unassigned"
  FOR NO KEY UPDATE OF a;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM "agent_admins" WHERE "agent_id" = OLD."agent_id"
  ) AND NOT EXISTS (
    SELECT 1 FROM "agent_admin_teams" WHERE "agent_id" = OLD."agent_id"
  ) THEN
    RAISE EXCEPTION 'agent % would be left with no admin', OLD."agent_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.agent_identities_refuse_system_app() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
CREATE FUNCTION public.agent_releases_approve_once() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
CREATE FUNCTION public.agent_team_periods_follow() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
  IF EXISTS (
    SELECT 1 FROM "public"."member_teams"
    WHERE "id" = OLD."managing_team_id" AND "holds_unassigned"
  ) THEN
    UPDATE "public"."agent_team_periods" SET "team_id" = NEW."managing_team_id"
    WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
    RETURN NULL;
  END IF;
  UPDATE "public"."agent_team_periods" SET "ended_at" = changed_at
  WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
  INSERT INTO "public"."agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at")
  VALUES (NEW."id", NEW."workspace_id", NEW."managing_team_id", changed_at);
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.agent_workspace_mcp_receipt_word() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  agent_ref uuid;
  before_ids text[];
  after_ids text[];
BEGIN
  IF jsonb_typeof(NEW."result" -> 'before') IS DISTINCT FROM 'array'
    OR jsonb_typeof(NEW."result" -> 'after') IS DISTINCT FROM 'array'
    OR coalesce(NEW."result" ->> 'agent_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  agent_ref := (NEW."result" ->> 'agent_id')::uuid;
  SELECT coalesce(array_agg(e ->> 'id'), '{}') INTO before_ids
  FROM jsonb_array_elements(NEW."result" -> 'before') AS e;
  SELECT coalesce(array_agg(e ->> 'id'), '{}') INTO after_ids
  FROM jsonb_array_elements(NEW."result" -> 'after') AS e;
  INSERT INTO "agent_workspace_mcp_servers_off" ("agent_id", "workspace_id", "server_id")
  SELECT a."id", a."workspace_id", s."id"
  FROM "agents" a
  JOIN "workspace_mcp_servers" s ON s."workspace_id" = a."workspace_id"
  WHERE a."id" = agent_ref
    AND s."deleted_at" IS NULL
    AND s."id"::text = ANY (before_ids)
    AND NOT s."id"::text = ANY (after_ids)
  ON CONFLICT DO NOTHING;
  DELETE FROM "agent_workspace_mcp_servers_off"
  WHERE "agent_id" = agent_ref
    AND "server_id"::text = ANY (after_ids)
    AND NOT "server_id"::text = ANY (before_ids);
  RETURN NULL;
END;
$_$;--> statement-breakpoint
CREATE FUNCTION public.agents_reject_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION '% rows are insert-only', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END $$;--> statement-breakpoint
CREATE FUNCTION public.agents_start_with_admin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
CREATE FUNCTION public.assert_checkpoint_restore_verified(retained text[]) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  unchecked bigint;
  failed bigint;
BEGIN
  IF retained IS NULL OR cardinality(retained) = 0 THEN
    RAISE EXCEPTION 'checkpoint restore gate needs the content ids of the worker images that stay'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Held to the end of the calling transaction, so no checkpoint can commit
  -- between this read and the delete that follows it.
  LOCK TABLE checkpoints IN SHARE ROW EXCLUSIVE MODE;
  SELECT count(*) FILTER (WHERE seen.checked = 0),
         count(*) FILTER (WHERE seen.checked > 0 AND seen.passed = 0)
    INTO unchecked, failed
    FROM checkpoints c
    CROSS JOIN LATERAL (
      SELECT count(*) AS checked,
             count(*) FILTER (WHERE latest.outcome = 'ok') AS passed
        FROM (
          SELECT DISTINCT ON (k.image_digest) k.image_digest, k.outcome
            FROM checkpoint_restore_check k
           WHERE k.session_id = c.session_id
             AND k.revision = c.revision
             AND k.manifest_sha256 = c.manifest_sha256
             AND k.image_digest = ANY (retained)
           ORDER BY k.image_digest, k.checked_at DESC, k.id DESC
        ) latest
    ) seen
   WHERE c.collected_at IS NULL;
  IF unchecked > 0 OR failed > 0 THEN
    RAISE EXCEPTION 'checkpoint restore not verified: % checkpoint(s) without a check, % with a failed one; run verify-restore --image <retained worker image> --record', unchecked, failed
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.audit_export_backlog(p_table_name text, p_max_rows integer) RETURNS TABLE(marked integer, done boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE
  progress record;
  dated text;
  workspace text;
  page_read integer;
  page_marked integer;
  page_last uuid;
BEGIN
  IF p_table_name IS NULL OR p_table_name NOT IN ('receipts', 'authz_decisions', 'tool_call_audits', 'egress_denials', 'egress_accesses', 'launch_plans', 'inbound_events') THEN
    RAISE EXCEPTION 'audit_export_backlog: % is no audited table', p_table_name;
  END IF;
  IF p_max_rows IS NULL OR p_max_rows < 1 THEN
    RAISE EXCEPTION 'audit_export_backlog: % rows is no page', p_max_rows;
  END IF;
  SELECT b."through_at", b."after_id", b."done_at" INTO progress
    FROM "public"."audit_export_backfills" b
    WHERE b."table_name" = p_table_name
    FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, false;
    RETURN;
  END IF;
  IF progress."done_at" IS NOT NULL THEN
    RETURN QUERY SELECT 0, true;
    RETURN;
  END IF;
  dated := CASE p_table_name
    WHEN 'authz_decisions' THEN 'at'
    WHEN 'tool_call_audits' THEN 'at'
    WHEN 'egress_accesses' THEN 'first_allowed_at'
    WHEN 'inbound_events' THEN 'received_at'
    ELSE 'created_at' END;
  workspace := CASE p_table_name
    WHEN 'receipts' THEN 'CASE WHEN t."owner_id" ~ ''^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'' THEN t."owner_id"::uuid END'
    WHEN 'egress_denials' THEN '(SELECT s."workspace_id" FROM "public"."sessions" s WHERE s."id" = t."session_id")'
    ELSE 't."workspace_id"' END;
  EXECUTE format(
    'WITH page AS (
       SELECT t."id", %2$s AS "workspace_id" FROM "public".%1$I t
       WHERE t.%3$I <= $1 AND ($2 IS NULL OR t."id" > $2)
       ORDER BY t."id" LIMIT $3
     ), added AS (
       INSERT INTO "public"."audit_export_marks" ("table_name", "row_id", "workspace_id", "version")
       SELECT $4, page."id", page."workspace_id", nextval(''public.audit_export_version_seq'') FROM page
       ON CONFLICT ("table_name", "row_id") DO NOTHING
       RETURNING 1
     )
     SELECT (SELECT count(*)::int FROM page), (SELECT count(*)::int FROM added),
       (SELECT page."id" FROM page ORDER BY page."id" DESC LIMIT 1)',
    p_table_name, workspace, dated)
    INTO page_read, page_marked, page_last
    USING progress."through_at", progress."after_id", p_max_rows, p_table_name;
  UPDATE "public"."audit_export_backfills"
    SET "after_id" = coalesce(page_last, "after_id"),
      "done_at" = CASE WHEN page_read < p_max_rows THEN statement_timestamp() END
    WHERE "table_name" = p_table_name;
  RETURN QUERY SELECT page_marked, page_read < p_max_rows;
END
$_$;--> statement-breakpoint
CREATE FUNCTION public.audit_export_confirm(p_bundle text, p_proof text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
  bundle jsonb;
  taken integer;
BEGIN
  IF ("werft_private"."audit_export_proof"('confirm', p_bundle) = p_proof) IS NOT TRUE THEN
    RAISE EXCEPTION 'audit_export_confirm: the proof is not of this database''s key'
      USING ERRCODE = 'WX001';
  END IF;
  bundle := p_bundle::jsonb;
  WITH recorded AS (
    INSERT INTO "public"."audit_export_bundles" ("object_key", "version_id", "sha256", "table_name", "workspace_id", "row_count", "first_at", "last_at")
    VALUES (bundle->>'object_key', bundle->>'version_id', bundle->>'sha256', bundle->>'table', (bundle->>'workspace_id')::uuid, jsonb_array_length(bundle->'rows'), (bundle->>'first_at')::timestamptz, (bundle->>'last_at')::timestamptz)
    ON CONFLICT ("object_key") DO NOTHING
    RETURNING "table_name"
  ), cleared AS (
    DELETE FROM "public"."audit_export_marks" m
    USING recorded b, jsonb_to_recordset(bundle->'rows') AS r("id" uuid, "version" bigint)
    WHERE m."table_name" = b."table_name" AND m."row_id" = r."id" AND m."version" = r."version"
    RETURNING 1
  )
  SELECT CASE WHEN EXISTS (SELECT 1 FROM recorded) THEN (SELECT count(*)::int FROM cleared) END INTO taken;
  RETURN taken;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.audit_export_key_matches(p_text text, p_proof text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  SELECT coalesce("werft_private"."audit_export_proof"('match', p_text) = p_proof, false)
$$;--> statement-breakpoint
CREATE FUNCTION public.audit_export_mark() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE
  workspace uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "public"."audit_export_start") THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "public"."audit_export_marks"
      WHERE "table_name" = TG_TABLE_NAME AND "row_id" = OLD."id";
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'receipts' THEN
    IF NEW."owner_id" ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      workspace := NEW."owner_id"::uuid;
    END IF;
  ELSIF TG_TABLE_NAME = 'egress_denials' THEN
    SELECT s."workspace_id" INTO workspace
      FROM "public"."sessions" s WHERE s."id" = NEW."session_id";
  ELSE
    workspace := NEW."workspace_id";
  END IF;
  INSERT INTO "public"."audit_export_marks" ("table_name", "row_id", "workspace_id", "version")
    VALUES (TG_TABLE_NAME, NEW."id", workspace, nextval('public.audit_export_version_seq'))
    ON CONFLICT ("table_name", "row_id") DO UPDATE
      SET "version" = EXCLUDED."version", "workspace_id" = EXCLUDED."workspace_id";
  RETURN NULL;
END
$_$;--> statement-breakpoint
CREATE FUNCTION public.audit_export_start(p_table_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    SET lock_timeout TO '200ms'
    AS $$
DECLARE
  app_clock_margin CONSTANT interval := interval '5 minutes';
BEGIN
  IF p_table_name IS NULL OR p_table_name NOT IN ('receipts', 'authz_decisions', 'tool_call_audits', 'egress_denials', 'egress_accesses', 'launch_plans', 'inbound_events') THEN
    RAISE EXCEPTION 'audit_export_start: % is no audited table', p_table_name;
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."audit_export_start")
    AND EXISTS (SELECT 1 FROM "public"."audit_export_backfills" WHERE "table_name" = p_table_name) THEN
    RETURN;
  END IF;
  INSERT INTO "public"."audit_export_start" ("id", "started_at")
    VALUES (true, statement_timestamp())
    ON CONFLICT ("id") DO NOTHING;
  EXECUTE format('LOCK TABLE public.%I IN SHARE MODE', p_table_name);
  INSERT INTO "public"."audit_export_backfills" ("table_name", "through_at")
    VALUES (p_table_name, clock_timestamp() + app_clock_margin)
    ON CONFLICT ("table_name") DO NOTHING;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.authz_decision_repeats_audit_export_mark() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
  workspace uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "public"."audit_export_start") THEN
    RETURN NULL;
  END IF;
  SELECT d."workspace_id" INTO workspace
    FROM "public"."authz_decisions" d WHERE d."id" = NEW."decision_id";
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO "public"."audit_export_marks" ("table_name", "row_id", "workspace_id", "version")
    VALUES ('authz_decisions', NEW."decision_id", workspace, nextval('public.audit_export_version_seq'))
    ON CONFLICT ("table_name", "row_id") DO UPDATE
      SET "version" = EXCLUDED."version", "workspace_id" = EXCLUDED."workspace_id";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.authz_decision_repeats_count_up() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."count" <= OLD."count"
    OR NEW."last_at" < OLD."last_at"
    OR NEW."decision_id" IS DISTINCT FROM OLD."decision_id"
    OR NEW."read_key" IS DISTINCT FROM OLD."read_key"
    OR NEW."window_start" IS DISTINCT FROM OLD."window_start" THEN
    RAISE EXCEPTION 'authz_decision_repeats only counts up';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.authz_decisions_expire(integer) RETURNS SETOF uuid
    LANGUAGE sql STRICT SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  SELECT NULL::uuid WHERE false
$$;--> statement-breakpoint
COMMENT ON FUNCTION public.authz_decisions_expire(integer) IS 'audit rows kept: deletes nothing';--> statement-breakpoint
CREATE FUNCTION public.authz_decisions_refuse_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'authz_decisions is append-only';
END
$$;--> statement-breakpoint
CREATE FUNCTION public.bump_settings_generation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE "settings_generation" SET "generation" = "generation" + 1 WHERE "id" = 1;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.card_names_catalog_mcp(card jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT COALESCE(card #> '{capabilities,mcp}', 'null'::jsonb) NOT IN ('null'::jsonb, '[]'::jsonb)
$$;--> statement-breakpoint
CREATE FUNCTION public.checkpoint_output_objects_add() RETURNS trigger
    LANGUAGE plpgsql
    SET enable_seqscan TO 'off'
    AS $$
DECLARE
  "was_kept" bigint;
  "now_kept" bigint;
BEGIN
  PERFORM 1 FROM "checkpoint_output_totals" WHERE "scope" = 'installation' FOR UPDATE;
  SELECT coalesce(sum("o"."bytes") FILTER (WHERE "o"."live_refs" > 0), 0) INTO "was_kept"
  FROM (SELECT DISTINCT "session_id", "object_key" FROM "added_rows") "a"
  CROSS JOIN LATERAL (
    SELECT "bytes", "live_refs" FROM "checkpoint_output_objects"
    WHERE "session_id" = "a"."session_id" AND "object_key" = "a"."object_key" LIMIT 1
  ) "o";
  WITH "added" AS (
    SELECT "a"."session_id", "a"."object_key", max("a"."bytes") AS "bytes",
           (count(*) FILTER (WHERE "c"."objects_purged_at" IS NULL))::integer AS "live_refs",
           min("c"."committed_at") AS "first_at", max("c"."objects_purged_at") AS "released_at"
    FROM "added_rows" "a"
    CROSS JOIN LATERAL (
      SELECT "committed_at", "objects_purged_at" FROM "checkpoints"
      WHERE "session_id" = "a"."session_id" AND "revision" = "a"."revision" LIMIT 1
    ) "c"
    GROUP BY "a"."session_id", "a"."object_key"
  ),
  "now" AS (
    INSERT INTO "checkpoint_output_objects" AS "o" ("session_id", "object_key", "bytes", "live_refs", "first_at", "released_at")
    SELECT "session_id", "object_key", "bytes", "live_refs", "first_at", "released_at" FROM "added"
    ON CONFLICT ("session_id", "object_key") DO UPDATE
      SET "bytes" = GREATEST("o"."bytes", EXCLUDED."bytes"),
          "live_refs" = "o"."live_refs" + EXCLUDED."live_refs",
          "first_at" = LEAST("o"."first_at", EXCLUDED."first_at"),
          "released_at" = GREATEST("o"."released_at", EXCLUDED."released_at")
    RETURNING "o"."bytes", "o"."live_refs"
  )
  SELECT coalesce(sum("bytes") FILTER (WHERE "live_refs" > 0), 0) INTO "now_kept" FROM "now";
  UPDATE "checkpoint_output_totals" SET "kept_bytes" = "kept_bytes" + "now_kept" - "was_kept"
  WHERE "scope" = 'installation';
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.checkpoint_output_objects_clear() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM "checkpoint_output_objects";
  UPDATE "checkpoint_output_totals" SET "kept_bytes" = 0 WHERE "scope" = 'installation';
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.checkpoint_output_objects_forget() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM "checkpoint_output_objects_recount"(ARRAY(SELECT DISTINCT "session_id" FROM "removed_rows"));
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.checkpoint_output_objects_recount(affected uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET enable_seqscan TO 'off'
    AS $$
DECLARE
  "dropped" bigint;
  "counted" bigint;
BEGIN
  IF coalesce(cardinality("affected"), 0) = 0 THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "checkpoint_output_totals" WHERE "scope" = 'installation' FOR UPDATE;
  WITH "gone" AS (
    DELETE FROM "checkpoint_output_objects" WHERE "session_id" = ANY("affected")
    RETURNING "bytes", "live_refs"
  )
  SELECT coalesce(sum("bytes") FILTER (WHERE "live_refs" > 0), 0) INTO "dropped" FROM "gone";
  WITH "kept" AS (
    INSERT INTO "checkpoint_output_objects" ("session_id", "object_key", "bytes", "live_refs", "first_at", "released_at")
    SELECT "co"."session_id", "co"."object_key", max("co"."bytes"),
           (count(*) FILTER (WHERE "c"."objects_purged_at" IS NULL))::integer,
           min("c"."committed_at"), max("c"."objects_purged_at")
    FROM "checkpoint_outputs" "co"
    JOIN "checkpoints" "c" ON "c"."session_id" = "co"."session_id" AND "c"."revision" = "co"."revision"
    WHERE "co"."session_id" = ANY("affected")
    GROUP BY "co"."session_id", "co"."object_key"
    RETURNING "bytes", "live_refs"
  )
  SELECT coalesce(sum("bytes") FILTER (WHERE "live_refs" > 0), 0) INTO "counted" FROM "kept";
  UPDATE "checkpoint_output_totals" SET "kept_bytes" = "kept_bytes" - "dropped" + "counted"
  WHERE "scope" = 'installation';
END
$$;--> statement-breakpoint
CREATE FUNCTION public.checkpoint_output_objects_release() RETURNS trigger
    LANGUAGE plpgsql
    SET enable_seqscan TO 'off'
    AS $$
BEGIN
  -- Most checkpoint updates (collected_at, profile fingerprints) touch
  -- neither column, and must not queue on the totals row.
  IF NOT EXISTS (
    SELECT 1 FROM "old_rows" "o" JOIN "new_rows" "n" USING ("session_id", "revision")
    WHERE "o"."committed_at" IS DISTINCT FROM "n"."committed_at"
       OR "o"."objects_purged_at" IS DISTINCT FROM "n"."objects_purged_at"
  ) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM "checkpoint_output_totals" WHERE "scope" = 'installation' FOR UPDATE;
  WITH "purged" AS (
    SELECT "n"."session_id", "n"."revision", "n"."objects_purged_at"
    FROM "old_rows" "o" JOIN "new_rows" "n" USING ("session_id", "revision")
    WHERE "o"."objects_purged_at" IS NULL AND "n"."objects_purged_at" IS NOT NULL
      AND "o"."committed_at" = "n"."committed_at"
  ),
  "named" AS (
    SELECT "co"."session_id", "co"."object_key", count(*)::integer AS "refs",
           max("p"."objects_purged_at") AS "released_at"
    FROM "purged" "p"
    JOIN "checkpoint_outputs" "co" ON "co"."session_id" = "p"."session_id" AND "co"."revision" = "p"."revision"
    GROUP BY "co"."session_id", "co"."object_key"
  ),
  "released" AS (
    UPDATE "checkpoint_output_objects" AS "o"
    SET "live_refs" = "o"."live_refs" - "named"."refs",
        "released_at" = GREATEST("o"."released_at", "named"."released_at")
    FROM "named"
    WHERE "o"."session_id" = "named"."session_id" AND "o"."object_key" = "named"."object_key"
    RETURNING "o"."bytes", "o"."live_refs"
  )
  UPDATE "checkpoint_output_totals"
  SET "kept_bytes" = "kept_bytes" - (SELECT coalesce(sum("bytes"), 0) FROM "released" WHERE "live_refs" = 0)
  WHERE "scope" = 'installation' AND EXISTS (SELECT 1 FROM "released" WHERE "live_refs" = 0);
  PERFORM "checkpoint_output_objects_recount"(ARRAY(
    SELECT DISTINCT "n"."session_id"
    FROM "old_rows" "o" JOIN "new_rows" "n" USING ("session_id", "revision")
    WHERE "o"."committed_at" IS DISTINCT FROM "n"."committed_at"
       OR ("o"."objects_purged_at" IS NOT NULL
           AND "o"."objects_purged_at" IS DISTINCT FROM "n"."objects_purged_at")
  ));
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.checkpoints_forget_bundle_verdicts() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	DELETE FROM "checkpoint_bundle_verdicts"
	WHERE "session_id" = OLD."session_id"
		AND ("revision" = OLD."revision" OR "prerequisite_revisions" @> ARRAY[OLD."revision"]);
	RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.credential_bindings_exclusive_target() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."revoked_at" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('credential_bindings:' || NEW."workspace_id"::text || ':' || NEW."credential_ref", 0)
  );
  IF EXISTS (
    SELECT 1 FROM "credential_bindings"
    WHERE "workspace_id" = NEW."workspace_id"
      AND "credential_ref" = NEW."credential_ref"
      AND "revoked_at" IS NULL
      AND (NEW."target" = 'agent_identity' OR "target" = 'agent_identity')
      AND "id" <> NEW."id"
  ) THEN
    RAISE EXCEPTION 'credential % is bound to another target kind', NEW."credential_ref"
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'credential_bindings_exclusive_target';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE FUNCTION public.inbound_events_settle_once() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD."state" <> 'received' THEN
    RAISE EXCEPTION 'inbound_events: a settled row is not changed';
  END IF;
  IF ROW(NEW."id", NEW."workspace_id", NEW."agent_id", NEW."source", NEW."kind", NEW."dedupe_key", NEW."target_kind", NEW."target_id", NEW."origin_ref", NEW."facts", NEW."payload", NEW."resend_of", NEW."received_at")
    IS DISTINCT FROM ROW(OLD."id", OLD."workspace_id", OLD."agent_id", OLD."source", OLD."kind", OLD."dedupe_key", OLD."target_kind", OLD."target_id", OLD."origin_ref", OLD."facts", OLD."payload", OLD."resend_of", OLD."received_at") THEN
    RAISE EXCEPTION 'inbound_events: only how a row ended is written';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.installation_database_network_files() RETURNS TABLE(fib_trie text, if_inet6 text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  SELECT pg_catalog.pg_read_file('/proc/net/fib_trie', 0, 1048576),
         pg_catalog.pg_read_file('/proc/net/if_inet6', 0, 1048576, true)
$$;--> statement-breakpoint
CREATE FUNCTION public.launch_plans_fill_once() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  filled CONSTANT text[] := ARRAY['worker_launch_id', 'superseded_at', 'generation', 'image', 'runtime_class_name', 'disk', 'extensions', 'launched_at'];
  name text;
BEGIN
  IF (to_jsonb(NEW) - filled) IS DISTINCT FROM (to_jsonb(OLD) - filled) THEN
    RAISE EXCEPTION 'launch_plans changes only its fill-once columns';
  END IF;
  FOREACH name IN ARRAY filled LOOP
    IF to_jsonb(OLD) ->> name IS NOT NULL
      AND to_jsonb(NEW) -> name IS DISTINCT FROM to_jsonb(OLD) -> name THEN
      RAISE EXCEPTION 'launch_plans.% is set once', name;
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.managing_team_keep_one() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
    AND NOT t."holds_unassigned"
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
CREATE FUNCTION public.memberships_hold_new_admin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = NEW."user_id" FOR SHARE;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.memberships_keep_admin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
CREATE FUNCTION public.memory_revisions_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
  ELSIF OLD."erased_at" IS NULL AND NEW."erased_at" IS NOT NULL
    AND (NEW."document_id", NEW."revision", NEW."title", NEW."body_sha256", NEW."scan_status", NEW."author_user_id", NEW."author_session_id", NEW."author_turn_id", NEW."author_system", NEW."sources", NEW."reverted_to", NEW."adopted_at", NEW."created_at")
      IS NOT DISTINCT FROM (OLD."document_id", OLD."revision", OLD."title", OLD."body_sha256", OLD."scan_status", OLD."author_user_id", OLD."author_session_id", OLD."author_turn_id", OLD."author_system", OLD."sources", OLD."reverted_to", OLD."adopted_at", OLD."created_at") THEN
    RETURN NEW;
  ELSIF (NEW."document_id", NEW."revision", NEW."title", NEW."body", NEW."body_sha256", NEW."author_user_id", NEW."author_session_id", NEW."author_turn_id", NEW."author_system", NEW."sources", NEW."reverted_to", NEW."created_at", NEW."erased_at", NEW."erased_by")
      IS NOT DISTINCT FROM (OLD."document_id", OLD."revision", OLD."title", OLD."body", OLD."body_sha256", OLD."author_user_id", OLD."author_session_id", OLD."author_turn_id", OLD."author_system", OLD."sources", OLD."reverted_to", OLD."created_at", OLD."erased_at", OLD."erased_by")
    AND (OLD."adopted_at" IS NULL OR NEW."adopted_at" IS NOT DISTINCT FROM OLD."adopted_at")
    AND (OLD."erased_at" IS NULL OR NEW."scan_status" IS NOT DISTINCT FROM OLD."scan_status") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'memory revision %/% is immutable', OLD."document_id", OLD."revision"
    USING ERRCODE = 'check_violation', CONSTRAINT = 'memory_revisions_immutable';
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.primary_owner_stays_admin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
CREATE FUNCTION public.provider_connections_judging_since() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."disabled_at" IS NULL THEN
    RETURN NEW;
  END IF;
  NEW."judging_since" := COALESCE(
    (SELECT min(pc."judging_since") FROM "provider_connections" pc
     WHERE pc."definition" ->> 'kind' = 'openai_decisions'
       AND pc."disabled_at" IS NULL
       AND pc."id" <> NEW."id"),
    clock_timestamp());
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE FUNCTION public.provider_usage_totals_add() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO "provider_usage_totals" AS "t" ("model", "priced_by", "calls", "input_tokens", "output_tokens",
    "cache_read_input_tokens", "cache_creation_input_tokens", "cost_usd", "first_at")
  SELECT "model", "priced_by", count(*), sum("input_tokens"), sum("output_tokens"),
         sum("cache_read_input_tokens"), sum("cache_creation_input_tokens"), sum("cost_usd"), min("recorded_at")
  FROM "added_rows" GROUP BY "model", "priced_by"
  ON CONFLICT ("model", "priced_by") DO UPDATE
    SET "calls" = "t"."calls" + EXCLUDED."calls",
        "input_tokens" = "t"."input_tokens" + EXCLUDED."input_tokens",
        "output_tokens" = "t"."output_tokens" + EXCLUDED."output_tokens",
        "cache_read_input_tokens" = "t"."cache_read_input_tokens" + EXCLUDED."cache_read_input_tokens",
        "cache_creation_input_tokens" = "t"."cache_creation_input_tokens" + EXCLUDED."cache_creation_input_tokens",
        "cost_usd" = "t"."cost_usd" + EXCLUDED."cost_usd",
        "first_at" = LEAST("t"."first_at", EXCLUDED."first_at");
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.provider_usage_totals_clear() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM "provider_usage_totals";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.provider_usage_totals_recount() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM "provider_usage_totals" AS "t"
  USING (SELECT DISTINCT "model", "priced_by" FROM "removed_rows") AS "r"
  WHERE "t"."model" = "r"."model" AND "t"."priced_by" = "r"."priced_by";
  INSERT INTO "provider_usage_totals" ("model", "priced_by", "calls", "input_tokens", "output_tokens",
    "cache_read_input_tokens", "cache_creation_input_tokens", "cost_usd", "first_at")
  SELECT "u"."model", "u"."priced_by", count(*), sum("u"."input_tokens"), sum("u"."output_tokens"),
         sum("u"."cache_read_input_tokens"), sum("u"."cache_creation_input_tokens"), sum("u"."cost_usd"),
         min("u"."recorded_at")
  FROM "provider_usage" "u"
  JOIN (SELECT DISTINCT "model", "priced_by" FROM "removed_rows") AS "r"
    ON "r"."model" = "u"."model" AND "r"."priced_by" = "u"."priced_by"
  GROUP BY "u"."model", "u"."priced_by";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.push_requests_carried_binding() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW."repository_binding" := COALESCE((SELECT "carried_binding"->>'to' FROM "catalog_repositories" WHERE "carried_binding"->>'from' = NEW."repository_binding" LIMIT 1), NEW."repository_binding");
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.queue_unassigned_session_count() RETURNS double precision
    LANGUAGE sql STABLE
    AS $$
  SELECT COUNT(*)::DOUBLE PRECISION FROM unassigned_sessions
$$;--> statement-breakpoint
CREATE FUNCTION public.refuse_catalog_mcp_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'installation catalog MCP servers are retired: register a workspace MCP server instead'
    USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.sessions_clear_pause_reason() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW."pause_reason" := NULL;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.sessions_count_provider_tokens() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  WITH "counted" AS (
    UPDATE "sessions"
      SET "provider_tokens" = LEAST(
        "provider_tokens"::numeric + NEW."input_tokens" + NEW."cache_creation_input_tokens" + NEW."cache_read_input_tokens" + NEW."output_tokens",
        9007199254740991
      )::bigint
      WHERE "id" = NEW."session_id"
      RETURNING "created_at", "agent_release_id"
  )
  INSERT INTO "session_model_usage" AS "pair" ("session_id", "model", "session_created_at", "agent_id",
    "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
    "cache_creation_1h_input_tokens", "cost_usd")
  SELECT NEW."session_id", NEW."model", "counted"."created_at",
         (SELECT "agent_id" FROM "agent_releases" WHERE "id" = "counted"."agent_release_id"),
         LEAST(NEW."input_tokens", 9007199254740991), LEAST(NEW."output_tokens", 9007199254740991),
         LEAST(NEW."cache_read_input_tokens", 9007199254740991),
         LEAST(NEW."cache_creation_input_tokens", 9007199254740991),
         LEAST(NEW."cache_creation_1h_input_tokens", 9007199254740991), NEW."cost_usd"
  FROM "counted"
  ON CONFLICT ("session_id", "model") DO UPDATE
    SET "input_tokens" = LEAST("pair"."input_tokens"::numeric + EXCLUDED."input_tokens", 9007199254740991)::bigint,
        "output_tokens" = LEAST("pair"."output_tokens"::numeric + EXCLUDED."output_tokens", 9007199254740991)::bigint,
        "cache_read_input_tokens" = LEAST("pair"."cache_read_input_tokens"::numeric + EXCLUDED."cache_read_input_tokens", 9007199254740991)::bigint,
        "cache_creation_input_tokens" = LEAST("pair"."cache_creation_input_tokens"::numeric + EXCLUDED."cache_creation_input_tokens", 9007199254740991)::bigint,
        "cache_creation_1h_input_tokens" = CASE WHEN "pair"."cache_creation_1h_input_tokens" IS NOT NULL
          THEN LEAST("pair"."cache_creation_1h_input_tokens"::numeric + EXCLUDED."cache_creation_1h_input_tokens", 9007199254740991)::bigint END,
        "cost_usd" = LEAST("pair"."cost_usd" + EXCLUDED."cost_usd", 99999999.999999);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.sessions_pin_required() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."agent_release_id" IS NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'session_pin_required: a live session of a release needs a spec pin on its own model'
    USING ERRCODE = 'check_violation';
END $$;--> statement-breakpoint
CREATE FUNCTION public.sessions_track_paused_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."admission_state" = 'paused' THEN
    NEW."paused_at" := statement_timestamp();
  ELSE
    NEW."paused_at" := NULL;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.sessions_uncount_provider_tokens() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE "sessions"
    SET "provider_tokens" = GREATEST("provider_tokens" - OLD."input_tokens" - OLD."cache_creation_input_tokens" - OLD."cache_read_input_tokens" - OLD."output_tokens", 0)
    WHERE "id" = OLD."session_id";
  UPDATE "session_model_usage"
    SET "input_tokens" = GREATEST("input_tokens" - OLD."input_tokens", 0),
        "output_tokens" = GREATEST("output_tokens" - OLD."output_tokens", 0),
        "cache_read_input_tokens" = GREATEST("cache_read_input_tokens" - OLD."cache_read_input_tokens", 0),
        "cache_creation_input_tokens" = GREATEST("cache_creation_input_tokens" - OLD."cache_creation_input_tokens", 0),
        -- A pair the start pass has not summed yet stays null.
        "cache_creation_1h_input_tokens" = CASE WHEN "cache_creation_1h_input_tokens" IS NOT NULL
          THEN GREATEST("cache_creation_1h_input_tokens" - OLD."cache_creation_1h_input_tokens", 0) END,
        "cost_usd" = GREATEST("cost_usd" - OLD."cost_usd", 0)
    WHERE "session_id" = OLD."session_id" AND "model" = OLD."model";
  -- The model that answered may not be the one the estimate named.
  DELETE FROM "session_model_usage" AS "pair"
    WHERE "pair"."session_id" = OLD."session_id" AND "pair"."model" = OLD."model"
      AND NOT EXISTS (
        SELECT 1 FROM "provider_usage" AS "u"
        WHERE "u"."session_id" = OLD."session_id" AND "u"."model" = OLD."model");
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.sessions_workspace_mcp_tool_rules() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  agent_ref uuid;
BEGIN
  IF jsonb_typeof(NEW."workspace_mcp_start" -> 'servers') IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;
  SELECT r."agent_id" INTO agent_ref FROM "agent_releases" r WHERE r."id" = NEW."agent_release_id";
  NEW."workspace_mcp_start" := jsonb_set(NEW."workspace_mcp_start", '{servers}', (
    SELECT coalesce(jsonb_agg(
      CASE
        WHEN s."id" IS NULL OR jsonb_typeof(e -> 'tools') IS DISTINCT FROM 'array' THEN e
        ELSE jsonb_set(e, '{tools}', (
          SELECT coalesce(jsonb_agg(t ORDER BY o), '[]'::jsonb)
          FROM jsonb_array_elements(e -> 'tools') WITH ORDINALITY AS x(t, o)
          CROSS JOIN LATERAL (
            SELECT CASE
              WHEN jsonb_typeof(t) = 'string'
                AND left(t #>> '{}', length('mcp__' || (e ->> 'name') || '__')) = 'mcp__' || (e ->> 'name') || '__'
              THEN substr(t #>> '{}', length('mcp__' || (e ->> 'name') || '__') + 1)
            END AS "bare"
          ) AS n
          WHERE n."bare" IS NULL OR (
            NOT EXISTS (
              SELECT 1 FROM "agent_workspace_mcp_server_tools" b
              WHERE b."agent_id" = agent_ref
                AND b."server_id" = s."id"
                AND n."bare" = ANY (b."blocked")
            )
            AND CASE
              WHEN (s."tool_choices" -> n."bare") IS NOT NULL THEN (s."tool_choices" ->> n."bare") = 'allow'
              ELSE s."tool_default" = 'allow_all'
                OR (
                  n."bare" = ANY (s."tools_read_only")
                  AND s."tools_hints_read_at" IS NOT NULL
                  AND s."tools_hints_read_at" = s."tools_read_at"
                )
                OR EXISTS (
                  SELECT 1 FROM "workspace_mcp_connections" c
                  WHERE c."server_id" = s."id"
                    AND c."subject" IN ('agent:' || agent_ref::text, 'user:' || NEW."created_by_user_id"::text)
                    AND c."tool_list" -> 'tools' @> jsonb_build_array(jsonb_build_object('name', n."bare", 'readOnly', true))
                )
            END
          )
        ))
      END
      ORDER BY i
    ), '[]'::jsonb)
    FROM jsonb_array_elements(NEW."workspace_mcp_start" -> 'servers') WITH ORDINALITY AS y(e, i)
    LEFT JOIN "workspace_mcp_servers" s
      ON s."id"::text = e ->> 'id' AND s."workspace_id" = NEW."workspace_id"
  ));
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.settings_console_value_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "secret_values"
    WHERE "purpose" = 'settings_credential'
      AND "owner_ref" = TG_ARGV[0] || ':' || NEW."id"
      AND "workspace_id" = (SELECT "id" FROM "workspaces" ORDER BY "created_at", "id" LIMIT 1)
  ) THEN
    RAISE EXCEPTION '%:% was made in the console without its value', TG_ARGV[0], NEW."id"
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.setup_link_epoch_bump() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM nextval('"public"."setup_link_epoch"');
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.slack_thread_status_of_row() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM "slack_thread_status_touch"(NEW."session_id");
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.slack_thread_status_of_session() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM "slack_thread_status_touch"(NEW."id");
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.slack_thread_status_touch(session uuid) RETURNS void
    LANGUAGE sql
    AS $$
  INSERT INTO "slack_thread_status" ("session_link_id")
  SELECT l."id" FROM "session_links" l
  WHERE l."session_id" = "session" AND l."revoked_at" IS NULL
  ORDER BY l."id"
  ON CONFLICT ("session_link_id") DO UPDATE
    SET "dirty_rev" = "slack_thread_status"."dirty_rev" + 1;
$$;--> statement-breakpoint
CREATE FUNCTION public.slack_uninstall_purges_refuse_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'slack_uninstall_purges keeps its rows';
END
$$;--> statement-breakpoint
CREATE FUNCTION public.storage_usage_charge_turn() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  kept bigint;
  -- Empty, not null, on a connection whose earlier transaction set it.
  cap text := current_setting('werft.storage_limit_bytes', true);
BEGIN
  UPDATE "storage_usage"
    SET "bytes" = "bytes" + octet_length(NEW."message"), "updated_at" = now()
    WHERE "scope" = 'installation'
    RETURNING "bytes" INTO kept;
  IF NOT FOUND THEN
    -- No row yet, on a database the 0107 backfill did not seed.
    INSERT INTO "storage_usage" ("scope", "bytes")
    VALUES ('installation', octet_length(NEW."message"))
    ON CONFLICT ("scope") DO UPDATE
      SET "bytes" = "storage_usage"."bytes" + EXCLUDED."bytes", "updated_at" = now()
    RETURNING "bytes" INTO kept;
  END IF;
  IF cap <> '' AND kept > cap::bigint THEN
    RAISE EXCEPTION 'storage limit exceeded: % bytes kept, limit %', kept, cap
      USING ERRCODE = 'WF001';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_call_audits_expire(integer) RETURNS SETOF uuid
    LANGUAGE sql STRICT SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  SELECT NULL::uuid WHERE false
$$;--> statement-breakpoint
COMMENT ON FUNCTION public.tool_call_audits_expire(integer) IS 'audit rows kept: deletes nothing';--> statement-breakpoint
CREATE FUNCTION public.tool_call_audits_refuse_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'tool_call_audits is append-only';
END
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_call_outcomes_add() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO "tool_call_outcomes" AS "t" ("name", "outcome", "calls", "first_at")
  SELECT "name", "outcome", count(*), min("created_at") FROM "added_rows" GROUP BY "name", "outcome"
  ON CONFLICT ("name", "outcome") DO UPDATE
    SET "calls" = "t"."calls" + EXCLUDED."calls", "first_at" = LEAST("t"."first_at", EXCLUDED."first_at");
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_call_outcomes_clear() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM "tool_call_outcomes";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_call_outcomes_move() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE "tool_call_outcomes" AS "t" SET "calls" = "t"."calls" - "moved"."calls"
  FROM (
    SELECT "o"."name", "o"."outcome", count(*) AS "calls"
    FROM "old_rows" "o" JOIN "new_rows" "n" USING ("use_event_id", "ord")
    WHERE ("o"."name", "o"."outcome") IS DISTINCT FROM ("n"."name", "n"."outcome")
    GROUP BY 1, 2
  ) AS "moved"
  WHERE "t"."name" = "moved"."name" AND "t"."outcome" = "moved"."outcome";
  INSERT INTO "tool_call_outcomes" AS "t" ("name", "outcome", "calls", "first_at")
  SELECT "n"."name", "n"."outcome", count(*), min("n"."created_at")
  FROM "old_rows" "o" JOIN "new_rows" "n" USING ("use_event_id", "ord")
  WHERE ("o"."name", "o"."outcome") IS DISTINCT FROM ("n"."name", "n"."outcome")
  GROUP BY 1, 2
  ON CONFLICT ("name", "outcome") DO UPDATE
    SET "calls" = "t"."calls" + EXCLUDED."calls", "first_at" = LEAST("t"."first_at", EXCLUDED."first_at");
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_call_outcomes_recount() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM "tool_call_outcomes" WHERE "name" IN (SELECT "name" FROM "removed_rows");
  INSERT INTO "tool_call_outcomes" ("name", "outcome", "calls", "first_at")
  SELECT "name", "outcome", count(*), min("created_at") FROM "tool_calls"
  WHERE "name" IN (SELECT "name" FROM "removed_rows")
  GROUP BY "name", "outcome";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_hist_add(a integer[], b integer[]) RETURNS integer[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT array_agg(coalesce(x, 0) + coalesce(y, 0) ORDER BY i)
  FROM unnest(coalesce(a, array_fill(0, ARRAY[161])), coalesce(b, array_fill(0, ARRAY[161]))) WITH ORDINALITY AS t(x, y, i)
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_hist_step(state integer[], bucket integer, delta integer) RETURNS integer[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE WHEN bucket IS NULL THEN s
    ELSE s[1:bucket] || (s[bucket + 1] + delta) || s[bucket + 2:161] END
  FROM (SELECT coalesce(state, array_fill(0, ARRAY[161])) AS s) AS z
$$;--> statement-breakpoint
CREATE FUNCTION public.tool_ms_bucket(ms bigint) RETURNS integer
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE WHEN ms IS NULL THEN NULL WHEN ms < 1 THEN 0
    ELSE least(160, 1 + floor(ln(ms) / ln(1.1))::integer) END
$$;--> statement-breakpoint
CREATE FUNCTION public.turn_settled_totals_clear() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM "turn_settled_totals";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.turn_settled_totals_count() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO "storage_usage" ("scope", "bytes") VALUES ('installation', 0)
    ON CONFLICT ("scope") DO NOTHING;
  PERFORM 1 FROM "storage_usage" WHERE "scope" = 'installation' FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('turn_settled_totals', 0));
  INSERT INTO "turn_settled_totals" AS "t" ("status", "upto", "turns", "seconds")
  SELECT "d"."status", "turn_settled_upto"("d"."started_at", "d"."ended_at"), sum("d"."n"),
    sum("d"."n" * greatest(extract(epoch FROM "d"."ended_at" - "d"."started_at"), 0))
  FROM (VALUES (OLD."status", OLD."started_at", OLD."ended_at", -1),
               (NEW."status", NEW."started_at", NEW."ended_at", 1))
    AS "d" ("status", "started_at", "ended_at", "n")
  WHERE "d"."status" IN ('completed', 'failed', 'interrupted', 'cancelled')
  GROUP BY 1, 2
  ORDER BY 1, 2
  ON CONFLICT ("status", "upto") DO UPDATE
    SET "turns" = "t"."turns" + EXCLUDED."turns", "seconds" = "t"."seconds" + EXCLUDED."seconds";
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.turn_settled_upto(started_at timestamp with time zone, ended_at timestamp with time zone) RETURNS integer
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE WHEN "started_at" IS NULL OR "ended_at" IS NULL THEN -1
    ELSE least(ceil(greatest(extract(epoch FROM "ended_at" - "started_at"), 0)), 3601)::integer END
$$;--> statement-breakpoint
CREATE FUNCTION public.version_names_catalog_mcp(version_id uuid) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT COALESCE((SELECT "card_names_catalog_mcp"("card") FROM "agent_versions" WHERE "id" = version_id), false)
$$;--> statement-breakpoint
CREATE FUNCTION public.worker_credentials_carried_binding() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW."binding" := COALESCE((SELECT "carried_binding"->>'to' FROM "catalog_repositories" WHERE "carried_binding"->>'from' = NEW."binding" LIMIT 1), NEW."binding");
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.workspace_mcp_connections_checked_server() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."state" <> 'none' AND EXISTS (
    SELECT 1 FROM "workspace_mcp_servers" WHERE "id" = NEW."server_id" AND "network" = 'unchecked'
  ) THEN
    RAISE EXCEPTION 'workspace_mcp_connections: an unchecked server takes no connection';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION public.workspaces_hold_primary_owner() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = NEW."primary_owner_user_id" FOR SHARE;
  PERFORM 1 FROM "memberships" WHERE "workspace_id" = NEW."id" AND "user_id" = NEW."primary_owner_user_id" FOR SHARE;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.workspaces_put_off_deletions() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE "hidden_conversations" SET "delete_after" = clock_timestamp() + interval '1 day'
  WHERE "workspace_id" = NEW."id" AND "state" = 'delete_scheduled'
    AND "delete_after" > clock_timestamp()
    AND "delete_after" < clock_timestamp() + interval '1 day';
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION werft_private.audit_export_proof(p_purpose text, p_text text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  SELECT encode(sha256(convert_to(
    k."value" || ':' || p_purpose || ':' || encode(sha256(convert_to(p_text, 'UTF8')), 'hex'),
    'UTF8')), 'hex')
  FROM "werft_private"."audit_export_key" k
$$;--> statement-breakpoint
CREATE AGGREGATE public.tool_hist(integer, integer) (
    SFUNC = public.tool_hist_step,
    STYPE = integer[]
);--> statement-breakpoint
CREATE AGGREGATE public.tool_hist_sum(integer[]) (
    SFUNC = public.tool_hist_add,
    STYPE = integer[]
);--> statement-breakpoint
CREATE TABLE public.achievement_categories (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    "position" integer NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone,
    archived_by uuid,
    CONSTRAINT achievement_categories_archived_check CHECK (((archived_at IS NULL) = (archived_by IS NULL))),
    CONSTRAINT achievement_categories_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 32))),
    CONSTRAINT achievement_categories_position_check CHECK (("position" >= 0))
);--> statement-breakpoint
CREATE TABLE public.achievement_judgment_exchanges (
    exchange_id text NOT NULL,
    judgment_id uuid NOT NULL,
    reserve jsonb NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_expires_at timestamp with time zone NOT NULL,
    released_at timestamp with time zone,
    connection_id text
);--> statement-breakpoint
CREATE TABLE public.achievement_judgment_usage (
    exchange_id text NOT NULL,
    judgment_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    input_tokens bigint NOT NULL,
    cost_usd numeric(14,6) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT achievement_judgment_usage_amounts_check CHECK (((input_tokens >= 0) AND (cost_usd >= (0)::numeric)))
);--> statement-breakpoint
CREATE TABLE public.achievement_judgments (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    trigger text NOT NULL,
    status text NOT NULL,
    rules jsonb DEFAULT '[]'::jsonb NOT NULL,
    evidence_ids text[] DEFAULT '{}'::text[] NOT NULL,
    input_digest text,
    backend text,
    connection_id text,
    calls integer DEFAULT 0 NOT NULL,
    input_tokens bigint DEFAULT 0 NOT NULL,
    cost_usd numeric(14,6) DEFAULT 0 NOT NULL,
    error_code text,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone NOT NULL,
    lease_token uuid,
    lease_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    token_hash bytea,
    threshold double precision,
    estimated_calls integer DEFAULT 0 NOT NULL,
    CONSTRAINT achievement_judgments_backend_check CHECK (((backend IS NULL) OR (backend = 'luna'::text))),
    CONSTRAINT achievement_judgments_cost_check CHECK (((calls >= 0) AND (input_tokens >= 0) AND (cost_usd >= (0)::numeric) AND (attempts >= 0))),
    CONSTRAINT achievement_judgments_error_code_check CHECK (((error_code IS NULL) OR (error_code = ANY (ARRAY['judge_unavailable'::text, 'outputs_unavailable'::text, 'session_limit'::text, 'judge_refused'::text, 'judge_timeout'::text, 'judge_http_error'::text, 'judge_bad_response'::text])))),
    CONSTRAINT achievement_judgments_lease_check CHECK (((lease_token IS NULL) = (lease_expires_at IS NULL))),
    CONSTRAINT achievement_judgments_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'deferred'::text, 'skipped'::text]))),
    CONSTRAINT achievement_judgments_threshold_check CHECK (((threshold IS NULL) OR ((threshold >= (0)::double precision) AND (threshold <= (1)::double precision)))),
    CONSTRAINT achievement_judgments_trigger_check CHECK ((trigger = ANY (ARRAY['evidence'::text, 'turns'::text, 'idle'::text, 'manual'::text])))
);--> statement-breakpoint
CREATE TABLE public.achievement_rules (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    family_id uuid NOT NULL,
    version integer NOT NULL,
    category_id uuid NOT NULL,
    title text NOT NULL,
    type_id uuid NOT NULL,
    definition text NOT NULL,
    judge text NOT NULL,
    agent_ids uuid[],
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_by uuid,
    disabled_at timestamp with time zone,
    disabled_by uuid,
    CONSTRAINT achievement_rules_definition_check CHECK (((char_length(definition) >= 1) AND (char_length(definition) <= 2000))),
    CONSTRAINT achievement_rules_disabled_check CHECK (((disabled_at IS NULL) = (disabled_by IS NULL))),
    CONSTRAINT achievement_rules_judge_check CHECK ((judge = ANY (ARRAY['always'::text, 'luna'::text]))),
    CONSTRAINT achievement_rules_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 80))),
    CONSTRAINT achievement_rules_version_check CHECK ((version >= 1))
);--> statement-breakpoint
CREATE TABLE public.achievement_types (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    evidence_kind text NOT NULL,
    builtin boolean NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone,
    archived_by uuid,
    CONSTRAINT achievement_types_archived_check CHECK ((((archived_at IS NULL) = (archived_by IS NULL)) AND ((NOT builtin) OR (archived_at IS NULL)))),
    CONSTRAINT achievement_types_builtin_check CHECK ((builtin = (created_by IS NULL))),
    CONSTRAINT achievement_types_evidence_kind_check CHECK ((evidence_kind = ANY (ARRAY['github_pull_request'::text, 'github_review'::text, 'out_file'::text, 'conversation'::text]))),
    CONSTRAINT achievement_types_key_check CHECK ((key ~ '^[a-z][a-z0-9_]{1,40}$'::text)),
    CONSTRAINT achievement_types_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 40)))
);--> statement-breakpoint
CREATE TABLE public.agent_activation_events (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    kind text NOT NULL,
    release_id text NOT NULL,
    previous_release_id text,
    activation_revision integer,
    actor_user_id uuid NOT NULL,
    actor jsonb,
    receipt_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_activation_events_kind_check CHECK ((kind = ANY (ARRAY['release_created'::text, 'activated'::text]))),
    CONSTRAINT agent_activation_events_revision_check CHECK (((kind = 'activated'::text) = (activation_revision IS NOT NULL)))
);--> statement-breakpoint
CREATE TABLE public.agent_admin_teams (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    team_id uuid NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.agent_admins (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.agent_api_connections (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    enabled_by_user_id uuid,
    enabled_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.agent_budget_alerts (
    account_id uuid NOT NULL,
    line integer NOT NULL,
    workspace_id uuid NOT NULL,
    limit_usd numeric(14,6) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    short boolean DEFAULT false NOT NULL,
    CONSTRAINT agent_budget_alerts_value_check CHECK (((line = ANY (ARRAY[80, 100])) AND (limit_usd > (0)::numeric)))
);--> statement-breakpoint
CREATE TABLE public.agent_caller_limits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    target_kind text NOT NULL,
    team_id uuid,
    channel_id text,
    user_id uuid,
    tools_deny text[] DEFAULT '{}'::text[] NOT NULL,
    repositories text[],
    mcp_servers text[],
    credentials_deny text[] DEFAULT '{}'::text[] NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_caller_limits_target_check CHECK ((((target_kind = 'workspace'::text) AND (team_id IS NULL) AND (channel_id IS NULL) AND (user_id IS NULL)) OR ((target_kind = 'team'::text) AND (team_id IS NOT NULL) AND (channel_id IS NULL) AND (user_id IS NULL)) OR ((target_kind = 'channel'::text) AND (team_id IS NULL) AND (channel_id IS NOT NULL) AND (user_id IS NULL)) OR ((target_kind = 'user'::text) AND (team_id IS NULL) AND (channel_id IS NULL) AND (user_id IS NOT NULL))))
);--> statement-breakpoint
CREATE TABLE public.agent_github_settings (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    repositories jsonb NOT NULL,
    push_approval boolean NOT NULL,
    features jsonb NOT NULL,
    actions_allow jsonb NOT NULL,
    start_repository_id text,
    revision integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    push_attached text,
    CONSTRAINT agent_github_settings_push_attached_check CHECK (((push_attached IS NULL) OR (push_attached = ANY (ARRAY['allow'::text, 'ask'::text, 'deny'::text])))),
    CONSTRAINT agent_github_settings_repositories_check CHECK ((jsonb_typeof(repositories) = 'array'::text)),
    CONSTRAINT agent_github_settings_start_check CHECK (((start_repository_id IS NULL) OR (repositories ? start_repository_id)))
);--> statement-breakpoint
CREATE TABLE public.agent_handoffs (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    giver_agent_id uuid NOT NULL,
    receiver_agent_id uuid NOT NULL,
    giver_session_id uuid,
    giver_turn_sequence integer,
    giver_topic_id uuid,
    giver_turn_id uuid,
    giver_source_ts text,
    conversation_id uuid,
    share_scope text,
    told_channels jsonb,
    send_key text NOT NULL,
    title text,
    state text DEFAULT 'opening'::text NOT NULL,
    asked_by_user_id uuid NOT NULL,
    asked_auth jsonb,
    person_wrote_at timestamp with time zone NOT NULL,
    receiver_session_id uuid,
    open_tries integer DEFAULT 0 NOT NULL,
    next_open_at timestamp with time zone,
    look_again_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    opened_at timestamp with time zone,
    ended_at timestamp with time zone,
    end_reason text,
    end_told_at timestamp with time zone,
    CONSTRAINT agent_handoffs_agents_check CHECK ((giver_agent_id <> receiver_agent_id)),
    CONSTRAINT agent_handoffs_ended_check CHECK (
CASE state
    WHEN 'ended'::text THEN ((ended_at IS NOT NULL) AND (end_reason IS NOT NULL) AND (end_reason = ANY (ARRAY['done'::text, 'declined'::text, 'agent_unavailable'::text, 'agent_paused'::text, 'no_budget'::text, 'asker_gone'::text, 'could_not_start'::text, 'not_answered'::text, 'failed'::text, 'stopped'::text, 'giver_stopped'::text, 'source_deleted'::text])))
    ELSE (num_nonnulls(ended_at, end_reason, end_told_at) = 0)
END),
    CONSTRAINT agent_handoffs_open_tries_check CHECK ((open_tries >= 0)),
    CONSTRAINT agent_handoffs_opened_check CHECK ((((receiver_session_id IS NULL) = (opened_at IS NULL)) AND
CASE state
    WHEN 'opening'::text THEN ((receiver_session_id IS NULL) AND (next_open_at IS NOT NULL))
    WHEN 'ended'::text THEN (next_open_at IS NULL)
    ELSE ((receiver_session_id IS NOT NULL) AND (next_open_at IS NULL))
END)),
    CONSTRAINT agent_handoffs_place_check CHECK ((((giver_session_id IS NULL) = (giver_turn_sequence IS NULL)) AND ((giver_topic_id IS NULL) = (giver_turn_id IS NULL)) AND ((giver_topic_id IS NULL) = (giver_source_ts IS NULL)) AND (num_nonnulls(giver_session_id, giver_topic_id) = 1) AND ((giver_topic_id IS NULL) OR (conversation_id IS NOT NULL)))),
    CONSTRAINT agent_handoffs_send_key_check CHECK (((char_length(send_key) >= 1) AND (char_length(send_key) <= 256))),
    CONSTRAINT agent_handoffs_share_scope_check CHECK (((share_scope IS NULL) OR ((share_scope = ANY (ARRAY['private'::text, 'private_channel'::text])) AND (giver_topic_id IS NOT NULL)))),
    CONSTRAINT agent_handoffs_state_check CHECK ((state = ANY (ARRAY['opening'::text, 'working'::text, 'asking'::text, 'held'::text, 'ended'::text]))),
    CONSTRAINT agent_handoffs_title_check CHECK (((title IS NULL) OR ((char_length(title) >= 1) AND (char_length(title) <= 80))))
);--> statement-breakpoint
CREATE TABLE public.agent_identities (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    provider text NOT NULL,
    installation_id uuid NOT NULL,
    external_principal_id text NOT NULL,
    credential_ref text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by uuid,
    revoked_at timestamp with time zone,
    CONSTRAINT agent_identities_credential_ref_check CHECK ((credential_ref ~ '^[a-z0-9][a-z0-9._:/-]{0,127}$'::text)),
    CONSTRAINT agent_identities_provider_check CHECK ((provider = 'slack_bot'::text)),
    CONSTRAINT agent_identities_revoked_check CHECK (((status = 'revoked'::text) = (revoked_at IS NOT NULL))),
    CONSTRAINT agent_identities_status_check CHECK ((status = ANY (ARRAY['active'::text, 'revoked'::text])))
);--> statement-breakpoint
CREATE TABLE public.agent_pull_request_settings (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    formatting text NOT NULL,
    template text,
    template_name text,
    revision integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_pull_request_settings_formatting_check CHECK ((formatting = ANY (ARRAY['inherit'::text, 'on'::text, 'off'::text])))
);--> statement-breakpoint
CREATE TABLE public.agent_pushed_branches (
    github_repository_id bigint NOT NULL,
    branch text NOT NULL,
    pushed_at timestamp with time zone,
    merges_open integer DEFAULT 0 NOT NULL,
    run_starts_before timestamp with time zone,
    tagged_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.agent_releases (
    id text NOT NULL,
    agent_id uuid NOT NULL,
    version_id uuid NOT NULL,
    card_sha256 text NOT NULL,
    runtime_config_snapshot jsonb NOT NULL,
    effective_tools jsonb NOT NULL,
    policy_pins jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    note text,
    repository_id text,
    runtime_spec jsonb NOT NULL,
    spec_source jsonb NOT NULL,
    spec_source_digest text NOT NULL,
    spec_digest text NOT NULL,
    connection_id text NOT NULL,
    instructions_snapshot jsonb,
    instructions_length integer,
    CONSTRAINT agent_releases_approval_check CHECK (((approved_by IS NULL) = (approved_at IS NULL))),
    CONSTRAINT agent_releases_instructions_length_check CHECK (((instructions_length IS NULL) OR (instructions_length >= 0))),
    CONSTRAINT agent_releases_note_check CHECK (((note IS NULL) OR ((char_length(note) >= 1) AND (char_length(note) <= 200))))
);--> statement-breakpoint
CREATE TABLE public.agent_team_changes (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    from_team_id uuid NOT NULL,
    to_team_id uuid NOT NULL,
    changed_at timestamp with time zone NOT NULL,
    record jsonb,
    connections_reviewed_at timestamp with time zone,
    repositories_reviewed_at timestamp with time zone,
    routines_reviewed_at timestamp with time zone,
    keys_reviewed_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.agent_team_periods (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    team_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone DEFAULT 'infinity'::timestamp with time zone NOT NULL,
    CONSTRAINT agent_team_periods_order_check CHECK ((started_at < ended_at))
);--> statement-breakpoint
CREATE TABLE public.agent_usage (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scope text DEFAULT 'workspace'::text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    limits_revision integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_usage_limits_revision_check CHECK ((limits_revision > 0)),
    CONSTRAINT agent_usage_revision_check CHECK ((revision > 0)),
    CONSTRAINT agent_usage_scope_check CHECK ((scope = ANY (ARRAY['workspace'::text, 'private'::text])))
);--> statement-breakpoint
CREATE TABLE public.agent_usage_targets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid,
    team_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_usage_targets_one_target_check CHECK (((user_id IS NULL) <> (team_id IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.agent_versions (
    id uuid NOT NULL,
    agent_id uuid NOT NULL,
    version_no integer NOT NULL,
    card jsonb NOT NULL,
    content_sha256 text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_versions_content_check CHECK ((content_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT agent_versions_number_check CHECK ((version_no > 0))
);--> statement-breakpoint
CREATE TABLE public.agent_waits (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    session_id uuid,
    topic_id uuid,
    armed_turn_id uuid,
    target_kind text NOT NULL,
    repository_id text,
    pull_request_number integer,
    slack_thread_key text,
    baseline jsonb DEFAULT '{}'::jsonb NOT NULL,
    note text,
    state text NOT NULL,
    asked_by_kind text NOT NULL,
    asked_by_id text NOT NULL,
    told_at timestamp with time zone,
    failure_shapes text[] DEFAULT '{}'::text[] NOT NULL,
    held_reason text,
    held_at timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    wake_count integer DEFAULT 0 NOT NULL,
    woken_at timestamp with time zone,
    next_check_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    end_reason text,
    armed_turn_sequence integer,
    asker_seen_at timestamp with time zone,
    push_intent_id uuid,
    push_branch text,
    rearmed_from uuid,
    asker_root jsonb,
    source_ts text,
    author_check_at timestamp with time zone,
    author_checks integer DEFAULT 0 NOT NULL,
    commit_sha text,
    CONSTRAINT agent_waits_asked_by_check CHECK (((asked_by_kind = ANY (ARRAY['user'::text, 'slack_user'::text])) AND ((char_length(asked_by_id) >= 1) AND (char_length(asked_by_id) <= 128)))),
    CONSTRAINT agent_waits_baseline_check CHECK ((jsonb_typeof(baseline) = 'object'::text)),
    CONSTRAINT agent_waits_commit_check CHECK (((commit_sha IS NULL) OR ((target_kind = 'pr_checks'::text) AND (commit_sha ~ '^[0-9a-f]{40}$'::text)))),
    CONSTRAINT agent_waits_end_reason_check CHECK (((end_reason IS NULL) OR (end_reason = ANY (ARRAY['done'::text, 'expired'::text, 'cancelled_by_person'::text, 'cancelled_by_agent'::text, 'push_cancelled'::text, 'place_gone'::text, 'channel_shared'::text, 'repository_gone'::text, 'asker_gone'::text, 'needs_person'::text, 'restarted'::text])))),
    CONSTRAINT agent_waits_ended_check CHECK (
CASE state
    WHEN 'ended'::text THEN ((end_reason IS NOT NULL) AND (ended_at IS NOT NULL) AND ((note IS NULL) OR (end_reason = 'restarted'::text)))
    ELSE ((end_reason IS NULL) AND (ended_at IS NULL))
END),
    CONSTRAINT agent_waits_expiry_check CHECK ((expires_at > created_at)),
    CONSTRAINT agent_waits_failure_shapes_check CHECK (((cardinality(failure_shapes) <= 5) AND ((cardinality(failure_shapes) = 0) OR (array_to_string(failure_shapes, ','::text) ~ '^[0-9a-f]{64}(,[0-9a-f]{64})*$'::text)))),
    CONSTRAINT agent_waits_held_check CHECK ((((held_reason IS NULL) = (held_at IS NULL)) AND ((state <> 'held'::text) OR (held_reason IS NOT NULL)))),
    CONSTRAINT agent_waits_held_reason_check CHECK (((held_reason IS NULL) OR (held_reason = ANY (ARRAY['same_failure'::text, 'budget'::text, 'session_limit'::text, 'work_stopped'::text, 'emergency_stopped'::text])))),
    CONSTRAINT agent_waits_note_check CHECK (((note IS NULL) OR ((char_length(note) >= 1) AND (char_length(note) <= 4000)))),
    CONSTRAINT agent_waits_place_check CHECK ((((session_id IS NULL) = (armed_turn_sequence IS NULL)) AND ((topic_id IS NULL) = (armed_turn_id IS NULL)) AND ((topic_id IS NULL) = (source_ts IS NULL)) AND (num_nonnulls(session_id, topic_id) = 1))),
    CONSTRAINT agent_waits_push_check CHECK ((((push_intent_id IS NULL) = (push_branch IS NULL)) AND ((push_branch IS NULL) OR ((char_length(push_branch) >= 1) AND (char_length(push_branch) <= 256))) AND ((push_intent_id IS NULL) OR ((session_id IS NOT NULL) AND (repository_id IS NOT NULL))))),
    CONSTRAINT agent_waits_state_check CHECK ((state = ANY (ARRAY['waiting'::text, 'waking'::text, 'held'::text, 'ended'::text]))),
    CONSTRAINT agent_waits_target_check CHECK (
CASE
    WHEN (target_kind = ANY (ARRAY['pr_checks'::text, 'pr_review'::text, 'pr_merged'::text])) THEN ((repository_id IS NOT NULL) AND ((char_length(repository_id) >= 1) AND (char_length(repository_id) <= 256)) AND COALESCE(((pull_request_number > 0) OR ((pull_request_number = 0) AND (commit_sha IS NOT NULL))), (push_intent_id IS NOT NULL)) AND (slack_thread_key IS NULL))
    WHEN (target_kind = 'slack_reply'::text) THEN ((slack_thread_key IS NOT NULL) AND ((char_length(slack_thread_key) >= 1) AND (char_length(slack_thread_key) <= 256)) AND (repository_id IS NULL) AND (pull_request_number IS NULL))
    ELSE NULL::boolean
END),
    CONSTRAINT agent_waits_target_kind_check CHECK ((target_kind = ANY (ARRAY['pr_checks'::text, 'pr_review'::text, 'pr_merged'::text, 'slack_reply'::text]))),
    CONSTRAINT agent_waits_wake_count_check CHECK ((wake_count >= 0))
);--> statement-breakpoint
CREATE TABLE public.agent_workspace_mcp_server_tools (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    server_id uuid NOT NULL,
    blocked text[] DEFAULT '{}'::text[] NOT NULL,
    changed_by_user_id uuid,
    changed_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.agent_workspace_mcp_servers (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    server_id uuid NOT NULL,
    added_by_user_id uuid,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    enabled boolean DEFAULT true NOT NULL
);--> statement-breakpoint
CREATE TABLE public.agent_workspace_mcp_servers_off (
    agent_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    server_id uuid NOT NULL,
    turned_off_by_user_id uuid,
    turned_off_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.agents (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    active_release_id text,
    activation_revision integer DEFAULT '-1'::integer NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    slack_mention_only boolean DEFAULT true NOT NULL,
    github_enabled boolean DEFAULT true NOT NULL,
    description text,
    managing_team_id uuid NOT NULL,
    behavior_revision integer DEFAULT 0 NOT NULL,
    draft_version_id uuid,
    draft_failure text,
    auto_model_migration boolean DEFAULT true NOT NULL,
    draft_connection_id text,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    ownerless_since timestamp with time zone,
    slack_allowed_bot_user_ids text[] DEFAULT '{}'::text[] NOT NULL,
    conversation_rollout text DEFAULT 'off'::text NOT NULL,
    model_migration_failed_revision integer,
    model_migration_failure text,
    model_migration_failed_at timestamp with time zone,
    memory_access text DEFAULT 'off'::text NOT NULL,
    packages_enabled boolean DEFAULT false NOT NULL,
    dm_enabled boolean DEFAULT true NOT NULL,
    emergency_stopped_at timestamp with time zone,
    emergency_stopped_by uuid,
    emergency_stop_reason text,
    conversation_shadow_awaits_invite boolean DEFAULT false NOT NULL,
    conversation_shadow_since timestamp with time zone,
    security_level text DEFAULT 'standard'::text NOT NULL,
    docker_policy text DEFAULT 'repository'::text NOT NULL,
    web_search_off boolean DEFAULT false NOT NULL,
    proactive_enabled boolean DEFAULT true NOT NULL,
    shadow_day_started_at timestamp with time zone,
    shadow_day_ended_at timestamp with time zone,
    public_web_read boolean DEFAULT false NOT NULL,
    channel_search_off boolean DEFAULT false NOT NULL,
    agent_account_public_channels boolean DEFAULT false NOT NULL,
    CONSTRAINT agents_activation_check CHECK (((activation_revision >= '-1'::integer) AND ((active_release_id IS NULL) = (activation_revision = '-1'::integer)))),
    CONSTRAINT agents_behavior_revision_check CHECK ((behavior_revision >= 0)),
    CONSTRAINT agents_conversation_rollout_check CHECK ((conversation_rollout = ANY (ARRAY['off'::text, 'shadow'::text, 'on'::text]))),
    CONSTRAINT agents_deleted_check CHECK ((((deleted_at IS NULL) = (deleted_by IS NULL)) AND ((deleted_at IS NULL) OR (status = 'archived'::text)))),
    CONSTRAINT agents_description_check CHECK (((description IS NULL) OR (length(description) <= 2000))),
    CONSTRAINT agents_docker_policy_check CHECK ((docker_policy = ANY (ARRAY['repository'::text, 'blocked'::text]))),
    CONSTRAINT agents_draft_check CHECK ((((draft_version_id IS NULL) = (draft_connection_id IS NULL)) AND ((draft_failure IS NULL) OR (draft_version_id IS NOT NULL)))),
    CONSTRAINT agents_emergency_stop_check CHECK ((((emergency_stopped_at IS NULL) = (emergency_stopped_by IS NULL)) AND ((emergency_stopped_at IS NULL) = (emergency_stop_reason IS NULL)) AND ((emergency_stopped_at IS NULL) OR (status = ANY (ARRAY['paused'::text, 'archived'::text]))))),
    CONSTRAINT agents_memory_access_check CHECK ((memory_access = ANY (ARRAY['off'::text, 'read_only'::text, 'read_write'::text]))),
    CONSTRAINT agents_security_level_check CHECK ((security_level = ANY (ARRAY['reduced'::text, 'standard'::text, 'highest'::text]))),
    CONSTRAINT agents_slug_check CHECK (((length(slug) BETWEEN 1 AND 64) AND (slug ~ '^[a-z0-9][a-z0-9-]*$'::text))),
    CONSTRAINT agents_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'archived'::text])))
);--> statement-breakpoint
CREATE TABLE public.api_connection_fields (
    connection_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    field_no integer NOT NULL,
    env_name text NOT NULL,
    placement text NOT NULL,
    param_name text,
    fake_prefix text DEFAULT ''::text NOT NULL,
    fake_length integer,
    agent_id uuid,
    CONSTRAINT api_connection_fields_value_check CHECK (((field_no >= 1) AND (env_name ~ '^[A-Z][A-Z0-9_]{0,63}$'::text) AND (placement = ANY (ARRAY['header'::text, 'bearer'::text, 'basic_password'::text, 'query'::text])) AND
CASE placement
    WHEN 'header'::text THEN ((param_name IS NOT NULL) AND (param_name ~ '^[a-z0-9][a-z0-9_-]*$'::text))
    WHEN 'query'::text THEN ((param_name IS NOT NULL) AND (param_name <> ''::text) AND (param_name !~ '[&=# ]'::text))
    ELSE (param_name IS NULL)
END AND (fake_prefix ~ '^[!-~]*$'::text) AND ((fake_length IS NULL) OR ((fake_length >= (char_length(fake_prefix) + 1)) AND (fake_length <= 4096)))))
);--> statement-breakpoint
CREATE TABLE public.api_connection_hosts (
    connection_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    host text NOT NULL,
    port integer NOT NULL,
    CONSTRAINT api_connection_hosts_value_check CHECK (((port BETWEEN 1 AND 65535) AND (host <> ''::text) AND (host = lower(host)) AND (host !~ '[*/ ]'::text)))
);--> statement-breakpoint
CREATE TABLE public.api_connection_keys (
    connection_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    subject text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    set_by_user_id uuid,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT api_connection_keys_value_check CHECK (((version > 0) AND ((subject = 'workspace'::text) OR (subject ~ '^agent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))))
);--> statement-breakpoint
CREATE TABLE public.api_connections (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    subject_kinds text[] DEFAULT '{}'::text[] NOT NULL,
    methods text[],
    path_patterns text[] DEFAULT '{}'::text[] NOT NULL,
    created_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    agent_id uuid,
    opens_hosts boolean DEFAULT true NOT NULL,
    follows_allowed boolean DEFAULT false NOT NULL,
    CONSTRAINT api_connections_opens_hosts_check CHECK ((opens_hosts OR (agent_id IS NOT NULL))),
    CONSTRAINT api_connections_value_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 64)) AND (subject_kinds <@ ARRAY['workspace'::text, 'agent'::text]) AND ((methods IS NULL) OR ((cardinality(methods) > 0) AND (methods <@ ARRAY['GET'::text, 'HEAD'::text, 'POST'::text, 'PUT'::text, 'PATCH'::text, 'DELETE'::text, 'OPTIONS'::text]))) AND ((cardinality(path_patterns) = 0) OR (''::text <> ALL (path_patterns)))))
);--> statement-breakpoint
CREATE TABLE public.api_keys (
    id uuid NOT NULL,
    key_hash bytea NOT NULL,
    owner_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    workspace_id uuid,
    scopes text[],
    kind text NOT NULL,
    created_by_user_id uuid,
    expires_at timestamp with time zone,
    agent_id uuid,
    last_used_at timestamp with time zone,
    name text,
    lifetime_applied_at timestamp with time zone,
    CONSTRAINT api_keys_agent_check CHECK ((((kind = 'agent'::text) = (agent_id IS NOT NULL)) AND ((kind <> 'agent'::text) OR (workspace_id IS NOT NULL)))),
    CONSTRAINT api_keys_kind_check CHECK ((kind = ANY (ARRAY['personal'::text, 'agent'::text, 'operator'::text]))),
    CONSTRAINT api_keys_name_check CHECK (((name IS NULL) OR ((char_length(name) BETWEEN 1 AND 64) AND (name = btrim(name))))),
    CONSTRAINT api_keys_operator_check CHECK (((kind <> 'operator'::text) OR (workspace_id IS NULL))),
    CONSTRAINT api_keys_personal_check CHECK (((kind <> 'personal'::text) OR ((created_by_user_id IS NOT NULL) AND (workspace_id IS NOT NULL)))),
    CONSTRAINT api_keys_scopes_check CHECK (((scopes IS NULL) OR ((COALESCE(array_ndims(scopes), 1) = 1) AND (scopes <@ ARRAY['sessions:read'::text, 'sessions:write'::text, 'sessions:approve'::text, 'sessions:control'::text, 'sessions:recover'::text]))))
);--> statement-breakpoint
CREATE TABLE public.applied_deletion_records (
    record_id text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.approval_checkpoint_voids (
    manifest_ref text NOT NULL,
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    voided_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.approval_checkpoints (
    manifest_ref text NOT NULL,
    session_id uuid NOT NULL,
    revision integer NOT NULL,
    manifest_sha256 text NOT NULL,
    manifest_version text,
    versions_held boolean NOT NULL,
    transcript_bytes bigint,
    attempt_id text NOT NULL,
    turn_id bigint NOT NULL,
    answers_through integer NOT NULL,
    created_at timestamp with time zone NOT NULL,
    invalidated_at timestamp with time zone,
    promoted_at timestamp with time zone,
    runtime_engine text,
    runtime_sdk_version text,
    runtime_cli_version text,
    runtime_profile_sha256 text,
    remote_base_commit text
);--> statement-breakpoint
CREATE TABLE public.approval_spends (
    request_id text NOT NULL,
    session_id uuid NOT NULL,
    spent_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.attempts (
    id text NOT NULL,
    session_id uuid NOT NULL,
    execution_id text NOT NULL,
    lease_epoch integer NOT NULL,
    execution_generation integer NOT NULL,
    auth_revision integer NOT NULL,
    state text NOT NULL,
    lease_expires_at timestamp with time zone NOT NULL,
    last_heartbeat_at timestamp with time zone,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    end_reason text,
    model text,
    memory_mounted_at timestamp with time zone,
    agent_release_id text,
    image_packages_digest text,
    forward_allowed_at timestamp with time zone,
    egress_ca_fingerprints text[],
    accepts_session_environment boolean DEFAULT false NOT NULL,
    reports_repository_commands boolean DEFAULT false NOT NULL,
    retire_after_turn boolean DEFAULT false NOT NULL,
    retire_deadline timestamp with time zone,
    stop_asked_turn_id bigint,
    sets_attached_environment boolean DEFAULT false NOT NULL,
    relaunch_requested_at timestamp with time zone,
    checks_files boolean DEFAULT false NOT NULL
);--> statement-breakpoint
CREATE TABLE public.audit_export_backfills (
    table_name text NOT NULL,
    through_at timestamp with time zone NOT NULL,
    after_id uuid,
    done_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.audit_export_bundles (
    object_key text NOT NULL,
    version_id text NOT NULL,
    sha256 text NOT NULL,
    table_name text NOT NULL,
    workspace_id uuid,
    row_count integer NOT NULL,
    first_at timestamp with time zone NOT NULL,
    last_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT audit_export_bundles_rows_check CHECK (((row_count > 0) AND (first_at <= last_at)))
);--> statement-breakpoint
CREATE TABLE public.audit_export_marks (
    table_name text NOT NULL,
    row_id uuid NOT NULL,
    workspace_id uuid,
    version bigint NOT NULL,
    marked_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.audit_export_start (
    id boolean DEFAULT true NOT NULL,
    started_at timestamp with time zone NOT NULL,
    CONSTRAINT audit_export_start_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.audit_export_status (
    id boolean DEFAULT true NOT NULL,
    state text NOT NULL,
    state_since timestamp with time zone NOT NULL,
    locked boolean,
    checked_at timestamp with time zone NOT NULL,
    uploaded_at timestamp with time zone,
    CONSTRAINT audit_export_status_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE SEQUENCE public.audit_export_version_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
CREATE TABLE public.auth_attempt_windows (
    kind text NOT NULL,
    key text NOT NULL,
    window_started_at timestamp with time zone NOT NULL,
    count integer NOT NULL,
    refusals integer DEFAULT 0 NOT NULL,
    refused boolean DEFAULT false NOT NULL,
    CONSTRAINT auth_attempt_windows_count_check CHECK ((count >= 0)),
    CONSTRAINT auth_attempt_windows_kind_check CHECK ((kind = ANY (ARRAY['account_failure'::text, 'ip_failure'::text, 'ip_request'::text]))),
    CONSTRAINT auth_attempt_windows_refusals_check CHECK ((refusals >= 0))
);--> statement-breakpoint
CREATE TABLE public.authz_decision_repeats (
    decision_id uuid NOT NULL,
    read_key bytea NOT NULL,
    window_start timestamp with time zone NOT NULL,
    count integer DEFAULT 1 NOT NULL,
    last_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT authz_decision_repeats_count_check CHECK ((count >= 1))
);--> statement-breakpoint
CREATE TABLE public.authz_decisions (
    id uuid NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    owner_id text NOT NULL,
    workspace_id uuid,
    principal_kind text,
    principal_id text,
    actor_user_id uuid,
    agent_id uuid,
    agent_release_id text,
    linked_account_id text,
    linked_account_revision integer,
    surface jsonb NOT NULL,
    action text NOT NULL,
    resource_kind text NOT NULL,
    resource_id text,
    outcome text NOT NULL,
    reason_code text NOT NULL,
    justification text,
    policy_version text NOT NULL,
    request_id text NOT NULL,
    access_axis text,
    session_id uuid,
    turn_id integer,
    via jsonb,
    granted jsonb,
    rule_mode text,
    access_policy_revision integer,
    rule_id uuid,
    rule_position integer,
    team_snapshot jsonb,
    ordinary_allow boolean DEFAULT false NOT NULL,
    justification_category text,
    justification_reference text,
    CONSTRAINT authz_decisions_outcome_check CHECK ((outcome = ANY (ARRAY['allow'::text, 'deny'::text, 'redact'::text, 'require_approval'::text]))),
    CONSTRAINT authz_decisions_principal_check CHECK (((principal_kind IS NULL) = (principal_id IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.bootstrap_token_uses (
    token_hash bytea NOT NULL,
    used_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.budget_accounts (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    owner_kind text NOT NULL,
    owner_id uuid NOT NULL,
    period_start date NOT NULL,
    spent_cost_usd numeric(14,6) DEFAULT 0 NOT NULL,
    spent_tokens bigint DEFAULT 0 NOT NULL,
    reserved_cost_usd numeric(14,6) DEFAULT 0 NOT NULL,
    reserved_tokens bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    spent_converted_usd numeric(14,6) DEFAULT 0 NOT NULL,
    CONSTRAINT budget_accounts_nonneg_check CHECK (((spent_cost_usd >= (0)::numeric) AND (spent_cost_usd <> 'NaN'::numeric) AND ((spent_tokens >= 0) AND (spent_tokens <= '9007199254740991'::bigint)) AND ((reserved_cost_usd >= (0)::numeric) AND (reserved_cost_usd <> 'NaN'::numeric)) AND ((reserved_tokens >= 0) AND (reserved_tokens <= '9007199254740991'::bigint)))),
    CONSTRAINT budget_accounts_owner_kind_check CHECK ((owner_kind = ANY (ARRAY['user'::text, 'team'::text, 'agent'::text]))),
    CONSTRAINT budget_accounts_period_check CHECK ((EXTRACT(day FROM period_start) = (1)::numeric))
);--> statement-breakpoint
CREATE TABLE public.budget_adjustments (
    call_id text NOT NULL,
    workspace_id uuid NOT NULL,
    account_id uuid,
    reported_cost_usd numeric(14,6) NOT NULL,
    reported_tokens bigint NOT NULL,
    cost_usd numeric(14,6) NOT NULL,
    tokens bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT budget_adjustments_amount_check CHECK (((reported_cost_usd >= (0)::numeric) AND (reported_cost_usd <> 'NaN'::numeric) AND ((reported_tokens >= 0) AND (reported_tokens <= '9007199254740991'::bigint)) AND (cost_usd <> 'NaN'::numeric) AND ((tokens >= '-9007199254740991'::bigint) AND (tokens <= '9007199254740991'::bigint))))
);--> statement-breakpoint
CREATE TABLE public.budget_limits (
    workspace_id uuid NOT NULL,
    subject text NOT NULL,
    subject_id uuid,
    cost_usd numeric(14,6),
    tokens bigint,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT budget_limits_agent_cost_check CHECK (((subject <> 'agent'::text) OR (cost_usd IS NOT NULL))),
    CONSTRAINT budget_limits_nonneg_check CHECK (((cost_usd >= (0)::numeric) AND (cost_usd <> 'NaN'::numeric) AND ((tokens >= 0) AND (tokens <= '9007199254740991'::bigint)))),
    CONSTRAINT budget_limits_subject_check CHECK ((subject = ANY (ARRAY['person_default'::text, 'user'::text, 'team'::text, 'agent'::text]))),
    CONSTRAINT budget_limits_subject_id_check CHECK (((subject = 'person_default'::text) = (subject_id IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.budget_reservations (
    call_id text NOT NULL,
    workspace_id uuid NOT NULL,
    account_id uuid,
    root_kind text NOT NULL,
    unmetered boolean NOT NULL,
    cost_usd numeric(14,6) NOT NULL,
    tokens bigint NOT NULL,
    state text DEFAULT 'reserved'::text NOT NULL,
    settled_cost_usd numeric(14,6),
    settled_tokens bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    unknown_at timestamp with time zone,
    resolution text,
    CONSTRAINT budget_reservations_ended_check CHECK (((state = 'reserved'::text) = (ended_at IS NULL))),
    CONSTRAINT budget_reservations_nonneg_check CHECK (((cost_usd >= (0)::numeric) AND (cost_usd <> 'NaN'::numeric) AND ((tokens >= 0) AND (tokens <= '9007199254740991'::bigint)) AND ((settled_cost_usd >= (0)::numeric) AND (settled_cost_usd <> 'NaN'::numeric)) AND ((settled_tokens >= 0) AND (settled_tokens <= '9007199254740991'::bigint)))),
    CONSTRAINT budget_reservations_resolution_check CHECK ((((state = 'resolved'::text) = (resolution IS NOT NULL)) AND (resolution = ANY (ARRAY['spent'::text, 'refunded'::text, 'estimated'::text])))),
    CONSTRAINT budget_reservations_root_kind_check CHECK ((root_kind = ANY (ARRAY['user'::text, 'key'::text, 'slack_bot'::text, 'none'::text]))),
    CONSTRAINT budget_reservations_settled_check CHECK (
CASE
    WHEN (state = ANY (ARRAY['settled'::text, 'resolved'::text])) THEN ((settled_cost_usd IS NOT NULL) AND (settled_tokens IS NOT NULL))
    ELSE ((settled_cost_usd IS NULL) AND (settled_tokens IS NULL))
END),
    CONSTRAINT budget_reservations_state_check CHECK ((state = ANY (ARRAY['reserved'::text, 'settled'::text, 'released'::text, 'resolved'::text])))
);--> statement-breakpoint
CREATE TABLE public.catalog_repositories (
    id text NOT NULL,
    github_repository_id bigint,
    owner text NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    branch text NOT NULL,
    app_role text DEFAULT 'author'::text NOT NULL,
    source text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    removed_at timestamp with time zone,
    removed_by uuid,
    auth_kind text DEFAULT 'github_app'::text NOT NULL,
    auth jsonb,
    credential_source text,
    carried_auth jsonb,
    carried_binding jsonb,
    network text,
    CONSTRAINT catalog_repositories_app_role_check CHECK ((app_role = 'author'::text)),
    CONSTRAINT catalog_repositories_auth_kind_check CHECK ((auth_kind = ANY (ARRAY['github_app'::text, 'none'::text, 'basic'::text, 'bearer'::text, 'github_app_explicit'::text]))),
    CONSTRAINT catalog_repositories_console_id_check CHECK (((auth_kind <> 'github_app'::text) OR (source = 'seed'::text) OR (github_repository_id IS NOT NULL))),
    CONSTRAINT catalog_repositories_credential_check CHECK (
CASE auth_kind
    WHEN 'github_app'::text THEN ((auth IS NULL) AND (credential_source IS NULL))
    WHEN 'none'::text THEN ((auth IS NULL) AND (credential_source IS NULL))
    ELSE ((credential_source = 'stored'::text) AND COALESCE(((auth ? 'stored'::text) AND (NOT (auth ?| ARRAY['value_env'::text, 'secret_id'::text]))), false))
END),
    CONSTRAINT catalog_repositories_network_check CHECK ((network = ANY (ARRAY['public'::text, 'private'::text]))),
    CONSTRAINT catalog_repositories_source_check CHECK ((source = ANY (ARRAY['seed'::text, 'console'::text, 'selection'::text, 'import'::text]))),
    CONSTRAINT catalog_repositories_version_check CHECK ((version >= 1))
);--> statement-breakpoint
CREATE TABLE public.catalog_repository_github_apps (
    repository_id text NOT NULL,
    role text NOT NULL,
    connection_id uuid,
    app_id bigint NOT NULL,
    pinned_by text NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT catalog_repository_github_apps_pinned_by_check CHECK ((pinned_by = ANY (ARRAY['selection'::text, 'first_mint'::text, 'admin'::text, 'claim'::text]))),
    CONSTRAINT catalog_repository_github_apps_role_check CHECK ((role = ANY (ARRAY['author'::text, 'reviewer'::text])))
);--> statement-breakpoint
CREATE TABLE public.channel_contexts (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT channel_contexts_ids_check CHECK (((team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.channel_introductions (
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    inviter_slack_user_id text,
    state text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    queued_at timestamp with time zone,
    attempt integer DEFAULT 0 NOT NULL,
    turn_id uuid,
    conversation_id uuid,
    topic_id uuid,
    drafts jsonb,
    posted_ts text,
    CONSTRAINT channel_introductions_slack_check CHECK (((channel_id ~ '^[A-Za-z0-9]{1,64}$'::text) AND (inviter_slack_user_id ~ '^[A-Za-z0-9]{1,64}$'::text))),
    CONSTRAINT channel_introductions_state_check CHECK ((state = ANY (ARRAY['awaiting_join'::text, 'awaiting_approval'::text, 'queued'::text, 'turn_queued'::text, 'recorded'::text, 'posting'::text, 'posted'::text, 'silent'::text, 'greeted'::text, 'guests_present'::text, 'withdrawn'::text, 'expired'::text]))),
    CONSTRAINT channel_introductions_turn_check CHECK ((((queued_at IS NULL) = (state = ANY (ARRAY['awaiting_join'::text, 'awaiting_approval'::text]))) AND ((turn_id IS NOT NULL) OR (state <> ALL (ARRAY['turn_queued'::text, 'recorded'::text, 'posting'::text, 'posted'::text, 'silent'::text]))) AND ((attempt >= 0) AND (attempt <= 3)) AND ((posted_ts IS NULL) OR (posted_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text))))
);--> statement-breakpoint
CREATE TABLE public.channel_summaries (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    version bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    fold_claimed_until timestamp with time zone,
    fold_tried_at timestamp with time zone,
    CONSTRAINT channel_summaries_version_check CHECK ((version >= 0))
);--> statement-breakpoint
CREATE TABLE public.channel_summary_line_sources (
    line_id uuid NOT NULL,
    input_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    speaker_kind text NOT NULL,
    speaker_id text NOT NULL,
    edited_at timestamp with time zone,
    thread_ts text,
    CONSTRAINT channel_summary_line_sources_slack_check CHECK (((team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.channel_summary_lines (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    origin_id uuid NOT NULL,
    text text NOT NULL,
    written_by_agent_id uuid NOT NULL,
    written_at timestamp with time zone DEFAULT now() NOT NULL,
    ordinal bigint NOT NULL,
    from_version bigint NOT NULL,
    to_version bigint,
    CONSTRAINT channel_summary_lines_text_check CHECK (((char_length(text) >= 1) AND (char_length(text) <= 2000))),
    CONSTRAINT channel_summary_lines_versions_check CHECK (((from_version >= 1) AND ((to_version IS NULL) OR (to_version > from_version))))
);--> statement-breakpoint
ALTER TABLE public.channel_summary_lines ALTER COLUMN ordinal ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.channel_summary_lines_ordinal_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);--> statement-breakpoint
CREATE TABLE public.channel_summary_versions (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    version bigint NOT NULL,
    made_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.checkpoint_bundle_verdicts (
    session_id uuid NOT NULL,
    revision integer NOT NULL,
    verdict_key text NOT NULL,
    prerequisite_revisions integer[] NOT NULL,
    verified_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.checkpoint_file_changes (
    session_id uuid NOT NULL,
    revision integer NOT NULL,
    "position" integer NOT NULL,
    path text NOT NULL,
    previous_path text,
    additions integer,
    deletions integer,
    "binary" boolean NOT NULL,
    untracked boolean NOT NULL,
    CONSTRAINT checkpoint_file_changes_counts_check CHECK ((((additions IS NULL) = (deletions IS NULL)) AND ((additions IS NULL) OR ((additions >= 0) AND (deletions >= 0) AND (NOT "binary") AND (NOT untracked))))),
    CONSTRAINT checkpoint_file_changes_path_check CHECK (((char_length(path) BETWEEN 1 AND 512) AND ((previous_path IS NULL) OR ((char_length(previous_path) >= 1) AND (char_length(previous_path) <= 512))))),
    CONSTRAINT checkpoint_file_changes_position_check CHECK ((("position" >= 0) AND ("position" < 200)))
);--> statement-breakpoint
CREATE TABLE public.checkpoint_output_objects (
    session_id uuid NOT NULL,
    object_key text NOT NULL,
    bytes bigint NOT NULL,
    live_refs integer NOT NULL,
    first_at timestamp with time zone NOT NULL,
    released_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.checkpoint_output_totals (
    scope text NOT NULL,
    kept_bytes bigint NOT NULL,
    CONSTRAINT checkpoint_output_totals_kept_nonneg CHECK ((kept_bytes >= 0))
);--> statement-breakpoint
CREATE TABLE public.checkpoint_outputs (
    session_id uuid NOT NULL,
    revision integer NOT NULL,
    object_key text NOT NULL,
    bytes bigint NOT NULL,
    CONSTRAINT checkpoint_outputs_bytes_nonneg CHECK ((bytes >= 0))
);--> statement-breakpoint
CREATE TABLE public.checkpoint_restore_check (
    id bigint NOT NULL,
    session_id uuid NOT NULL,
    revision integer NOT NULL,
    manifest_sha256 text NOT NULL,
    candidates_digest text NOT NULL,
    image_digest text NOT NULL,
    image_runtime jsonb NOT NULL,
    outcome text NOT NULL,
    detail text,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checkpoint_restore_check_outcome_check CHECK ((outcome = ANY (ARRAY['ok'::text, 'mismatch'::text, 'error'::text])))
);--> statement-breakpoint
ALTER TABLE public.checkpoint_restore_check ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.checkpoint_restore_check_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);--> statement-breakpoint
CREATE TABLE public.checkpoints (
    session_id uuid NOT NULL,
    revision integer NOT NULL,
    manifest_ref text NOT NULL,
    manifest_sha256 text NOT NULL,
    turn_id bigint,
    committed_at timestamp with time zone DEFAULT now() NOT NULL,
    manifest_version text,
    versions_held boolean DEFAULT false NOT NULL,
    parent_revision integer,
    collected_at timestamp with time zone,
    transcript_bytes bigint,
    model text,
    objects_purged_at timestamp with time zone,
    outputs_recorded boolean DEFAULT false NOT NULL,
    runtime_engine text,
    runtime_sdk_version text,
    runtime_cli_version text,
    runtime_profile_sha256 text,
    runtime_profile_scheme integer,
    outputs_digest text,
    attempt_id text,
    changed_files integer,
    lines_added integer,
    lines_deleted integer,
    context_retired_at timestamp with time zone,
    remote_base_commit text
);--> statement-breakpoint
CREATE TABLE public.code_channels (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    session_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    origin_link_id uuid NOT NULL,
    origin_channel_id text NOT NULL,
    origin_thread_ts text NOT NULL,
    origin_private boolean NOT NULL,
    requested_by uuid,
    requested_slack_user_id text NOT NULL,
    locale text NOT NULL,
    state text DEFAULT 'asked'::text NOT NULL,
    refusal text,
    channel_id text,
    conversation_id uuid,
    link_id uuid,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    opened_at timestamp with time zone,
    told_at timestamp with time zone,
    ended_at timestamp with time zone,
    archived_at timestamp with time zone,
    pull_request_shown text,
    CONSTRAINT code_channels_open_check CHECK (((state = ANY (ARRAY['asked'::text, 'refused'::text])) OR ((channel_id IS NOT NULL) AND (conversation_id IS NOT NULL) AND (link_id IS NOT NULL) AND (opened_at IS NOT NULL)))),
    CONSTRAINT code_channels_refusal_check CHECK ((((state = 'refused'::text) = (refusal IS NOT NULL)) AND ((refusal IS NULL) OR (refusal = ANY (ARRAY['not_approved'::text, 'disabled'::text, 'shared'::text, 'direct'::text, 'private_session'::text, 'restricted'::text, 'user_not_enabled'::text, 'kind_unknown'::text, 'no_thread'::text, 'ended'::text, 'not_permitted'::text, 'open_failed'::text]))))),
    CONSTRAINT code_channels_state_check CHECK ((state = ANY (ARRAY['asked'::text, 'open'::text, 'refused'::text, 'ended'::text, 'archived'::text, 'returned'::text])))
);--> statement-breakpoint
CREATE TABLE public.control_intents (
    id uuid NOT NULL,
    session_id uuid NOT NULL,
    kind text NOT NULL,
    target_turn_id bigint,
    attempt_id text,
    receipt_id uuid NOT NULL,
    issued_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT control_intents_interrupt_target_check CHECK (((kind <> 'interrupt'::text) OR ((target_turn_id IS NOT NULL) AND (attempt_id IS NOT NULL)))),
    CONSTRAINT control_intents_kind_check CHECK ((kind = ANY (ARRAY['interrupt'::text, 'pause'::text, 'terminate'::text])))
);--> statement-breakpoint
CREATE TABLE public.conversation_calls (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    root_kind text NOT NULL,
    requester_user_id uuid,
    connection_id text NOT NULL,
    path text NOT NULL,
    model text NOT NULL,
    max_tokens integer NOT NULL,
    max_request_bytes integer NOT NULL,
    state text DEFAULT 'reserved'::text NOT NULL,
    exchange_id text,
    expires_at timestamp with time zone NOT NULL,
    usage jsonb,
    cost_usd numeric(14,6),
    tokens bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    unknown_at timestamp with time zone,
    conversation_id uuid,
    topic_id uuid,
    call_class text,
    release_id text,
    call_key text,
    attempt integer,
    conversation_turn_id uuid,
    reserve_priced_by text,
    priced_by text,
    asked_again boolean,
    admin_zeroed boolean DEFAULT false NOT NULL,
    CONSTRAINT conversation_calls_call_class_check CHECK ((call_class = ANY (ARRAY['m1'::text, 'm2'::text, 'summary'::text]))),
    CONSTRAINT conversation_calls_call_key_check CHECK (
CASE
    WHEN (call_key IS NULL) THEN ((conversation_id IS NULL) AND (topic_id IS NULL) AND (call_class IS NULL) AND (release_id IS NULL) AND (attempt IS NULL))
    ELSE ((conversation_id IS NOT NULL) AND (call_class IS NOT NULL) AND (attempt IS NOT NULL) AND (attempt >= 1) AND (call_key ~ (('^[A-Za-z0-9_-]{1,128}:'::text || call_class) || '$'::text)))
END),
    CONSTRAINT conversation_calls_conversation_turn_check CHECK (((conversation_turn_id IS NULL) OR COALESCE((call_class = 'm2'::text), false))),
    CONSTRAINT conversation_calls_limits_check CHECK (((max_tokens > 0) AND (max_request_bytes > 0))),
    CONSTRAINT conversation_calls_nonneg_check CHECK (((cost_usd >= (0)::numeric) AND (cost_usd <> 'NaN'::numeric) AND ((tokens >= 0) AND (tokens <= '9007199254740991'::bigint)))),
    CONSTRAINT conversation_calls_priced_by_check CHECK (((reserve_priced_by = ANY (ARRAY['table'::text, 'admin'::text, 'litellm'::text, 'unknown'::text, 'unmetered'::text])) AND (priced_by = ANY (ARRAY['table'::text, 'admin'::text, 'litellm'::text, 'unknown'::text, 'unmetered'::text])))),
    CONSTRAINT conversation_calls_root_kind_check CHECK ((root_kind = ANY (ARRAY['user'::text, 'key'::text, 'slack_bot'::text, 'none'::text]))),
    CONSTRAINT conversation_calls_settled_check CHECK (((state = 'settled'::text) = ((cost_usd IS NOT NULL) AND (tokens IS NOT NULL)))),
    CONSTRAINT conversation_calls_state_check CHECK ((state = ANY (ARRAY['reserved'::text, 'in_flight'::text, 'settled'::text, 'released'::text, 'resolved'::text, 'timed_out'::text]))),
    CONSTRAINT conversation_calls_state_columns_check CHECK (
CASE state
    WHEN 'reserved'::text THEN ((exchange_id IS NULL) AND (started_at IS NULL) AND (ended_at IS NULL) AND (usage IS NULL))
    WHEN 'in_flight'::text THEN ((exchange_id IS NOT NULL) AND (started_at IS NOT NULL) AND (ended_at IS NULL) AND (usage IS NULL))
    WHEN 'settled'::text THEN ((exchange_id IS NOT NULL) AND (started_at IS NOT NULL) AND (ended_at IS NOT NULL) AND (usage IS NOT NULL))
    WHEN 'resolved'::text THEN ((exchange_id IS NOT NULL) AND (started_at IS NOT NULL) AND (ended_at IS NOT NULL) AND (usage IS NULL))
    WHEN 'timed_out'::text THEN ((exchange_id IS NOT NULL) AND (started_at IS NOT NULL) AND (ended_at IS NOT NULL) AND (usage IS NULL))
    ELSE ((exchange_id IS NULL) AND (started_at IS NULL) AND (ended_at IS NOT NULL) AND (usage IS NULL))
END)
);--> statement-breakpoint
CREATE TABLE public.conversation_engagements (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    kind text NOT NULL,
    session_id uuid,
    conversation_turn_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT conversation_engagements_kind_check CHECK ((kind = ANY (ARRAY['mention'::text, 'reply'::text, 'bound'::text, 'proactive'::text]))),
    CONSTRAINT conversation_engagements_slack_check CHECK (((team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text))),
    CONSTRAINT conversation_engagements_target_check CHECK ((num_nonnulls(session_id, conversation_turn_id) = 1))
);--> statement-breakpoint
CREATE TABLE public.conversation_follow_ups (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    topic_id uuid NOT NULL,
    armed_turn_id uuid NOT NULL,
    asked_by_kind text NOT NULL,
    asked_by_id text NOT NULL,
    source_ts text NOT NULL,
    due_at timestamp with time zone NOT NULL,
    note text,
    state text NOT NULL,
    end_reason text,
    ended_by_user_id uuid,
    woken_turn_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    held_at timestamp with time zone,
    rearmed_from uuid,
    CONSTRAINT conversation_follow_ups_asked_by_check CHECK (((asked_by_kind = ANY (ARRAY['user'::text, 'slack_user'::text])) AND ((char_length(asked_by_id) >= 1) AND (char_length(asked_by_id) <= 128)))),
    CONSTRAINT conversation_follow_ups_end_reason_check CHECK (((end_reason IS NULL) OR (end_reason = ANY (ARRAY['cancelled_by_person'::text, 'cancelled_by_agent'::text, 'arming_turn_unfinished'::text, 'source_deleted'::text, 'agent_stopped'::text, 'no_admin'::text, 'channel_unreachable'::text, 'channel_shared'::text, 'sharing_unconfirmed'::text, 'conversation_off'::text, 'budget_refused'::text, 'provider_refused'::text, 'waits_for_person'::text, 'server_down'::text, 'thread_quiet'::text, 'restarted'::text])))),
    CONSTRAINT conversation_follow_ups_note_check CHECK (((note IS NULL) OR ((char_length(note) >= 1) AND (char_length(note) <= 4000)))),
    CONSTRAINT conversation_follow_ups_shape_check CHECK (((due_at > created_at) AND ((ended_by_user_id IS NULL) OR (NOT (end_reason IS DISTINCT FROM 'cancelled_by_person'::text))) AND ((held_at IS NOT NULL) = (state = 'held'::text)) AND
CASE state
    WHEN 'pending'::text THEN ((note IS NOT NULL) AND (end_reason IS NULL) AND (ended_at IS NULL))
    WHEN 'held'::text THEN ((note IS NOT NULL) AND (end_reason IS NOT NULL) AND (end_reason = ANY (ARRAY['waits_for_person'::text, 'thread_quiet'::text])) AND (ended_at IS NULL))
    WHEN 'woken'::text THEN ((note IS NULL) AND (end_reason IS NULL) AND (ended_at IS NOT NULL) AND (woken_turn_id IS NOT NULL))
    WHEN 'replaced'::text THEN ((note IS NULL) AND (end_reason IS NULL) AND (ended_at IS NOT NULL))
    WHEN 'cancelled'::text THEN ((note IS NULL) AND (end_reason IS NOT NULL) AND (end_reason = ANY (ARRAY['cancelled_by_person'::text, 'cancelled_by_agent'::text])) AND (ended_at IS NOT NULL))
    ELSE (((note IS NULL) OR (end_reason = 'restarted'::text)) AND (end_reason IS NOT NULL) AND (end_reason <> ALL (ARRAY['cancelled_by_person'::text, 'cancelled_by_agent'::text])) AND (ended_at IS NOT NULL))
END)),
    CONSTRAINT conversation_follow_ups_source_check CHECK ((source_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)),
    CONSTRAINT conversation_follow_ups_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'woken'::text, 'cancelled'::text, 'replaced'::text, 'dropped'::text, 'held'::text])))
);--> statement-breakpoint
CREATE TABLE public.conversation_hide_requests (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    session_id uuid,
    topic_id uuid,
    state text NOT NULL,
    reason text,
    requested_by_user_id uuid NOT NULL,
    requested_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    settled_by_user_id uuid,
    CONSTRAINT conversation_hide_requests_value_check CHECK (((state = ANY (ARRAY['waiting'::text, 'hidden'::text, 'refused'::text, 'cancelled'::text])) AND ((reason IS NULL) OR (reason = ANY (ARRAY['sensitive'::text, 'mistake'::text, 'other'::text]))) AND (num_nonnulls(session_id, topic_id) > 0) AND ((state = 'waiting'::text) = (settled_at IS NULL)) AND ((settled_at IS NOT NULL) OR (settled_by_user_id IS NULL))))
);--> statement-breakpoint
CREATE TABLE public.conversation_inputs (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    topic_id uuid NOT NULL,
    seq integer NOT NULL,
    slack_team_id text,
    slack_channel_id text,
    slack_ts text,
    requester_kind text NOT NULL,
    requester_id text NOT NULL,
    turn_id bigint,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    client_message_id text,
    body text,
    slack_mirror text,
    buffer_expires_at timestamp with time zone,
    conversation_turn_id uuid,
    body_sha256 bytea,
    judgment_batch_id uuid,
    body_edited_at timestamp with time zone,
    not_started_reason text,
    CONSTRAINT conversation_inputs_judgment_batch_check CHECK (((judgment_batch_id IS NULL) OR (buffer_expires_at IS NOT NULL))),
    CONSTRAINT conversation_inputs_not_started_reason_check CHECK (((not_started_reason IS NULL) OR ((client_message_id IS NOT NULL) AND (not_started_reason = ANY (ARRAY['agent_deleted'::text, 'agent_archived'::text, 'agent_paused'::text, 'dm_off'::text, 'rollout_not_on'::text, 'no_active_release'::text, 'connection_unavailable'::text, 'too_long'::text]))))),
    CONSTRAINT conversation_inputs_origin_check CHECK ((((client_message_id IS NULL) AND (body IS NULL) AND (slack_mirror IS NULL) AND (turn_id IS NOT NULL) AND (buffer_expires_at IS NULL) AND (conversation_turn_id IS NULL) AND (body_sha256 IS NULL)) OR ((client_message_id IS NOT NULL) AND (client_message_id ~ '^[A-Za-z0-9_-]{1,128}$'::text) AND (requester_kind = 'user'::text) AND (slack_mirror IS NOT NULL) AND (slack_mirror = ANY (ARRAY['not_target'::text, 'pending'::text, 'unconfirmed'::text])) AND (buffer_expires_at IS NULL) AND (((body IS NOT NULL) AND (conversation_turn_id IS NULL) AND (body_sha256 IS NULL)) OR ((conversation_turn_id IS NOT NULL) AND (body_sha256 IS NOT NULL) AND (octet_length(body_sha256) = 32)))) OR ((buffer_expires_at IS NOT NULL) AND (client_message_id IS NULL) AND (slack_mirror IS NULL) AND (turn_id IS NULL) AND (body IS NOT NULL) AND (slack_ts IS NOT NULL) AND (requester_kind = 'slack_user'::text) AND (conversation_turn_id IS NULL) AND (body_sha256 IS NULL)))),
    CONSTRAINT conversation_inputs_seq_check CHECK ((seq > 0)),
    CONSTRAINT conversation_inputs_slack_check CHECK ((((slack_team_id IS NULL) AND (slack_channel_id IS NULL) AND (slack_ts IS NULL)) OR ((slack_team_id IS NOT NULL) AND (slack_channel_id IS NOT NULL) AND (slack_ts IS NOT NULL) AND (slack_team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text))))
);--> statement-breakpoint
CREATE TABLE public.conversation_judgments (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    grade text NOT NULL,
    slack_team_id text NOT NULL,
    slack_channel_id text NOT NULL,
    refs text[] NOT NULL,
    sources jsonb,
    judgment_batch_id uuid,
    input_id uuid,
    release_id text,
    call_key text,
    attempts integer DEFAULT 0 NOT NULL,
    prompt_version integer NOT NULL,
    outcome text,
    decision text,
    reason text,
    rule_decision text,
    rule_reason text,
    claimed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    judged_at timestamp with time zone,
    summary text,
    target_ts text,
    turn_id uuid,
    answer text,
    work_session_id uuid,
    waiting_until timestamp with time zone,
    task_reply_kind text,
    start_result text,
    answer_due_at timestamp with time zone,
    answer_resume text,
    CONSTRAINT conversation_judgments_answer_check CHECK ((((target_ts IS NULL) OR (((outcome = ANY (ARRAY['judged'::text, 'failed'::text])) AND (decision = 'speak'::text) AND (target_ts = ANY (refs))) IS TRUE)) AND ((turn_id IS NULL) OR (target_ts IS NOT NULL)) AND ((answer IS NULL) OR ((target_ts IS NOT NULL) AND (answer = ANY (ARRAY['replied'::text, 'no_reply'::text, 'no_decision'::text, 'budget_refused'::text, 'source_deleted'::text, 'channel_stopped'::text, 'not_started'::text])))))),
    CONSTRAINT conversation_judgments_answer_resume_check CHECK ((answer_resume = ANY (ARRAY['judged_again'::text, 'too_late'::text, 'source_deleted'::text, 'text_gone'::text, 'sent_again'::text, 'unconfirmed'::text, 'stopped'::text]))),
    CONSTRAINT conversation_judgments_call_check CHECK (((attempts >= 0) AND ((call_key IS NULL) OR (call_key ~ '^[A-Za-z0-9_-]{1,128}:m1$'::text)) AND ((attempts = 0) OR (call_key IS NOT NULL)))),
    CONSTRAINT conversation_judgments_grade_check CHECK ((grade = ANY (ARRAY['buffer_m1'::text, 'm1'::text, 'm1_to_task'::text, 'm1_engaged'::text]))),
    CONSTRAINT conversation_judgments_rule_check CHECK (
CASE
    WHEN (grade = 'buffer_m1'::text) THEN ((rule_decision IS NULL) AND (rule_reason IS NULL) AND (outcome IS NOT NULL))
    ELSE ((rule_decision = ANY (ARRAY['reply'::text, 'skip'::text, 'none'::text])) AND (rule_reason = ANY (ARRAY['addressed_to_other_user'::text, 'default_reply'::text, 'stray_reply'::text])) AND ((rule_decision = 'none'::text) = (grade = 'm1_engaged'::text)))
END),
    CONSTRAINT conversation_judgments_slack_check CHECK (((slack_team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND
CASE
    WHEN (outcome = 'voided'::text) THEN ((cardinality(refs) = 0) AND (sources IS NULL) AND (input_id IS NULL))
    ELSE (cardinality(refs) >= 1)
END)),
    CONSTRAINT conversation_judgments_start_result_check CHECK (((start_result IS NULL) OR ((start_result = ANY (ARRAY['started'::text, 'expired'::text, 'already_started'::text, 'refused'::text, 'unavailable'::text])) AND (NOT (task_reply_kind IS DISTINCT FROM 'start'::text))))),
    CONSTRAINT conversation_judgments_summary_check CHECK (((summary IS NULL) OR ((summary = ANY (ARRAY['written'::text, 'skipped'::text, 'copied'::text, 'invalid'::text, 'lost'::text, 'channel_gone'::text])) AND (grade = 'buffer_m1'::text) AND (outcome = 'judged'::text)))),
    CONSTRAINT conversation_judgments_task_reply_kind_check CHECK (((task_reply_kind IS NULL) OR ((task_reply_kind = ANY (ARRAY['btw'::text, 'tell'::text, 'start'::text])) AND ((task_reply_kind = 'start'::text) = (grade = 'm1_engaged'::text)) AND (grade = ANY (ARRAY['m1_to_task'::text, 'm1_engaged'::text])) AND (outcome = 'judged'::text) AND (decision = 'speak'::text)))),
    CONSTRAINT conversation_judgments_verdict_check CHECK ((
CASE outcome
    WHEN 'judged'::text THEN ((decision = ANY (ARRAY['speak'::text, 'quiet'::text])) AND ((reason = ANY (ARRAY['not_for_agent'::text, 'human_conversation'::text, 'already_handled'::text, 'out_of_scope'::text, 'needs_agent'::text, 'unclear'::text])) OR ((decision = 'quiet'::text) AND (reason = 'invalid_target'::text))))
    WHEN 'not_called'::text THEN ((decision = 'quiet'::text) AND (reason = ANY (ARRAY['addressed_to_other_agent'::text, 'budget_refused'::text, 'concurrency_limited'::text, 'rate_limited'::text, 'input_too_large'::text, 'no_active_release'::text, 'model_unavailable'::text])))
    WHEN 'failed'::text THEN ((reason = ANY (ARRAY['timed_out'::text, 'unreachable'::text, 'provider_error'::text, 'malformed'::text])) AND ((decision = 'quiet'::text) OR ((decision = 'speak'::text) AND (reason = 'malformed'::text) AND (grade = ANY (ARRAY['m1'::text, 'm1_engaged'::text])))))
    WHEN 'voided'::text THEN ((decision IS NULL) AND (reason = ANY (ARRAY['voided_by_delete'::text, 'voided_by_edit'::text])))
    ELSE ((outcome IS NULL) AND (decision IS NULL) AND (reason IS NULL))
END AND ((outcome IS NULL) = (judged_at IS NULL))))
);--> statement-breakpoint
CREATE TABLE public.conversation_repository_read_tallies (
    tool text NOT NULL,
    outcome text NOT NULL,
    count bigint NOT NULL,
    CONSTRAINT conversation_repository_read_tallies_count_check CHECK ((count > 0)),
    CONSTRAINT conversation_repository_read_tallies_outcome_check CHECK ((outcome = ANY (ARRAY['read'::text, 'tool_not_allowed'::text, 'channel_not_bound'::text, 'external_shared_channel'::text, 'audience_unconfirmed'::text, 'private_repository'::text, 'blocked_path'::text, 'repository_not_allowed'::text, 'github_disabled'::text, 'ci_read_disabled'::text, 'not_found'::text, 'unavailable'::text]))),
    CONSTRAINT conversation_repository_read_tallies_tool_check CHECK ((tool = ANY (ARRAY['list_repositories'::text, 'read_repository_tree'::text, 'read_repository_file'::text, 'read_pull_request'::text, 'read_pull_request_files'::text, 'read_ci_status'::text, 'read_ci_log'::text])))
);--> statement-breakpoint
CREATE TABLE public.conversation_runtime_reports (
    id boolean DEFAULT true NOT NULL,
    turns_at_once integer,
    reported_at timestamp with time zone NOT NULL,
    CONSTRAINT conversation_runtime_reports_single_row_check CHECK (id),
    CONSTRAINT conversation_runtime_reports_turns_at_once_check CHECK ((turns_at_once >= 1))
);--> statement-breakpoint
CREATE TABLE public.conversation_runtime_tokens (
    id uuid NOT NULL,
    seat text NOT NULL,
    token_hash bytea NOT NULL,
    origin text NOT NULL,
    enrolled_via text,
    pod_uid uuid,
    runtime_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    first_used_at timestamp with time zone,
    turns_at_once integer,
    reported_at timestamp with time zone,
    revoked_at timestamp with time zone,
    revoke_reason text,
    CONSTRAINT conversation_runtime_tokens_enrolled_via_check CHECK ((((enrolled_via IS NULL) AND (pod_uid IS NULL)) OR ((enrolled_via IS NOT NULL) AND (enrolled_via = ANY (ARRAY['kubernetes'::text, 'socket'::text])) AND ((enrolled_via = 'kubernetes'::text) = (pod_uid IS NOT NULL))))),
    CONSTRAINT conversation_runtime_tokens_origin_check CHECK (((origin = ANY (ARRAY['enrolled'::text, 'env'::text])) AND ((origin = 'enrolled'::text) = (enrolled_via IS NOT NULL)) AND ((origin = 'enrolled'::text) = (runtime_id IS NOT NULL)))),
    CONSTRAINT conversation_runtime_tokens_revoke_reason_check CHECK (((revoke_reason IS NULL) OR ((revoke_reason = ANY (ARRAY['reenrolled'::text, 'left'::text, 'operator'::text, 'misuse'::text])) AND (revoked_at IS NOT NULL)))),
    CONSTRAINT conversation_runtime_tokens_seat_check CHECK (((char_length(seat) >= 1) AND (char_length(seat) <= 253))),
    CONSTRAINT conversation_runtime_tokens_turns_at_once_check CHECK ((turns_at_once >= 1))
);--> statement-breakpoint
CREATE TABLE public.conversation_topics (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    conversation_kind text NOT NULL,
    slack_team_id text,
    slack_channel_id text,
    slack_thread_ts text,
    channel_team_id text GENERATED ALWAYS AS (
CASE
    WHEN (conversation_kind = 'channel'::text) THEN slack_team_id
    ELSE NULL::text
END) STORED,
    channel_channel_id text GENERATED ALWAYS AS (
CASE
    WHEN (conversation_kind = 'channel'::text) THEN slack_channel_id
    ELSE NULL::text
END) STORED,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    muted_at timestamp with time zone,
    CONSTRAINT conversation_topics_slack_check CHECK ((((slack_team_id IS NULL) AND (slack_channel_id IS NULL) AND (slack_thread_ts IS NULL)) OR ((slack_team_id IS NOT NULL) AND (slack_channel_id IS NOT NULL) AND (slack_thread_ts IS NOT NULL) AND (slack_team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_thread_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text))))
);--> statement-breakpoint
CREATE TABLE public.conversation_turn_channel_reads (
    turn_id uuid NOT NULL,
    team_id text,
    channel_id text,
    channel_name text,
    method text NOT NULL,
    since timestamp with time zone,
    until timestamp with time zone,
    posts integer NOT NULL,
    refused text,
    read_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT conversation_turn_channel_reads_channel_check CHECK ((((team_id IS NULL) = (channel_id IS NULL)) AND ((channel_id IS NOT NULL) OR ((refused IS NOT NULL) AND (channel_name IS NULL))) AND ((channel_id IS NULL) OR (refused IS NULL) OR (refused <> ALL (ARRAY['not_found'::text, 'private_elsewhere'::text]))) AND ((channel_name IS NULL) OR ((char_length(channel_name) >= 1) AND (char_length(channel_name) <= 80))))),
    CONSTRAINT conversation_turn_channel_reads_method_check CHECK ((method = ANY (ARRAY['history'::text, 'search'::text]))),
    CONSTRAINT conversation_turn_channel_reads_period_check CHECK ((((since IS NULL) = (until IS NULL)) AND (posts >= 0))),
    CONSTRAINT conversation_turn_channel_reads_refused_check CHECK ((refused = ANY (ARRAY['not_found'::text, 'private_elsewhere'::text, 'not_in_channel'::text, 'outsiders_here'::text, 'channel_off'::text, 'external_shared'::text, 'sharing_unconfirmed'::text, 'unavailable'::text, 'search_off'::text, 'search_call_again'::text, 'search_rate_limited'::text, 'withheld'::text, 'answer_late'::text])))
);--> statement-breakpoint
CREATE TABLE public.conversation_turn_permits (
    turn_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    root_kind text NOT NULL,
    requester_user_id uuid,
    connection_id text NOT NULL,
    path text NOT NULL,
    model text NOT NULL,
    max_tokens integer NOT NULL,
    max_request_bytes integer NOT NULL,
    call_key text NOT NULL,
    calls integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    refusal text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    tool_calls integer DEFAULT 0 NOT NULL,
    thread_reads integer DEFAULT 0 NOT NULL,
    refused_by text,
    unknown_price_too boolean,
    waited_on_provider boolean DEFAULT false NOT NULL,
    call_too_large boolean DEFAULT false NOT NULL,
    read_tools text[] DEFAULT '{}'::text[],
    refused_reserve_cost_usd numeric(14,6),
    repository_reads_closed_at timestamp with time zone,
    refused_budget_left_usd numeric(14,6),
    read_internal boolean DEFAULT false NOT NULL,
    refused_budget_held boolean,
    budget_waiting boolean,
    CONSTRAINT conversation_turn_permits_limits_check CHECK (((max_tokens >= 1) AND (max_request_bytes >= 1) AND (calls >= 0) AND (call_key ~ '^[A-Za-z0-9_-]{1,128}:m2$'::text))),
    CONSTRAINT conversation_turn_permits_refusal_check CHECK ((refusal = ANY (ARRAY['budget'::text, 'concurrency'::text, 'turn_limit'::text]))),
    CONSTRAINT conversation_turn_permits_refused_by_check CHECK ((refused_by = ANY (ARRAY['budget'::text, 'unknown_price_tokens'::text, 'budget_zero'::text]))),
    CONSTRAINT conversation_turn_permits_root_kind_check CHECK ((root_kind = ANY (ARRAY['user'::text, 'key'::text, 'slack_bot'::text, 'none'::text]))),
    CONSTRAINT conversation_turn_permits_tool_counts_check CHECK (((tool_calls >= 0) AND (thread_reads >= 0)))
);--> statement-breakpoint
CREATE TABLE public.conversation_turn_queue (
    turn_id uuid NOT NULL,
    input_id uuid NOT NULL,
    attempt integer NOT NULL,
    topic_id uuid NOT NULL,
    seq bigint NOT NULL,
    state text NOT NULL,
    take_by timestamp with time zone NOT NULL,
    take_ms integer NOT NULL,
    usable_until timestamp with time zone,
    turn_nonce bytea,
    turn_ciphertext bytea,
    lease_id uuid,
    runtime_id uuid,
    lease_expires_at timestamp with time zone,
    outcome jsonb,
    ended_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    input_kept_until timestamp with time zone,
    priority_class text,
    requester_kind text,
    requester_id text,
    input_unanswered_at timestamp with time zone,
    lease_ends_by timestamp with time zone,
    runtime_token_id uuid,
    search_pass text,
    CONSTRAINT conversation_turn_queue_priority_check CHECK ((((priority_class IS NULL) = (requester_kind IS NULL)) AND ((requester_kind IS NULL) = (requester_id IS NULL)) AND ((priority_class IS NULL) OR (priority_class = ANY (ARRAY['called'::text, 'engaged'::text, 'overheard'::text, 'scheduled'::text]))))),
    CONSTRAINT conversation_turn_queue_state_check CHECK (((attempt >= 1) AND (take_ms >= 0) AND
CASE state
    WHEN 'queued'::text THEN ((turn_nonce IS NOT NULL) AND (turn_ciphertext IS NOT NULL) AND (lease_id IS NULL) AND (runtime_id IS NULL) AND (lease_expires_at IS NULL) AND (outcome IS NULL) AND (ended_at IS NULL))
    WHEN 'leased'::text THEN (((turn_nonce IS NULL) = (turn_ciphertext IS NULL)) AND ((turn_nonce IS NULL) OR (input_kept_until IS NOT NULL)) AND (lease_id IS NOT NULL) AND (runtime_id IS NOT NULL) AND (lease_expires_at IS NOT NULL) AND (outcome IS NULL) AND (ended_at IS NULL))
    WHEN 'ended'::text THEN (((turn_nonce IS NULL) = (turn_ciphertext IS NULL)) AND ((turn_nonce IS NULL) OR (input_kept_until IS NOT NULL)) AND ((lease_id IS NULL) = (runtime_id IS NULL)) AND ((lease_id IS NULL) = (lease_expires_at IS NULL)) AND (outcome IS NOT NULL) AND (ended_at IS NOT NULL))
    WHEN 'forgotten'::text THEN (((turn_nonce IS NULL) = (turn_ciphertext IS NULL)) AND ((turn_nonce IS NULL) OR (input_kept_until IS NOT NULL)) AND ((lease_id IS NULL) = (runtime_id IS NULL)) AND ((lease_id IS NULL) = (lease_expires_at IS NULL)) AND (outcome IS NULL) AND (ended_at IS NOT NULL))
    ELSE false
END))
);--> statement-breakpoint
CREATE SEQUENCE public.conversation_turn_queue_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
ALTER SEQUENCE public.conversation_turn_queue_seq_seq OWNED BY public.conversation_turn_queue.seq;--> statement-breakpoint
CREATE TABLE public.conversation_turn_repository_reads (
    turn_id uuid NOT NULL,
    repository text NOT NULL,
    kind text NOT NULL,
    path text,
    number bigint,
    commit_sha text,
    read_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT conversation_turn_repository_reads_kind_check CHECK ((kind = ANY (ARRAY['tree'::text, 'file'::text, 'pull_request'::text, 'ci_status'::text, 'ci_log'::text]))),
    CONSTRAINT conversation_turn_repository_reads_place_check CHECK (((char_length(repository) BETWEEN 1 AND 128) AND ((path IS NULL) OR (char_length(path) <= 1024)) AND ((number IS NULL) OR (number > 0)) AND ((commit_sha IS NULL) OR (commit_sha ~ '^[0-9a-f]{40}$'::text)))),
    CONSTRAINT conversation_turn_repository_reads_shape_check CHECK (
CASE kind
    WHEN 'tree'::text THEN ((path IS NOT NULL) AND (number IS NULL) AND (commit_sha IS NOT NULL))
    WHEN 'file'::text THEN ((path IS NOT NULL) AND (path <> ''::text) AND (number IS NULL) AND (commit_sha IS NOT NULL))
    WHEN 'pull_request'::text THEN ((path IS DISTINCT FROM ''::text) AND (number IS NOT NULL) AND (commit_sha IS NULL))
    WHEN 'ci_status'::text THEN ((path IS NULL) AND (num_nonnulls(number, commit_sha) = 1))
    ELSE ((path IS NULL) AND (number IS NOT NULL) AND (commit_sha IS NULL))
END)
);--> statement-breakpoint
CREATE TABLE public.conversation_turn_sessions (
    turn_id uuid NOT NULL,
    session_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.conversation_turns (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    topic_id uuid,
    origin text NOT NULL,
    state text NOT NULL,
    requester_kind text NOT NULL,
    requester_id text NOT NULL,
    input_text text,
    decision text,
    decision_reason text,
    answer_text text,
    sources jsonb,
    release_id text,
    slack_installation_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    limit_reached text,
    limit_reached_by text,
    slack_status_reset_at timestamp with time zone,
    slack_status_claimed_at timestamp with time zone,
    task_draft jsonb,
    slack_subject jsonb,
    task_effect text,
    routed_session_id uuid,
    requeued_at timestamp with time zone,
    end_reason text,
    end_detail text,
    trace_context text,
    routine_draft jsonb,
    task_failures integer DEFAULT 0 NOT NULL,
    task_failed_at timestamp with time zone,
    given_up_at timestamp with time zone,
    given_up_by text,
    found_by_search jsonb,
    CONSTRAINT conversation_turns_decision_check CHECK ((decision = ANY (ARRAY['reply'::text, 'route_to_task'::text, 'spawn_task'::text, 'no_reply'::text, 'propose_task'::text, 'propose_routine'::text, 'introduce'::text, 'report_channel'::text]))),
    CONSTRAINT conversation_turns_end_reason_check CHECK ((((end_reason IS NULL) OR ((state = 'no_decision'::text) AND (end_reason = ANY (ARRAY['completed_no_decision'::text, 'engine_failed'::text, 'runtime_failed'::text, 'model_call_limit'::text, 'tool_call_limit'::text, 'time_limit'::text, 'interrupted'::text, 'not_taken'::text, 'stale'::text, 'lease_expired'::text, 'emergency_stopped'::text, 'rollout_lowered'::text, 'dm_turned_off'::text, 'not_queued'::text, 'budget'::text, 'concurrency'::text, 'gave_up_after_retries'::text])))) AND ((end_detail IS NULL) OR ((end_reason IS NOT NULL) AND (end_detail ~ '^[a-z0-9_]{1,64}$'::text))))),
    CONSTRAINT conversation_turns_limit_check CHECK ((((limit_reached IS NULL) = (limit_reached_by IS NULL)) AND ((limit_reached IS NULL) OR ((state = 'no_decision'::text) AND (limit_reached = ANY (ARRAY['model_call_limit'::text, 'tool_call_limit'::text, 'time_limit'::text])) AND (limit_reached_by = ANY (ARRAY['runner'::text, 'server'::text])))))),
    CONSTRAINT conversation_turns_origin_check CHECK ((origin = ANY (ARRAY['web_input'::text, 'm2'::text, 'routine_run'::text]))),
    CONSTRAINT conversation_turns_routine_check CHECK (((routine_draft IS NOT NULL) = (NOT (decision IS DISTINCT FROM 'propose_routine'::text)))),
    CONSTRAINT conversation_turns_shape_check CHECK (
CASE origin
    WHEN 'web_input'::text THEN ((state = 'received'::text) AND (input_text IS NOT NULL) AND (requester_kind = 'user'::text) AND (decision IS NULL) AND (decision_reason IS NULL) AND (answer_text IS NULL) AND (ended_at IS NULL))
    ELSE ((state <> 'received'::text) AND (input_text IS NULL) AND ((decision IS NOT NULL) = (state = 'decided'::text)) AND ((decision_reason IS NULL) OR (decision IS NOT NULL)) AND ((answer_text IS NULL) OR (decision IS NOT NULL)) AND ((ended_at IS NULL) = (state = 'running'::text)))
END),
    CONSTRAINT conversation_turns_state_check CHECK ((state = ANY (ARRAY['received'::text, 'running'::text, 'decided'::text, 'no_decision'::text, 'voided_by_delete'::text]))),
    CONSTRAINT conversation_turns_task_check CHECK ((((task_draft IS NULL) OR (NOT (decision IS DISTINCT FROM 'spawn_task'::text)) OR (NOT (decision IS DISTINCT FROM 'propose_task'::text))) AND ((routed_session_id IS NULL) OR (NOT (decision IS DISTINCT FROM 'route_to_task'::text))) AND ((task_effect IS NULL) OR ((NOT (decision IS DISTINCT FROM 'spawn_task'::text)) AND (task_effect = ANY (ARRAY['opened'::text, 'refused'::text, 'failed'::text, 'voided'::text]))) OR ((NOT (decision IS DISTINCT FROM 'route_to_task'::text)) AND (task_effect = ANY (ARRAY['routed'::text, 'refused'::text, 'failed'::text, 'voided'::text])) AND ((task_effect <> 'routed'::text) OR (routed_session_id IS NOT NULL))) OR ((NOT (decision IS DISTINCT FROM 'propose_task'::text)) AND (task_effect = ANY (ARRAY['proposed'::text, 'open_proposal'::text, 'open_work'::text, 'expired_without_new_signal'::text, 'rollout_not_on'::text, 'no_thread'::text, 'channel_mention_only'::text, 'muted'::text]))) OR ((NOT (decision IS DISTINCT FROM 'propose_routine'::text)) AND (task_effect = ANY (ARRAY['proposed'::text, 'no_run_left'::text, 'no_thread'::text, 'muted'::text])))))),
    CONSTRAINT conversation_turns_text_check CHECK ((((decision_reason IS NULL) OR ((char_length(decision_reason) >= 1) AND (char_length(decision_reason) <= 1000))) AND ((answer_text IS NULL) OR (char_length(answer_text) <= 16000))))
);--> statement-breakpoint
CREATE TABLE public.conversations (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    kind text NOT NULL,
    team_id text,
    channel_id text,
    person_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    channel_state text DEFAULT 'active'::text NOT NULL,
    channel_state_us bigint,
    channel_name text,
    channel_name_us bigint,
    records_deleted_at timestamp with time zone,
    records_deleted_by_user_id uuid,
    CONSTRAINT conversations_channel_name_check CHECK (((channel_name IS NULL) OR ((char_length(channel_name) >= 1) AND (char_length(channel_name) <= 80)))),
    CONSTRAINT conversations_channel_state_check CHECK (((channel_state = ANY (ARRAY['active'::text, 'archived'::text, 'deleted'::text])) AND ((kind = 'channel'::text) OR ((channel_state = 'active'::text) AND (channel_state_us IS NULL) AND (channel_name IS NULL) AND (channel_name_us IS NULL))))),
    CONSTRAINT conversations_kind_check CHECK ((kind = ANY (ARRAY['channel'::text, 'dm'::text]))),
    CONSTRAINT conversations_place_check CHECK ((((kind = 'channel'::text) AND (team_id IS NOT NULL) AND (channel_id IS NOT NULL) AND (person_user_id IS NULL)) OR ((kind = 'dm'::text) AND (person_user_id IS NOT NULL) AND (team_id IS NULL) AND (channel_id IS NULL)))),
    CONSTRAINT conversations_records_deleted_check CHECK (((records_deleted_by_user_id IS NULL) OR (records_deleted_at IS NOT NULL)))
);--> statement-breakpoint
CREATE TABLE public.credential_bindings (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    credential_ref text NOT NULL,
    target text NOT NULL,
    target_id uuid NOT NULL,
    bound_by uuid NOT NULL,
    bound_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT credential_bindings_ref_check CHECK ((credential_ref ~ '^[a-z0-9][a-z0-9._:/-]{0,127}$'::text)),
    CONSTRAINT credential_bindings_target_check CHECK ((target = 'agent_identity'::text))
);--> statement-breakpoint
CREATE TABLE public.deleted_sources (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    deleted_at timestamp with time zone NOT NULL,
    marked_at timestamp with time zone DEFAULT now() NOT NULL,
    reason text DEFAULT 'slack_deleted'::text NOT NULL,
    CONSTRAINT deleted_sources_reason_check CHECK ((reason = ANY (ARRAY['slack_deleted'::text, 'admin_deleted'::text])))
);--> statement-breakpoint
CREATE TABLE public.deletion_replay (
    id boolean DEFAULT true NOT NULL,
    served_by text NOT NULL,
    written_in text NOT NULL,
    replayed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT deletion_replay_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.edited_sources (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    edited_at timestamp with time zone NOT NULL,
    marked_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.egress_access_reporters (
    instance_id uuid NOT NULL,
    last_sequence bigint NOT NULL,
    reported_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.egress_accesses (
    id uuid NOT NULL,
    workspace_id uuid,
    agent_id uuid,
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    turn_id bigint,
    route text NOT NULL,
    route_ref text,
    host text NOT NULL,
    host_truncated boolean DEFAULT false NOT NULL,
    port integer NOT NULL,
    network text NOT NULL,
    first_allowed_at timestamp with time zone DEFAULT now() NOT NULL,
    last_at timestamp with time zone DEFAULT now() NOT NULL,
    connections bigint DEFAULT 0 NOT NULL,
    bytes_sent bigint DEFAULT 0 NOT NULL,
    bytes_received bigint DEFAULT 0 NOT NULL,
    allowed_by text,
    CONSTRAINT egress_accesses_host_check CHECK ((char_length(host) <= 253)),
    CONSTRAINT egress_accesses_network_check CHECK ((network = ANY (ARRAY['public'::text, 'private'::text]))),
    CONSTRAINT egress_accesses_port_check CHECK (((port >= 1) AND (port <= 65535))),
    CONSTRAINT egress_accesses_route_check CHECK (((route = ANY (ARRAY['forward'::text, 'repository'::text, 'packages'::text])) AND ((route = 'forward'::text) = (route_ref IS NULL)))),
    CONSTRAINT egress_accesses_totals_check CHECK (((connections >= 0) AND (bytes_sent >= 0) AND (bytes_received >= 0)))
);--> statement-breakpoint
CREATE TABLE public.egress_allow_request_agents (
    request_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    requested_by_user_id uuid,
    note text,
    first_denied_at timestamp with time zone NOT NULL,
    last_denied_at timestamp with time zone NOT NULL,
    recorded_denied_turns integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    denied_methods text[],
    CONSTRAINT egress_allow_request_agents_value_check CHECK (((recorded_denied_turns >= 1) AND (first_denied_at <= last_denied_at)))
);--> statement-breakpoint
CREATE TABLE public.egress_allow_requests (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    host text NOT NULL,
    port integer NOT NULL,
    state text NOT NULL,
    decided_by_user_id uuid,
    decided_at timestamp with time zone,
    scope text,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT egress_allow_requests_value_check CHECK (((port BETWEEN 1 AND 65535) AND (host <> ''::text) AND (state = ANY (ARRAY['open'::text, 'allowed'::text, 'returned'::text, 'cancelled'::text])) AND ((state = 'open'::text) = (decided_at IS NULL)) AND ((state = 'allowed'::text) = (scope IS NOT NULL)) AND ((scope IS NULL) OR (scope = ANY (ARRAY['workspace'::text, 'agent'::text]))) AND ((reason IS NULL) OR (state = 'returned'::text))))
);--> statement-breakpoint
CREATE TABLE public.egress_bundle_entries (
    id uuid NOT NULL,
    bundle_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind text DEFAULT 'allow'::text NOT NULL,
    host text NOT NULL,
    port integer NOT NULL,
    methods text[],
    path_patterns text[] DEFAULT '{}'::text[] NOT NULL,
    network text,
    source text DEFAULT 'console'::text NOT NULL,
    created_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT egress_bundle_entries_value_check CHECK (((((kind = 'allow'::text) AND (network IS NOT NULL) AND (network = ANY (ARRAY['public'::text, 'private'::text]))) OR ((kind = 'block'::text) AND (network IS NULL))) AND ((port >= 1) AND (port <= 65535)) AND (source = ANY (ARRAY['console'::text, 'env_import'::text])) AND (host <> ''::text) AND (host = lower(host)) AND (host !~ '[/ ]'::text) AND ((host !~ '[*]'::text) OR ((host ~ '^[*][.][^*]+[.][^*]+$'::text) AND (network = 'public'::text))) AND ((methods IS NULL) OR ((cardinality(methods) > 0) AND (methods <@ ARRAY['GET'::text, 'HEAD'::text, 'POST'::text, 'PUT'::text, 'PATCH'::text, 'DELETE'::text, 'OPTIONS'::text]))) AND ((cardinality(path_patterns) = 0) OR (''::text <> ALL (path_patterns)))))
);--> statement-breakpoint
CREATE TABLE public.egress_bundle_places (
    bundle_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid
);--> statement-breakpoint
CREATE TABLE public.egress_bundles (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    note text,
    created_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT egress_bundles_name_check CHECK ((name <> ''::text))
);--> statement-breakpoint
CREATE TABLE public.egress_cas (
    id uuid NOT NULL,
    state text NOT NULL,
    certificate bytea NOT NULL,
    fingerprint text NOT NULL,
    not_after timestamp with time zone NOT NULL,
    key_version integer,
    key_nonce bytea,
    key_ciphertext bytea,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    retired_at timestamp with time zone,
    CONSTRAINT egress_cas_value_check CHECK (((state = ANY (ARRAY['current'::text, 'next'::text, 'retired'::text])) AND ((state = 'retired'::text) = (retired_at IS NOT NULL)) AND ((state = 'retired'::text) = (key_ciphertext IS NULL)) AND ((key_ciphertext IS NULL) = (key_nonce IS NULL)) AND ((key_ciphertext IS NULL) = (key_version IS NULL))))
);--> statement-breakpoint
CREATE TABLE public.egress_denials (
    id uuid NOT NULL,
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    turn_id bigint,
    host text NOT NULL,
    port integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reason text,
    method text,
    hint text,
    host_truncated boolean DEFAULT false NOT NULL,
    count integer DEFAULT 1 NOT NULL,
    first_at timestamp with time zone,
    last_at timestamp with time zone,
    credential_route boolean DEFAULT false NOT NULL,
    connection_reason text,
    CONSTRAINT egress_denials_connection_reason_check CHECK (((connection_reason IS NULL) OR ((reason IS NULL) AND (connection_reason = ANY (ARRAY['not_connected'::text, 'foreign_key'::text, 'keyless'::text, 'key_rules'::text, 'look_around'::text, 'two_connections'::text, 'place'::text, 'no_key'::text, 'key_unusable'::text, 'github_read_only'::text, 'github_api_only'::text, 'github_unavailable'::text, 'access_lost'::text, 'budget_spent'::text]))))),
    CONSTRAINT egress_denials_port_check CHECK (((port >= 1) AND (port <= 65535))),
    CONSTRAINT egress_denials_reason_check CHECK ((((reason IS NULL) OR (reason = ANY (ARRAY['blocked'::text, 'method'::text, 'path'::text, 'traversal'::text, 'rule_error'::text, 'websocket'::text, 'tls_handshake_failed'::text, 'web_search_off'::text]))) AND ((method IS NULL) OR (method ~ '^[A-Za-z]{1,32}$'::text)) AND ((hint IS NULL) OR (hint = 'git_fetch'::text))))
);--> statement-breakpoint
CREATE TABLE public.egress_requests (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    turn_id bigint,
    requester_kind text,
    requester_id text,
    connection_id uuid,
    key_subject text,
    key_version integer,
    method text NOT NULL,
    host text NOT NULL,
    port integer NOT NULL,
    path text NOT NULL,
    path_truncated boolean DEFAULT false NOT NULL,
    allowed_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    status integer,
    bytes_sent bigint,
    bytes_received bigint,
    end_reason text,
    identity text,
    CONSTRAINT egress_requests_identity_check CHECK (((identity IS NULL) OR ((identity = 'github_app'::text) AND (connection_id IS NULL)))),
    CONSTRAINT egress_requests_value_check CHECK ((((key_subject IS NULL) = (key_version IS NULL)) AND ((port >= 1) AND (port <= 65535)) AND (char_length(host) <= 253) AND (octet_length(path) <= 2048)))
);--> statement-breakpoint
CREATE TABLE public.events (
    id bigint NOT NULL,
    session_id uuid NOT NULL,
    type text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    turn_id bigint,
    attempt_id text,
    source_sequence integer,
    occurred_at timestamp with time zone,
    neutral jsonb
);--> statement-breakpoint
CREATE SEQUENCE public.events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
ALTER SEQUENCE public.events_id_seq OWNED BY public.events.id;--> statement-breakpoint
CREATE TABLE public.execution_queue_samples (
    minute timestamp with time zone NOT NULL,
    sessions_in_line integer NOT NULL,
    execution_slots_used integer NOT NULL,
    execution_slot_limit integer NOT NULL,
    sessions_idle integer,
    sessions_failed integer,
    sessions_stopped integer,
    sessions_total integer
);--> statement-breakpoint
CREATE TABLE public.execution_seats (
    id boolean DEFAULT true NOT NULL,
    seats integer NOT NULL,
    basis text NOT NULL,
    memory_bytes bigint,
    cpus integer,
    seat_memory_bytes bigint,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT execution_seats_basis_check CHECK ((basis = ANY (ARRAY['configured'::text, 'default'::text, 'computed'::text]))),
    CONSTRAINT execution_seats_seats_check CHECK ((seats >= 0)),
    CONSTRAINT execution_seats_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.executions (
    id text NOT NULL,
    session_id uuid,
    backend text NOT NULL,
    provider_ref text,
    launch_operation_id text,
    generation integer NOT NULL,
    desired_state text NOT NULL,
    observed_state text NOT NULL,
    observed_at timestamp with time zone,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT executions_session_generation_check CHECK (((session_id IS NULL) = (generation = 0)))
);--> statement-breakpoint
CREATE TABLE public.extension_attachments (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scope text NOT NULL,
    agent_id uuid,
    bundle_id uuid,
    name text NOT NULL,
    mode text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    follows boolean DEFAULT false NOT NULL,
    pinned_before_approval boolean DEFAULT false NOT NULL,
    CONSTRAINT extension_attachments_follows_check CHECK ((((bundle_id IS NULL) = follows) AND ((NOT follows) OR (mode <> 'forbidden'::text)))),
    CONSTRAINT extension_attachments_mode_check CHECK ((mode = ANY (ARRAY['required'::text, 'forbidden'::text]))),
    CONSTRAINT extension_attachments_name_check CHECK ((name ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT extension_attachments_scope_check CHECK (((scope = ANY (ARRAY['workspace'::text, 'agent'::text])) AND ((scope = 'agent'::text) = (agent_id IS NOT NULL))))
);--> statement-breakpoint
CREATE TABLE public.extension_bundles (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    digest text NOT NULL,
    label text NOT NULL,
    source text NOT NULL,
    size_bytes integer NOT NULL,
    manifest jsonb NOT NULL,
    review text DEFAULT 'pending'::text NOT NULL,
    registered_by uuid,
    registered_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    version integer,
    archived_by uuid,
    archived_at timestamp with time zone,
    git jsonb,
    current boolean DEFAULT false NOT NULL,
    gate jsonb,
    gate_auto_approved boolean DEFAULT false NOT NULL,
    CONSTRAINT extension_bundles_archive_actor_check CHECK (((archived_by IS NULL) = (archived_at IS NULL))),
    CONSTRAINT extension_bundles_auto_review_check CHECK (((reviewed_at IS NULL) OR (reviewed_by IS NOT NULL) OR ((review = 'approved'::text) AND (git IS NOT NULL)) OR (review = 'superseded'::text))),
    CONSTRAINT extension_bundles_current_check CHECK (((NOT current) OR ((review = 'approved'::text) AND (archived_at IS NULL) AND (version IS NOT NULL)))),
    CONSTRAINT extension_bundles_digest_check CHECK ((digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT extension_bundles_git_approval_check CHECK (((NOT current) OR (git IS NULL) OR (reviewed_by IS NOT NULL) OR gate_auto_approved)),
    CONSTRAINT extension_bundles_git_check CHECK ((((git IS NULL) OR (source = 'github'::text)) AND ((registered_by IS NOT NULL) OR (git IS NOT NULL)))),
    CONSTRAINT extension_bundles_label_check CHECK (((char_length(label) >= 1) AND (char_length(label) <= 200))),
    CONSTRAINT extension_bundles_manifest_check CHECK ((jsonb_typeof(manifest) = 'object'::text)),
    CONSTRAINT extension_bundles_name_check CHECK ((name ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT extension_bundles_review_actor_check CHECK ((((review = 'pending'::text) = (reviewed_at IS NULL)) AND ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)))),
    CONSTRAINT extension_bundles_review_check CHECK ((review = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'superseded'::text]))),
    CONSTRAINT extension_bundles_size_check CHECK ((size_bytes > 0)),
    CONSTRAINT extension_bundles_source_check CHECK ((source = ANY (ARRAY['upload'::text, 'github'::text]))),
    CONSTRAINT extension_bundles_version_check CHECK (((version IS NULL) OR (version >= 1)))
);--> statement-breakpoint
CREATE TABLE public.github_app_manifest_states (
    state_hash bytea NOT NULL,
    workspace_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    role text NOT NULL,
    owner_login text,
    public boolean NOT NULL,
    replaces_app_id bigint,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT github_app_manifest_states_role_check CHECK ((role = ANY (ARRAY['author'::text, 'reviewer'::text])))
);--> statement-breakpoint
CREATE TABLE public.github_apps (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    app_id bigint NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    html_url text NOT NULL,
    api_base text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    role text DEFAULT 'author'::text NOT NULL,
    permissions jsonb,
    permissions_checked_at timestamp with time zone,
    client_id text,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT github_apps_app_id_check CHECK ((app_id > 0)),
    CONSTRAINT github_apps_deleted_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT github_apps_permissions_check CHECK (((permissions IS NULL) = (permissions_checked_at IS NULL))),
    CONSTRAINT github_apps_role_check CHECK ((role = ANY (ARRAY['author'::text, 'reviewer'::text])))
);--> statement-breakpoint
CREATE TABLE public.github_installation_links (
    connection_id uuid NOT NULL,
    installation_id bigint NOT NULL,
    app_id bigint NOT NULL,
    workspace_id uuid NOT NULL,
    connected_by uuid NOT NULL,
    connected_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT github_installation_links_installation_id_check CHECK ((installation_id > 0))
);--> statement-breakpoint
CREATE TABLE public.github_installation_snapshots (
    connection_id uuid NOT NULL,
    app_id bigint NOT NULL,
    installations jsonb NOT NULL,
    read_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.github_installation_states (
    state_hash bytea NOT NULL,
    workspace_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    app_id bigint NOT NULL,
    actor_user_id uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.github_packages_settings (
    workspace_id uuid NOT NULL,
    allowlist jsonb NOT NULL,
    token_login text,
    token_expires_at timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.github_webhook_deliveries (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    event text,
    repository text,
    failure text,
    CONSTRAINT github_webhook_deliveries_failure_check CHECK ((failure = ANY (ARRAY['rate_limited'::text, 'body_unreadable'::text, 'processing_failed'::text])))
);--> statement-breakpoint
CREATE TABLE public.github_webhook_mismatches (
    connection_id uuid NOT NULL,
    last_at timestamp with time zone NOT NULL,
    hours jsonb NOT NULL
);--> statement-breakpoint
CREATE TABLE public.github_webhook_settings (
    id boolean DEFAULT true NOT NULL,
    public_url text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT github_webhook_settings_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.github_workflow_dispatches (
    run_id bigint NOT NULL,
    repository_id text NOT NULL,
    session_id uuid NOT NULL,
    agent_release_id text,
    workflow text NOT NULL,
    ref text NOT NULL,
    receipt_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.github_workspace_settings (
    workspace_id uuid NOT NULL,
    ceiling jsonb NOT NULL,
    oauth_client_secret_set boolean DEFAULT false NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    user_link_connection_id uuid,
    repository_ceiling jsonb,
    pull_request jsonb,
    pull_request_revision integer DEFAULT 0 NOT NULL
);--> statement-breakpoint
CREATE TABLE public.grants (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    actor_kind text NOT NULL,
    actor_id text NOT NULL,
    service_principal_id text,
    actions text[] NOT NULL,
    resource_kind text NOT NULL,
    resource_id text NOT NULL,
    audience_kind text NOT NULL,
    audience_id text NOT NULL,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    revision integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT grants_actions_check CHECK (((cardinality(actions) > 0) AND (COALESCE(array_ndims(actions), 1) = 1) AND (actions <@ ARRAY['workspace.read'::text, 'workspace.manage'::text, 'agent.manage'::text, 'binding.manage'::text, 'binding.approve'::text, 'routine.manage'::text, 'session.read'::text, 'session.submit'::text, 'session.approve'::text, 'session.control'::text, 'session.recover'::text, 'memory.read'::text, 'memory.write'::text, 'artifact.read'::text, 'delivery.send'::text]))),
    CONSTRAINT grants_actions_resource_check CHECK ((actions <@
CASE resource_kind
    WHEN 'workspace'::text THEN ARRAY['workspace.read'::text, 'workspace.manage'::text, 'agent.manage'::text, 'binding.manage'::text, 'binding.approve'::text, 'routine.manage'::text, 'memory.read'::text, 'memory.write'::text]
    WHEN 'session'::text THEN ARRAY['session.read'::text, 'session.submit'::text, 'session.approve'::text, 'session.control'::text, 'session.recover'::text, 'artifact.read'::text, 'delivery.send'::text]
    WHEN 'invite'::text THEN ARRAY[]::text[]
    WHEN 'agent'::text THEN ARRAY['agent.manage'::text, 'binding.manage'::text, 'binding.approve'::text, 'routine.manage'::text, 'memory.read'::text, 'memory.write'::text]
    WHEN 'agent_release'::text THEN ARRAY[]::text[]
    WHEN 'surface_binding'::text THEN ARRAY['binding.manage'::text, 'binding.approve'::text, 'session.submit'::text, 'delivery.send'::text]
    WHEN 'session_link'::text THEN ARRAY['session.read'::text, 'session.submit'::text, 'session.approve'::text, 'session.control'::text, 'delivery.send'::text]
    WHEN 'dispatch'::text THEN ARRAY[]::text[]
    WHEN 'memory'::text THEN ARRAY['memory.read'::text, 'memory.write'::text]
    WHEN 'routine'::text THEN ARRAY['routine.manage'::text]
    WHEN 'artifact'::text THEN ARRAY['artifact.read'::text]
    ELSE ARRAY[]::text[]
END)),
    CONSTRAINT grants_actor_kind_check CHECK ((actor_kind = ANY (ARRAY['user'::text, 'service'::text]))),
    CONSTRAINT grants_audience_kind_check CHECK ((audience_kind = ANY (ARRAY['workspace'::text, 'surface_binding'::text, 'session_link'::text, 'session'::text]))),
    CONSTRAINT grants_id_length_check CHECK (((length(actor_id) BETWEEN 1 AND 128) AND ((service_principal_id IS NULL) OR ((length(service_principal_id) >= 1) AND (length(service_principal_id) <= 128))) AND ((length(resource_id) >= 1) AND (length(resource_id) <= 512)) AND ((length(audience_id) >= 1) AND (length(audience_id) <= 512)))),
    CONSTRAINT grants_resource_kind_check CHECK ((resource_kind = ANY (ARRAY['workspace'::text, 'session'::text, 'invite'::text, 'agent'::text, 'agent_release'::text, 'surface_binding'::text, 'session_link'::text, 'dispatch'::text, 'memory'::text, 'routine'::text, 'artifact'::text]))),
    CONSTRAINT grants_revision_check CHECK ((revision >= 0)),
    CONSTRAINT grants_scopes_check CHECK (((COALESCE(array_ndims(scopes), 1) = 1) AND (scopes <@ ARRAY['sessions:read'::text, 'sessions:write'::text, 'sessions:approve'::text, 'sessions:control'::text, 'sessions:recover'::text]))),
    CONSTRAINT grants_workspace_ref_check CHECK ((((resource_kind <> 'workspace'::text) OR (resource_id = (workspace_id)::text)) AND ((audience_kind <> 'workspace'::text) OR (audience_id = (workspace_id)::text))))
);--> statement-breakpoint
CREATE TABLE public.handoff_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    giver_session_id uuid,
    giver_turn_sequence integer,
    giver_turn_id uuid,
    installation_id uuid,
    channel_id text,
    version integer DEFAULT 0 NOT NULL,
    look text,
    live boolean DEFAULT true NOT NULL,
    shown uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    look_at timestamp with time zone DEFAULT now() NOT NULL,
    judged_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT handoff_lines_giver_check CHECK ((((giver_session_id IS NULL) = (giver_turn_sequence IS NULL)) AND (num_nonnulls(giver_session_id, giver_turn_id) = 1))),
    CONSTRAINT handoff_lines_version_check CHECK (((version >= 0) AND ((version = 0) = (look IS NULL)) AND ((version = 0) = (channel_id IS NULL)) AND ((channel_id IS NULL) = (installation_id IS NULL))))
);--> statement-breakpoint
CREATE TABLE public.handoff_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    handoff_id uuid NOT NULL,
    sequence integer NOT NULL,
    kind text NOT NULL,
    written_key text NOT NULL,
    body text,
    sources jsonb,
    text_authors jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    delivered_at timestamp with time zone,
    asker_awaited_at timestamp with time zone,
    asker_awaited_turn_id uuid,
    CONSTRAINT handoff_messages_body_check CHECK (((body IS NULL) OR ((char_length(body) >= 1) AND (char_length(body) <= 20000)))),
    CONSTRAINT handoff_messages_kind_check CHECK ((kind = ANY (ARRAY['request'::text, 'question'::text, 'answer'::text, 'decline'::text, 'result'::text]))),
    CONSTRAINT handoff_messages_sequence_check CHECK ((sequence >= 1)),
    CONSTRAINT handoff_messages_written_key_check CHECK (((char_length(written_key) >= 1) AND (char_length(written_key) <= 256)))
);--> statement-breakpoint
CREATE TABLE public.handoff_wakes (
    turn_id uuid NOT NULL,
    handoff_id uuid NOT NULL,
    input_id uuid NOT NULL,
    attempt integer NOT NULL,
    failures integer DEFAULT 0 NOT NULL,
    told jsonb NOT NULL,
    state text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT handoff_wakes_state_check CHECK ((state = ANY (ARRAY['open'::text, 'taken'::text, 'again'::text, 'given_up'::text]))),
    CONSTRAINT handoff_wakes_tries_check CHECK (((attempt >= 1) AND ((failures >= 0) AND (failures <= attempt))))
);--> statement-breakpoint
CREATE TABLE public.hidden_conversations (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    session_id uuid,
    topic_id uuid,
    slack_team_id text,
    slack_channel_id text,
    slack_thread_ts text,
    state text NOT NULL,
    reason text NOT NULL,
    hidden_by_user_id uuid,
    hider_saw boolean NOT NULL,
    hidden_at timestamp with time zone NOT NULL,
    delete_reason text,
    delete_by_user_id uuid,
    delete_after timestamp with time zone,
    deleted_at timestamp with time zone,
    deletion_released_at timestamp with time zone,
    CONSTRAINT hidden_conversations_names_check CHECK (((num_nonnulls(session_id, topic_id) > 0) AND (num_nonnulls(slack_team_id, slack_channel_id, slack_thread_ts) = ANY (ARRAY[0, 3])))),
    CONSTRAINT hidden_conversations_state_check CHECK (((num_nonnulls(delete_reason, delete_after) =
CASE
    WHEN (state = 'hidden'::text) THEN 0
    ELSE 2
END) AND ((state <> 'hidden'::text) OR (delete_by_user_id IS NULL)) AND ((state = 'deleted'::text) = (deleted_at IS NOT NULL)) AND ((state = 'hidden'::text) OR (deletion_released_at IS NULL)))),
    CONSTRAINT hidden_conversations_value_check CHECK (((state = ANY (ARRAY['hidden'::text, 'delete_scheduled'::text, 'deleting'::text, 'deleted'::text])) AND (reason = ANY (ARRAY['sensitive'::text, 'mistake'::text, 'other'::text, 'asked'::text])) AND ((delete_reason IS NULL) OR (delete_reason = ANY (ARRAY['personal_data'::text, 'secret'::text, 'requested'::text, 'other'::text])))))
);--> statement-breakpoint
CREATE TABLE public.hidden_sessions (
    session_id uuid NOT NULL,
    hidden_id uuid NOT NULL,
    relation text NOT NULL,
    CONSTRAINT hidden_sessions_relation_check CHECK ((relation = ANY (ARRAY['own'::text, 'copy'::text])))
);--> statement-breakpoint
CREATE TABLE public.idempotency_keys (
    principal text NOT NULL,
    operation text NOT NULL,
    resource text NOT NULL,
    key text NOT NULL,
    payload_hash text NOT NULL,
    receipt_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.inbound_events (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    source text NOT NULL,
    kind text NOT NULL,
    dedupe_key text NOT NULL,
    target_kind text NOT NULL,
    target_id uuid,
    origin_ref text,
    facts jsonb NOT NULL,
    payload jsonb,
    state text DEFAULT 'received'::text NOT NULL,
    reason text,
    turn_session_id uuid,
    turn_sequence integer,
    conversation_turn_id uuid,
    resend_of uuid,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT inbound_events_facts_check CHECK (((jsonb_typeof(facts) = 'object'::text) AND (octet_length((facts)::text) <= 8192))),
    CONSTRAINT inbound_events_kind_check CHECK ((kind = ANY (ARRAY['pr_checks'::text, 'pr_review'::text, 'pr_merged'::text, 'slack_reply'::text]))),
    CONSTRAINT inbound_events_payload_check CHECK (((payload IS NULL) OR (state = ANY (ARRAY['received'::text, 'failed'::text])))),
    CONSTRAINT inbound_events_reason_check CHECK (
CASE state
    WHEN 'dropped'::text THEN ((reason IS NOT NULL) AND (reason = ANY (ARRAY['not_repository_writer'::text, 'not_a_person'::text, 'already_a_turn'::text, 'target_ended'::text, 'expired'::text, 'superseded'::text, 'asker_gone'::text, 'needs_person'::text])))
    WHEN 'failed'::text THEN ((reason IS NOT NULL) AND ((char_length(reason) >= 1) AND (char_length(reason) <= 64)))
    ELSE (reason IS NULL)
END),
    CONSTRAINT inbound_events_ref_check CHECK (((char_length(dedupe_key) BETWEEN 1 AND 256) AND ((origin_ref IS NULL) OR ((char_length(origin_ref) >= 1) AND (char_length(origin_ref) <= 256))))),
    CONSTRAINT inbound_events_settled_check CHECK (((state = 'received'::text) = (settled_at IS NULL))),
    CONSTRAINT inbound_events_source_check CHECK ((source = ANY (ARRAY['github_read'::text, 'slack'::text, 'werft_push'::text]))),
    CONSTRAINT inbound_events_state_check CHECK ((state = ANY (ARRAY['received'::text, 'delivered'::text, 'dropped'::text, 'failed'::text]))),
    CONSTRAINT inbound_events_target_check CHECK (((target_kind = ANY (ARRAY['wait'::text, 'none'::text])) AND ((target_kind = 'none'::text) = (target_id IS NULL)))),
    CONSTRAINT inbound_events_turn_check CHECK ((((turn_session_id IS NULL) = (turn_sequence IS NULL)) AND (num_nonnulls(turn_session_id, conversation_turn_id) =
CASE
    WHEN (state = 'delivered'::text) THEN 1
    ELSE 0
END)))
);--> statement-breakpoint
CREATE TABLE public.installation_component_addresses (
    instance_id uuid NOT NULL,
    component text NOT NULL,
    addresses text[] NOT NULL,
    reported_at timestamp with time zone DEFAULT now() NOT NULL,
    stopped_at timestamp with time zone,
    CONSTRAINT installation_component_addresses_component_check CHECK ((component = ANY (ARRAY['api'::text, 'egress-proxy'::text, 'scheduler'::text, 'reconciler'::text, 'slack'::text, 'inspected'::text])))
);--> statement-breakpoint
CREATE TABLE public.installation_config (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.invites (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    email text NOT NULL,
    role text NOT NULL,
    token_hash bytea NOT NULL,
    invited_by uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invites_email_lower_check CHECK ((email = lower(email))),
    CONSTRAINT invites_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'member'::text]))),
    CONSTRAINT invites_single_outcome_check CHECK (((accepted_at IS NULL) OR (revoked_at IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.isolation_checks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    checked_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    fingerprint text NOT NULL,
    verdict text NOT NULL,
    reason_codes text[] NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    node text,
    pod_uid text,
    CONSTRAINT isolation_checks_kind_check CHECK ((kind = ANY (ARRAY['worker'::text, 'docker'::text]))),
    CONSTRAINT isolation_checks_passed_check CHECK (((verdict = 'passed'::text) = (cardinality(reason_codes) = 0))),
    CONSTRAINT isolation_checks_reason_codes_check CHECK ((reason_codes <@ ARRAY['host_devices_visible'::text, 'no_virtio_devices'::text, 'same_kernel_as_node'::text, 'not_a_vm_runtime'::text, 'network_reached'::text, 'admission_missing'::text, 'source_spoofed'::text, 'peer_impersonated'::text, 'no_kata_node'::text, 'target_unknown'::text, 'probe_unreadable'::text, 'ipv6_unproven'::text, 'settings_changed'::text])),
    CONSTRAINT isolation_checks_verdict_check CHECK ((verdict = ANY (ARRAY['passed'::text, 'failed'::text, 'unproven'::text])))
);--> statement-breakpoint
CREATE TABLE public.judgment_batches (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    slack_team_id text NOT NULL,
    slack_channel_id text NOT NULL,
    release_id text NOT NULL,
    state text NOT NULL,
    model_called boolean,
    closed_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    waiting_until timestamp with time zone,
    CONSTRAINT judgment_batches_slack_check CHECK (((slack_team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text))),
    CONSTRAINT judgment_batches_state_check CHECK (((state = ANY (ARRAY['judging'::text, 'judged'::text, 'failed'::text, 'rate_limited'::text])) AND ((state = 'judging'::text) = (ended_at IS NULL)) AND ((state = 'judged'::text) = (model_called IS NOT NULL))))
);--> statement-breakpoint
CREATE TABLE public.judgment_buffer_overflows (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    slack_team_id text NOT NULL,
    slack_channel_id text NOT NULL,
    dropped_count bigint NOT NULL,
    last_dropped_at timestamp with time zone NOT NULL,
    CONSTRAINT judgment_buffer_overflows_count_check CHECK ((dropped_count > 0)),
    CONSTRAINT judgment_buffer_overflows_slack_check CHECK (((slack_team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.judgment_channel_tallies (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    slack_team_id text NOT NULL,
    slack_channel_id text NOT NULL,
    rate_limited_count bigint DEFAULT 0 NOT NULL,
    unjudged_count bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    stale_count bigint DEFAULT 0 NOT NULL,
    crowded_count bigint DEFAULT 0 NOT NULL,
    unlistened_count bigint DEFAULT 0 NOT NULL,
    malformed_count bigint DEFAULT 0 NOT NULL,
    CONSTRAINT judgment_channel_tallies_count_check CHECK (((rate_limited_count >= 0) AND (unjudged_count >= 0))),
    CONSTRAINT judgment_channel_tallies_malformed_check CHECK ((malformed_count >= 0)),
    CONSTRAINT judgment_channel_tallies_slack_check CHECK (((slack_team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text))),
    CONSTRAINT judgment_channel_tallies_unlistened_check CHECK ((unlistened_count >= 0))
);--> statement-breakpoint
CREATE TABLE public.launch_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    workspace_id uuid,
    agent_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    outcome text NOT NULL,
    level text NOT NULL,
    runtime text,
    deviation text,
    decided_by text NOT NULL,
    agent_level text,
    installed_standard boolean NOT NULL,
    installed_highest boolean NOT NULL,
    worker_launch_id text,
    superseded_at timestamp with time zone,
    generation integer,
    image text,
    runtime_class_name text,
    disk text,
    extensions jsonb,
    launched_at timestamp with time zone,
    installed_lowest text DEFAULT 'reduced'::text NOT NULL,
    installed_docker boolean DEFAULT false NOT NULL,
    docker_requested boolean DEFAULT false NOT NULL,
    docker boolean DEFAULT false NOT NULL,
    docker_deviation text,
    docker_policy text,
    repository_configs jsonb DEFAULT '[]'::jsonb NOT NULL,
    tools jsonb DEFAULT '{}'::jsonb NOT NULL,
    tool_deviation text,
    CONSTRAINT launch_plans_agent_level_check CHECK (((agent_level IS NULL) OR (agent_level = ANY (ARRAY['reduced'::text, 'standard'::text, 'highest'::text])))),
    CONSTRAINT launch_plans_decided_by_check CHECK ((decided_by = ANY (ARRAY['agent_setting'::text, 'installation'::text, 'repository_file'::text]))),
    CONSTRAINT launch_plans_deviation_check CHECK (((deviation IS NULL) OR (deviation = ANY (ARRAY['standard_unavailable'::text, 'highest_unavailable'::text])))),
    CONSTRAINT launch_plans_disk_check CHECK (((disk IS NULL) OR (disk = ANY (ARRAY['restored'::text, 'fresh'::text, 'none'::text])))),
    CONSTRAINT launch_plans_docker_check CHECK (((NOT docker) OR ((NOT (runtime IS DISTINCT FROM 'highest'::text)) AND docker_requested AND installed_docker AND installed_highest AND (NOT (docker_policy IS DISTINCT FROM 'repository'::text))))),
    CONSTRAINT launch_plans_hold_unused_check CHECK (((outcome = 'launch'::text) OR (worker_launch_id IS NULL))),
    CONSTRAINT launch_plans_installed_lowest_check CHECK ((installed_lowest = ANY (ARRAY['reduced'::text, 'standard'::text, 'highest'::text]))),
    CONSTRAINT launch_plans_level_check CHECK ((level = ANY (ARRAY['reduced'::text, 'standard'::text, 'highest'::text]))),
    CONSTRAINT launch_plans_outcome_check CHECK ((outcome = ANY (ARRAY['launch'::text, 'hold'::text]))),
    CONSTRAINT launch_plans_runtime_check CHECK (((runtime IS NULL) OR (runtime = ANY (ARRAY['default'::text, 'standard'::text, 'highest'::text])))),
    CONSTRAINT launch_plans_runtime_outcome_check CHECK (((outcome = 'launch'::text) = (runtime IS NOT NULL))),
    CONSTRAINT launch_plans_used_or_superseded_check CHECK (((worker_launch_id IS NULL) OR (superseded_at IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.linked_accounts (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    provider text NOT NULL,
    external_tenant text NOT NULL,
    external_user_id text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    revoked_reason text,
    verified_via text NOT NULL,
    verified_at timestamp with time zone NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    external_tenant_name text,
    external_user_name text,
    CONSTRAINT linked_accounts_provider_check CHECK ((provider = ANY (ARRAY['slack'::text, 'github'::text]))),
    CONSTRAINT linked_accounts_revoked_check CHECK ((((status = 'revoked'::text) = (revoked_at IS NOT NULL)) AND ((status = 'revoked'::text) = (revoked_reason IS NOT NULL)))),
    CONSTRAINT linked_accounts_revoked_reason_check CHECK (((revoked_reason IS NULL) OR (revoked_reason = ANY (ARRAY['unlinked'::text, 'offboarded'::text])))),
    CONSTRAINT linked_accounts_status_check CHECK ((status = ANY (ARRAY['active'::text, 'stale'::text, 'revoked'::text])))
);--> statement-breakpoint
CREATE TABLE public.login_methods (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    issuer text,
    subject text,
    email_at_link text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_login_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    confirmed boolean,
    CONSTRAINT login_methods_deleted_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT login_methods_external_check CHECK (
CASE
    WHEN (kind = 'password'::text) THEN ((issuer IS NULL) AND (subject IS NULL))
    ELSE ((issuer IS NOT NULL) AND (subject IS NOT NULL))
END),
    CONSTRAINT login_methods_kind_check CHECK ((kind = ANY (ARRAY['password'::text, 'oidc'::text])))
);--> statement-breakpoint
CREATE TABLE public.login_providers (
    id uuid NOT NULL,
    display_name text NOT NULL,
    issuer text NOT NULL,
    authorization_endpoint text NOT NULL,
    token_endpoint text NOT NULL,
    jwks_uri text NOT NULL,
    userinfo_endpoint text,
    signing_algs text[] NOT NULL,
    iss_parameter_required boolean NOT NULL,
    pkce_advertised boolean NOT NULL,
    discovery_checked_at timestamp with time zone NOT NULL,
    client_id text,
    token_auth_method text NOT NULL,
    allowed_domains text[] DEFAULT '{}'::text[] NOT NULL,
    jit_role text,
    require_verified_email boolean DEFAULT true NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    config_revision integer DEFAULT 1 NOT NULL,
    tested_config_revision integer,
    tested_at timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT login_providers_deleted_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT login_providers_display_name_check CHECK (((length(display_name) >= 1) AND (length(display_name) <= 64))),
    CONSTRAINT login_providers_enabled_client_check CHECK (((NOT enabled) OR (client_id IS NOT NULL))),
    CONSTRAINT login_providers_jit_role_check CHECK (((jit_role IS NULL) OR (jit_role = 'member'::text))),
    CONSTRAINT login_providers_token_auth_method_check CHECK ((token_auth_method = ANY (ARRAY['client_secret_basic'::text, 'client_secret_post'::text])))
);--> statement-breakpoint
CREATE TABLE public.login_settings (
    id boolean DEFAULT true NOT NULL,
    password_login text DEFAULT 'on'::text NOT NULL,
    emergency_admin_user_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    web_session_max_days integer DEFAULT 90,
    personal_key_max_days integer DEFAULT 365,
    agent_key_max_days integer DEFAULT 365,
    operator_key_max_days integer DEFAULT 365,
    org_admin_key_max_days integer DEFAULT 90 NOT NULL,
    CONSTRAINT login_settings_emergency_admin_check CHECK (((password_login = 'on'::text) OR (emergency_admin_user_id IS NOT NULL))),
    CONSTRAINT login_settings_lifetime_days_check CHECK (((web_session_max_days BETWEEN 1 AND 365) AND ((personal_key_max_days >= 1) AND (personal_key_max_days <= 365)) AND ((agent_key_max_days >= 1) AND (agent_key_max_days <= 365)) AND ((operator_key_max_days >= 1) AND (operator_key_max_days <= 365)) AND ((org_admin_key_max_days >= 1) AND (org_admin_key_max_days <= 365)))),
    CONSTRAINT login_settings_password_login_check CHECK ((password_login = ANY (ARRAY['on'::text, 'emergency_only'::text]))),
    CONSTRAINT login_settings_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.look_around_channels (
    run_id uuid NOT NULL,
    source_id uuid NOT NULL,
    channel_id text NOT NULL,
    channel_name text,
    state text DEFAULT 'queued'::text NOT NULL,
    reason text,
    attempt integer DEFAULT 0 NOT NULL,
    turn_id uuid,
    posts integer DEFAULT 0 NOT NULL,
    findings jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT look_around_channels_state_check CHECK (((state = ANY (ARRAY['queued'::text, 'turn_queued'::text, 'read'::text, 'skipped'::text])) AND ((state = 'skipped'::text) = (reason IS NOT NULL)) AND ((reason IS NULL) OR (reason = ANY (ARRAY['private_channel'::text, 'external_shared'::text, 'sharing_unconfirmed'::text, 'channel_off'::text, 'not_in_channel'::text, 'outsiders_here'::text, 'unavailable'::text]))) AND ((turn_id IS NOT NULL) OR (state <> ALL (ARRAY['turn_queued'::text, 'read'::text]))) AND ((state <> 'skipped'::text) OR (findings = '[]'::jsonb)))),
    CONSTRAINT look_around_channels_value_check CHECK (((channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (posts >= 0) AND ((attempt >= 0) AND (attempt <= 2))))
);--> statement-breakpoint
CREATE TABLE public.look_around_marks (
    workspace_id uuid NOT NULL,
    repository_id text NOT NULL,
    kind text NOT NULL,
    mark text,
    asked_at timestamp with time zone NOT NULL,
    read_at timestamp with time zone,
    CONSTRAINT look_around_marks_kind_check CHECK ((kind = ANY (ARRAY['code'::text, 'issues'::text, 'ci'::text]))),
    CONSTRAINT look_around_marks_read_check CHECK (((mark IS NULL) OR (read_at IS NOT NULL)))
);--> statement-breakpoint
CREATE TABLE public.lost_checkpoint_notices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    forgotten_at timestamp with time zone DEFAULT now() NOT NULL,
    session_ids jsonb NOT NULL,
    closed_at timestamp with time zone,
    closed_by uuid,
    CONSTRAINT lost_checkpoint_notices_closed_check CHECK (((closed_by IS NULL) OR (closed_at IS NOT NULL))),
    CONSTRAINT lost_checkpoint_notices_session_ids_check CHECK ((jsonb_typeof(session_ids) = 'array'::text))
);--> statement-breakpoint
CREATE TABLE public.mcp_account_asks (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    server_id uuid NOT NULL,
    session_id uuid NOT NULL,
    turn_sequence integer NOT NULL,
    requester_user_id uuid NOT NULL,
    requester_slack_user_id text NOT NULL,
    slack_team_id text NOT NULL,
    slack_channel_id text NOT NULL,
    slack_thread_ts text NOT NULL,
    offered text[] NOT NULL,
    state text DEFAULT 'open'::text NOT NULL,
    opened_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    chosen text,
    remember boolean,
    chosen_at timestamp with time zone,
    carried_out_at timestamp with time zone,
    CONSTRAINT mcp_account_asks_carried_out_check CHECK (((carried_out_at IS NULL) OR (state = 'chosen'::text))),
    CONSTRAINT mcp_account_asks_expiry_check CHECK ((expires_at > opened_at)),
    CONSTRAINT mcp_account_asks_offered_check CHECK (((cardinality(offered) <= 5) AND ((cardinality(offered) >= 1) OR (state = ANY (ARRAY['needed'::text, 'dropped'::text]))) AND (offered <@ ARRAY['agent'::text, 'personal'::text, 'allow'::text, 'review'::text, 'decline'::text]))),
    CONSTRAINT mcp_account_asks_slack_check CHECK (((requester_slack_user_id ~ '^[A-Za-z0-9]{1,64}$'::text) AND (slack_team_id ~ '^[A-Za-z0-9]{1,64}$'::text) AND (slack_channel_id ~ '^[A-Za-z0-9]{1,64}$'::text) AND (slack_thread_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text))),
    CONSTRAINT mcp_account_asks_state_check CHECK (((state = ANY (ARRAY['needed'::text, 'open'::text, 'chosen'::text, 'dropped'::text])) AND ((state = 'chosen'::text) = (chosen IS NOT NULL)) AND ((chosen IS NULL) = (remember IS NULL)) AND ((chosen IS NULL) = (chosen_at IS NULL)) AND ((chosen IS NULL) OR (chosen = ANY (offered)))))
);--> statement-breakpoint
CREATE TABLE public.member_team_members (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    team_id uuid NOT NULL,
    user_id uuid NOT NULL,
    added_by uuid,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    removed_at timestamp with time zone,
    role text DEFAULT 'member'::text NOT NULL,
    CONSTRAINT member_team_members_role_check CHECK ((role = ANY (ARRAY['lead'::text, 'member'::text])))
);--> statement-breakpoint
CREATE TABLE public.member_teams (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    holds_unassigned boolean DEFAULT false NOT NULL,
    managing_slack_channel_id text,
    CONSTRAINT member_teams_managing_slack_channel_check CHECK (((managing_slack_channel_id IS NULL) OR (managing_slack_channel_id ~ '^[CG][A-Z0-9]{1,63}$'::text))),
    CONSTRAINT member_teams_name_check CHECK (((length(name) >= 1) AND (length(name) <= 100)))
);--> statement-breakpoint
CREATE TABLE public.memberships (
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    disabled_at timestamp with time zone,
    new_session_share_scope text,
    CONSTRAINT memberships_new_session_share_scope_check CHECK ((new_session_share_scope = ANY (ARRAY['private'::text, 'workspace'::text]))),
    CONSTRAINT memberships_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'member'::text])))
);--> statement-breakpoint
CREATE TABLE public.memory_candidate_releases (
    document_id uuid NOT NULL,
    user_id uuid NOT NULL,
    released_body_sha256 text NOT NULL,
    released_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_candidate_releases_sha256_check CHECK ((released_body_sha256 ~ '^[0-9a-f]{64}$'::text))
);--> statement-breakpoint
CREATE TABLE public.memory_candidates (
    document_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    source_session_id uuid,
    source_document_id uuid,
    source_revision integer,
    releaser_user_id uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_candidates_source_check CHECK ((((source_session_id IS NULL) OR (source_document_id IS NULL)) AND ((source_document_id IS NULL) = (source_revision IS NULL))))
);--> statement-breakpoint
CREATE TABLE public.memory_derivations (
    workspace_id uuid NOT NULL,
    document_id uuid NOT NULL,
    derives_from_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_derivations_not_self_check CHECK ((document_id <> derives_from_id))
);--> statement-breakpoint
CREATE TABLE public.memory_documents (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scope text NOT NULL,
    session_id uuid,
    session_owner_id text,
    subject_user_id uuid,
    agent_id uuid,
    state text NOT NULL,
    current_revision integer,
    ancestor_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    personal_subjects uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    path text,
    CONSTRAINT memory_documents_active_revision_check CHECK (((state <> 'active'::text) OR (current_revision IS NOT NULL))),
    CONSTRAINT memory_documents_arrays_check CHECK (((COALESCE(array_ndims(ancestor_ids), 1) = 1) AND (COALESCE(array_ndims(personal_subjects), 1) = 1) AND (NOT (id = ANY (ancestor_ids))))),
    CONSTRAINT memory_documents_path_check CHECK ((((path IS NULL) = (scope <> 'agent'::text)) AND ((path IS NULL) OR ((char_length(path) <= 200) AND (path ~ '^[^/\\]+(/[^/\\]+){0,2}$'::text) AND (path ~ '\.md$'::text) AND (path !~ '(^|/)\.\.?(/|$)'::text))))),
    CONSTRAINT memory_documents_scope_check CHECK ((scope = ANY (ARRAY['session'::text, 'personal'::text, 'agent'::text, 'workspace'::text]))),
    CONSTRAINT memory_documents_scope_key_check CHECK (
CASE scope
    WHEN 'session'::text THEN ((session_id IS NOT NULL) AND (subject_user_id IS NULL) AND (agent_id IS NULL))
    WHEN 'personal'::text THEN ((session_id IS NULL) AND (subject_user_id IS NOT NULL) AND (agent_id IS NULL))
    WHEN 'agent'::text THEN ((session_id IS NULL) AND (subject_user_id IS NULL) AND (agent_id IS NOT NULL))
    WHEN 'workspace'::text THEN ((session_id IS NULL) AND (subject_user_id IS NULL) AND (agent_id IS NULL))
    ELSE false
END),
    CONSTRAINT memory_documents_session_check CHECK (((session_id IS NULL) = (session_owner_id IS NULL))),
    CONSTRAINT memory_documents_state_check CHECK ((state = ANY (ARRAY['candidate'::text, 'active'::text, 'quarantined'::text, 'superseded'::text, 'deleted'::text])))
);--> statement-breakpoint
CREATE TABLE public.memory_dropped_paths (
    session_id uuid NOT NULL,
    path text NOT NULL,
    handed_attempt_id text,
    more integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_dropped_paths_more_check CHECK ((((path = ''::text) = (more IS NOT NULL)) AND ((more IS NULL) OR (more >= 0))))
);--> statement-breakpoint
CREATE TABLE public.memory_harvest_answers (
    session_id uuid NOT NULL,
    turn_id bigint NOT NULL,
    request_sha256 text NOT NULL,
    answer jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_harvest_answers_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text))
);--> statement-breakpoint
CREATE TABLE public.memory_harvest_refusals (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    path text NOT NULL,
    body_sha256 text NOT NULL,
    reason text NOT NULL,
    session_id uuid,
    turn_id bigint,
    first_at timestamp with time zone DEFAULT now() NOT NULL,
    last_at timestamp with time zone DEFAULT now() NOT NULL,
    cause text,
    CONSTRAINT memory_harvest_refusals_cause_check CHECK (((cause IS NULL) OR ((reason = 'size'::text) AND (cause = ANY (ARRAY['handed_in'::text, 'merged'::text, 'held_apart'::text]))))),
    CONSTRAINT memory_harvest_refusals_path_check CHECK (((char_length(path) >= 1) AND (char_length(path) <= 200))),
    CONSTRAINT memory_harvest_refusals_reason_check CHECK ((reason = ANY (ARRAY['path'::text, 'size'::text, 'file_count'::text, 'folder_size'::text, 'secret'::text, 'variable_value'::text, 'sources_overflow'::text, 'source_deleted'::text, 'check_failed'::text, 'no_turn'::text, 'other_agent'::text, 'memory_off'::text, 'memory_not_mounted'::text, 'turn_not_read_write'::text]))),
    CONSTRAINT memory_harvest_refusals_sha256_check CHECK ((body_sha256 ~ '^[0-9a-f]{64}$'::text))
);--> statement-breakpoint
CREATE TABLE public.memory_index_lines (
    document_id uuid NOT NULL,
    line_sha256 text NOT NULL,
    sources jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_index_lines_sha256_check CHECK ((line_sha256 ~ '^[0-9a-f]{64}$'::text))
);--> statement-breakpoint
CREATE TABLE public.memory_mounts (
    attempt_id text NOT NULL,
    document_id uuid NOT NULL,
    revision integer NOT NULL,
    path text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.memory_promotions (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    target_document_id uuid NOT NULL,
    target_revision integer NOT NULL,
    target_scope text NOT NULL,
    source_session_id uuid,
    source_document_id uuid,
    source_revision integer,
    source_body_sha256 text,
    released_body_sha256 text NOT NULL,
    released_by uuid NOT NULL,
    released_at timestamp with time zone NOT NULL,
    adopted_by uuid NOT NULL,
    adopted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_promotions_sha256_check CHECK (((released_body_sha256 ~ '^[0-9a-f]{64}$'::text) AND ((source_body_sha256 IS NULL) OR (source_body_sha256 ~ '^[0-9a-f]{64}$'::text)))),
    CONSTRAINT memory_promotions_source_check CHECK ((((source_session_id IS NULL) OR (source_document_id IS NULL)) AND ((source_document_id IS NULL) = (source_revision IS NULL)) AND ((source_document_id IS NULL) = (source_body_sha256 IS NULL)))),
    CONSTRAINT memory_promotions_target_scope_check CHECK ((target_scope = ANY (ARRAY['personal'::text, 'agent'::text, 'workspace'::text])))
);--> statement-breakpoint
CREATE TABLE public.memory_revisions (
    document_id uuid NOT NULL,
    revision integer NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    body_sha256 text NOT NULL,
    scan_status text DEFAULT 'unscanned'::text NOT NULL,
    author_user_id uuid,
    author_session_id uuid,
    adopted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    author_turn_id bigint,
    author_system boolean DEFAULT false NOT NULL,
    sources jsonb,
    reverted_to integer,
    unmerged jsonb,
    erased_at timestamp with time zone,
    erased_by uuid,
    CONSTRAINT memory_revisions_author_check CHECK (
CASE
    WHEN author_system THEN ((author_user_id IS NULL) AND (author_session_id IS NULL) AND (author_turn_id IS NULL))
    ELSE (((author_user_id IS NOT NULL) OR (author_session_id IS NOT NULL)) AND ((author_turn_id IS NULL) OR (author_session_id IS NOT NULL)))
END),
    CONSTRAINT memory_revisions_body_check CHECK ((((octet_length(body) >= 1) AND (octet_length(body) <= 32768)) OR ((erased_at IS NOT NULL) AND (body = ''::text)))),
    CONSTRAINT memory_revisions_body_sha256_check CHECK ((body_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT memory_revisions_erased_check CHECK ((((erased_by IS NULL) OR (erased_at IS NOT NULL)) AND ((erased_at IS NULL) OR ((body = ''::text) AND (unmerged IS NULL))))),
    CONSTRAINT memory_revisions_reverted_to_check CHECK ((reverted_to < revision)),
    CONSTRAINT memory_revisions_revision_check CHECK ((revision >= 1)),
    CONSTRAINT memory_revisions_scan_status_check CHECK ((scan_status = ANY (ARRAY['clean'::text, 'quarantined'::text, 'error'::text, 'unscanned'::text]))),
    CONSTRAINT memory_revisions_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 200)))
);--> statement-breakpoint
CREATE TABLE public.memory_tombstones (
    document_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind text NOT NULL,
    deleted_by uuid,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_tombstones_kind_check CHECK ((kind = ANY (ARRAY['normal'::text, 'contaminated'::text])))
);--> statement-breakpoint
CREATE TABLE public.memory_workspace_settings (
    workspace_id uuid NOT NULL,
    access_ceiling text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT memory_workspace_settings_access_ceiling_check CHECK ((access_ceiling = ANY (ARRAY['off'::text, 'read_only'::text, 'read_write'::text])))
);--> statement-breakpoint
CREATE TABLE public.mention_thread_statuses (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    slack_installation_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    thread_ts text NOT NULL,
    rev integer DEFAULT 1 NOT NULL,
    claimed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.model_call_added_days (
    day date NOT NULL,
    calls integer NOT NULL,
    checked boolean DEFAULT false NOT NULL
);--> statement-breakpoint
CREATE TABLE public.model_call_day_hours (
    workspace_id uuid NOT NULL,
    day date NOT NULL,
    open boolean NOT NULL,
    hour timestamp with time zone NOT NULL,
    connection_id text,
    model text NOT NULL,
    ended_as text NOT NULL,
    calls integer NOT NULL
);--> statement-breakpoint
CREATE TABLE public.model_call_day_places (
    workspace_id uuid NOT NULL,
    day date NOT NULL,
    open boolean NOT NULL,
    session_id uuid,
    conversation_id uuid,
    calls integer NOT NULL
);--> statement-breakpoint
CREATE TABLE public.model_call_day_sums (
    workspace_id uuid NOT NULL,
    day date NOT NULL,
    open boolean NOT NULL,
    agent_id uuid,
    connection_id text,
    model text NOT NULL,
    kind text NOT NULL,
    ended_as text NOT NULL,
    http_status integer,
    slow boolean NOT NULL,
    waits_ms integer[] NOT NULL,
    waits_calls integer[] NOT NULL,
    calls integer NOT NULL,
    input_tokens bigint,
    output_tokens bigint,
    cache_creation_input_tokens bigint,
    cache_read_input_tokens bigint
);--> statement-breakpoint
CREATE TABLE public.model_calls (
    exchange_id text NOT NULL,
    kind text NOT NULL,
    workspace_id uuid,
    agent_id uuid,
    connection_id text,
    session_id uuid,
    conversation_id uuid,
    requester_user_id uuid,
    attempt_id text,
    turn_sequence integer,
    model text NOT NULL,
    ended_as text NOT NULL,
    http_status integer,
    stream_error text,
    provider_request_id text,
    provider_message_id text,
    input_tokens integer,
    output_tokens integer,
    cache_creation_input_tokens integer,
    cache_read_input_tokens integer,
    first_header_ms integer,
    duration_ms integer,
    ended_at timestamp with time zone NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT model_calls_ended_as_check CHECK ((ended_as = ANY (ARRAY['succeeded'::text, 'busy'::text, 'error'::text, 'unreached'::text, 'broken'::text, 'stopped'::text, 'cut'::text, 'unreported'::text]))),
    CONSTRAINT model_calls_kind_check CHECK ((kind = ANY (ARRAY['session'::text, 'session_title'::text, 'm1'::text, 'm2'::text, 'summary'::text, 'achievement_judgment'::text]))),
    CONSTRAINT model_calls_stream_error_check CHECK (((stream_error IS NULL) OR ((ended_as = 'broken'::text) AND (stream_error = ANY (ARRAY['overloaded_error'::text, 'rate_limit_error'::text, 'api_error'::text, 'timeout_error'::text, 'authentication_error'::text, 'permission_error'::text, 'billing_error'::text, 'invalid_request_error'::text, 'not_found_error'::text, 'request_too_large'::text, 'other'::text]))))),
    CONSTRAINT model_calls_times_check CHECK (((first_header_ms >= 0) AND (duration_ms >= 0)))
)
WITH (autovacuum_vacuum_insert_scale_factor='0.01');--> statement-breakpoint
CREATE TABLE public.neutral_field_progress (
    id integer NOT NULL,
    filled_through bigint DEFAULT 0 NOT NULL,
    history_through bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT neutral_field_progress_one_row CHECK ((id = 1))
);--> statement-breakpoint
CREATE TABLE public.no_approver_notices (
    session_id uuid NOT NULL,
    request_id text NOT NULL,
    noted_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.outcome_refresh_quotas (
    quota_key text NOT NULL,
    rate_limit integer,
    window_start timestamp with time zone DEFAULT now() NOT NULL,
    used integer DEFAULT 0 NOT NULL,
    paused_until timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.password_resets (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    issued_by uuid,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT password_resets_single_outcome_check CHECK (((used_at IS NULL) OR (revoked_at IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.pending_deletion_records (
    record_id text NOT NULL,
    body text NOT NULL,
    written_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.pending_requests (
    request_id text NOT NULL,
    session_id uuid NOT NULL,
    turn_id bigint NOT NULL,
    attempt_id text NOT NULL,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    input_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    answer jsonb,
    answered_at timestamp with time zone,
    answer_sequence integer,
    answer_receipt_id uuid,
    settled_at timestamp with time zone,
    settled_outcome text,
    tool_use_id text,
    tool text,
    answered_by jsonb,
    answer_surface text,
    answer_decision_id uuid,
    park_at timestamp with time zone,
    parked_at timestamp with time zone,
    delivered_at timestamp with time zone,
    settled_reason text,
    settled_answer_result text,
    checkpoint_ref text,
    session_allow_subject jsonb,
    allow_subject jsonb,
    parked_expires_at timestamp with time zone,
    answered_by_kind text,
    CONSTRAINT pending_requests_answer_surface_check CHECK ((answer_surface = ANY (ARRAY['web'::text, 'slack'::text, 'api'::text]))),
    CONSTRAINT pending_requests_approval_check CHECK ((((answer_surface IS NULL) = (answer_decision_id IS NULL)) AND ((answer_surface IS NULL) OR (answered_at IS NOT NULL)) AND ((answered_by IS NULL) OR (answer_surface IS NOT NULL))))
);--> statement-breakpoint
CREATE TABLE public.permission_grants (
    request_id text NOT NULL,
    session_id uuid NOT NULL,
    turn_id bigint NOT NULL,
    consumed_at timestamp with time zone,
    attempt_id text
);--> statement-breakpoint
CREATE TABLE public.provider_call_line (
    connection_id text NOT NULL,
    model text NOT NULL,
    line_key text NOT NULL,
    grade text NOT NULL,
    waiting_since timestamp with time zone NOT NULL,
    last_asked_at timestamp with time zone NOT NULL,
    passed_at timestamp with time zone,
    passed_exchange_id uuid,
    owner_key text,
    CONSTRAINT provider_call_line_grade_check CHECK ((grade = ANY (ARRAY['first'::text, 'second'::text])))
);--> statement-breakpoint
CREATE TABLE public.provider_connections (
    id text NOT NULL,
    definition jsonb NOT NULL,
    credential_source text NOT NULL,
    origin text NOT NULL,
    disabled_at timestamp with time zone,
    disabled_by uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    replaces_auth jsonb,
    models jsonb DEFAULT '[]'::jsonb NOT NULL,
    model_families jsonb,
    auto_mode text DEFAULT 'unknown'::text NOT NULL,
    carried_auth jsonb,
    judging_since timestamp with time zone,
    network text,
    billing_overrides jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT provider_connections_auto_mode_check CHECK ((auto_mode = ANY (ARRAY['supported'::text, 'unsupported'::text, 'unknown'::text]))),
    CONSTRAINT provider_connections_credential_source_check CHECK (((credential_source = 'stored'::text) AND COALESCE((((definition -> 'auth'::text) ? 'stored'::text) AND (NOT ((definition -> 'auth'::text) ?| ARRAY['value_env'::text, 'secret_id'::text]))), false))),
    CONSTRAINT provider_connections_network_check CHECK ((network = ANY (ARRAY['public'::text, 'private'::text]))),
    CONSTRAINT provider_connections_origin_check CHECK ((origin = ANY (ARRAY['import'::text, 'console'::text])))
);--> statement-breakpoint
CREATE TABLE public.provider_exchanges (
    exchange_id text NOT NULL,
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    reserve jsonb NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_expires_at timestamp with time zone NOT NULL,
    noticed_at timestamp with time zone,
    released_at timestamp with time zone,
    budget_root_kind text,
    budget_account_id uuid,
    priced_by text,
    price_version text,
    unmetered boolean,
    CONSTRAINT provider_exchanges_budget_account_check CHECK (((budget_account_id IS NULL) OR (budget_root_kind IS NOT NULL))),
    CONSTRAINT provider_exchanges_budget_root_kind_check CHECK ((budget_root_kind = ANY (ARRAY['user'::text, 'key'::text, 'slack_bot'::text, 'none'::text])))
);--> statement-breakpoint
CREATE TABLE public.provider_line_outs (
    connection_id text NOT NULL,
    model text NOT NULL,
    owner_key text,
    out_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.provider_refusals (
    connection_id text NOT NULL,
    model text NOT NULL,
    status integer NOT NULL,
    first_refused_at timestamp with time zone NOT NULL,
    last_refused_at timestamp with time zone NOT NULL,
    CONSTRAINT provider_refusals_status_check CHECK ((((status = 401) AND (model = ''::text)) OR ((status = 403) AND (model <> ''::text))))
);--> statement-breakpoint
CREATE TABLE public.provider_throttles (
    connection_id text NOT NULL,
    model text NOT NULL,
    throttled_until timestamp with time zone NOT NULL,
    last_throttled_at timestamp with time zone NOT NULL,
    throttled_count bigint NOT NULL,
    first_throttled_at timestamp with time zone NOT NULL,
    probe_out_at timestamp with time zone,
    minute_input_tokens bigint,
    last_out_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.provider_usage (
    exchange_id text NOT NULL,
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    model text NOT NULL,
    input_tokens bigint NOT NULL,
    output_tokens bigint NOT NULL,
    cache_creation_input_tokens bigint NOT NULL,
    cache_creation_1h_input_tokens bigint NOT NULL,
    cache_read_input_tokens bigint NOT NULL,
    estimated boolean NOT NULL,
    cost_usd numeric(14,6) NOT NULL,
    priced_by text NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    speed text DEFAULT 'unknown'::text NOT NULL,
    web_search_requests bigint DEFAULT 0 NOT NULL,
    web_fetch_requests bigint DEFAULT 0 NOT NULL,
    code_execution_requests bigint DEFAULT 0 NOT NULL,
    inference_geo text DEFAULT 'unknown'::text NOT NULL,
    request_model text,
    price_version text,
    price_unknown boolean DEFAULT false NOT NULL,
    first_header_ms integer,
    admin_zeroed boolean DEFAULT false NOT NULL,
    CONSTRAINT provider_usage_cost_usd_nonneg CHECK ((cost_usd >= (0)::numeric)),
    CONSTRAINT provider_usage_priced_by_check CHECK ((priced_by = ANY (ARRAY['table'::text, 'admin'::text, 'litellm'::text, 'unknown'::text, 'fallback'::text, 'unmetered'::text])))
);--> statement-breakpoint
CREATE TABLE public.provider_usage_totals (
    model text NOT NULL,
    priced_by text NOT NULL,
    calls bigint NOT NULL,
    input_tokens numeric NOT NULL,
    output_tokens numeric NOT NULL,
    cache_read_input_tokens numeric NOT NULL,
    cache_creation_input_tokens numeric NOT NULL,
    cost_usd numeric NOT NULL,
    first_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.pull_requests (
    session_id uuid NOT NULL,
    url text NOT NULL,
    push_request_id uuid,
    owner_id text,
    repository_id text,
    number integer,
    head text,
    base text,
    receipt_id uuid,
    created_at timestamp with time zone DEFAULT now()
);--> statement-breakpoint
CREATE TABLE public.push_follow_ups (
    push_request_id uuid NOT NULL,
    session_id uuid NOT NULL,
    message text NOT NULL
);--> statement-breakpoint
CREATE TABLE public.push_intents (
    id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    turn_id bigint NOT NULL,
    attempt_id text NOT NULL,
    repository_id text NOT NULL,
    target_branch text NOT NULL,
    status text DEFAULT 'deferred'::text NOT NULL,
    pinned_revision integer,
    push_request_id uuid,
    refusal_code text,
    actor jsonb NOT NULL,
    approval_basis text,
    policy_source text,
    pull_request jsonb,
    claim_token uuid,
    lease_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    source_ref text,
    CONSTRAINT push_intents_refusal_check CHECK (((refusal_code IS NULL) OR (refusal_code = ANY (ARRAY['turn_ended_without_checkpoint'::text, 'turn_finalized_without_pin'::text, 'superseded_by_turn'::text, 'session_closed'::text, 'rejected_before'::text, 'request_open'::text, 'github_disabled'::text, 'over_workspace_ceiling'::text, 'repository_not_allowed'::text, 'checkpoint_unavailable'::text, 'source_missing'::text, 'attribution_mismatch'::text, 'uncommitted_changes'::text, 'pinned_source_invalid'::text])))),
    CONSTRAINT push_intents_shape_check CHECK ((((status <> ALL (ARRAY['pinned'::text, 'requested'::text])) OR (pinned_revision IS NOT NULL)) AND ((status = 'requested'::text) = (push_request_id IS NOT NULL)) AND ((status = ANY (ARRAY['failed'::text, 'cancelled'::text])) = (refusal_code IS NOT NULL)))),
    CONSTRAINT push_intents_status_check CHECK ((status = ANY (ARRAY['deferred'::text, 'pinned'::text, 'requested'::text, 'failed'::text, 'cancelled'::text])))
);--> statement-breakpoint
CREATE TABLE public.push_requests (
    id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    repository_id text NOT NULL,
    checkpoint_revision integer NOT NULL,
    git_commit text NOT NULL,
    target_branch text NOT NULL,
    state text DEFAULT 'requested'::text NOT NULL,
    requested_by jsonb NOT NULL,
    request_receipt_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_by jsonb,
    decided_at timestamp with time zone,
    decision_reason text,
    decision_receipt_id uuid,
    push_started_at timestamp with time zone,
    finished_at timestamp with time zone,
    push_error jsonb,
    push_receipt_id uuid,
    repository_binding text,
    push_attempts integer DEFAULT 0 NOT NULL,
    lease_expires_at timestamp with time zone,
    approval_basis text,
    approval_settings_revision integer,
    origin text DEFAULT 'direct'::text NOT NULL,
    flow text DEFAULT 'legacy'::text NOT NULL,
    pull_request_intent jsonb,
    pr_state text,
    pr_claim_token uuid,
    pr_lease_expires_at timestamp with time zone,
    pr_attempts integer DEFAULT 0 NOT NULL,
    pr_next_attempt_at timestamp with time zone,
    pr_error text,
    pr_error_details jsonb,
    pr_verified_number integer,
    pr_verified_head_sha text,
    pr_ended_at timestamp with time zone,
    CONSTRAINT push_requests_approval_basis_check CHECK (((approval_basis IS NULL) OR (approval_basis = ANY (ARRAY['human'::text, 'policy'::text])))),
    CONSTRAINT push_requests_checkpoint_revision_check CHECK ((checkpoint_revision >= 0)),
    CONSTRAINT push_requests_decision_check CHECK ((((state = 'requested'::text) = (decided_at IS NULL)) AND ((decided_at IS NULL) = (decided_by IS NULL)) AND ((decided_at IS NULL) = (decision_receipt_id IS NULL)))),
    CONSTRAINT push_requests_flow_check CHECK ((flow = ANY (ARRAY['legacy'::text, 'actions'::text]))),
    CONSTRAINT push_requests_git_commit_check CHECK ((git_commit ~ '^[0-9a-f]{40}$'::text)),
    CONSTRAINT push_requests_origin_check CHECK ((origin = ANY (ARRAY['direct'::text, 'intent'::text]))),
    CONSTRAINT push_requests_pr_state_check CHECK (((pr_state IS NULL) OR (pr_state = ANY (ARRAY['due'::text, 'opening'::text, 'opened'::text, 'closed_unrecorded'::text, 'uncertain'::text, 'failed'::text, 'cancelled'::text])))),
    CONSTRAINT push_requests_state_check CHECK ((state = ANY (ARRAY['requested'::text, 'approved'::text, 'rejected'::text, 'pushing'::text, 'pushed'::text, 'failed'::text]))),
    CONSTRAINT push_requests_target_branch_check CHECK (((target_branch = ('agent/'::text || (session_id)::text)) OR (target_branch ~ (('^agent/'::text || (session_id)::text) || '-[a-z0-9][a-z0-9-]{0,39}$'::text))))
);--> statement-breakpoint
CREATE TABLE public.queue_messages (
    id bigint NOT NULL,
    session_id uuid NOT NULL,
    turn_id bigint,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    visible_at timestamp with time zone DEFAULT now() NOT NULL,
    claimed_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    claim_token uuid
);--> statement-breakpoint
CREATE SEQUENCE public.queue_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
ALTER SEQUENCE public.queue_messages_id_seq OWNED BY public.queue_messages.id;--> statement-breakpoint
CREATE TABLE public.receipts (
    id uuid NOT NULL,
    owner_id text NOT NULL,
    operation text NOT NULL,
    target_ref jsonb NOT NULL,
    status public.receipt_status DEFAULT 'accepted'::public.receipt_status NOT NULL,
    result jsonb,
    error jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    actor jsonb,
    request_id text
);--> statement-breakpoint
CREATE TABLE public.repository_configs (
    workspace_id uuid NOT NULL,
    repository_id text NOT NULL,
    branch text NOT NULL,
    checked_at timestamp with time zone NOT NULL,
    outcome text NOT NULL,
    reason text,
    line integer,
    head_commit text,
    good_commit text,
    good_config jsonb,
    good_at timestamp with time zone,
    CONSTRAINT repository_configs_good_check CHECK ((((good_commit IS NULL) = (good_config IS NULL)) AND ((good_commit IS NULL) = (good_at IS NULL)))),
    CONSTRAINT repository_configs_outcome_check CHECK ((outcome = ANY (ARRAY['ok'::text, 'absent'::text, 'unreachable'::text, 'invalid'::text, 'unknown_version'::text])))
);--> statement-breakpoint
CREATE TABLE public.repository_docker_notices (
    agent_id uuid NOT NULL,
    repository_id text NOT NULL,
    config_commit text NOT NULL,
    notified_at timestamp with time zone NOT NULL,
    cleared_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.retired_catalog_mcp (
    name text NOT NULL,
    url text NOT NULL,
    credential_ref text NOT NULL,
    retired_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.retired_catalog_mcp_notices (
    session_id uuid NOT NULL,
    server text NOT NULL,
    noted_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.routine_proposals (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    topic_id uuid NOT NULL,
    turn_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    thread_ts text,
    draft jsonb NOT NULL,
    state text NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    started_by_user_id uuid,
    started_at timestamp with time zone,
    routine_id uuid,
    found_by_search jsonb,
    CONSTRAINT routine_proposals_state_check CHECK (
CASE state
    WHEN 'started'::text THEN ((started_by_user_id IS NOT NULL) AND (started_at IS NOT NULL) AND (routine_id IS NOT NULL))
    WHEN 'open'::text THEN ((started_by_user_id IS NULL) AND (started_at IS NULL) AND (routine_id IS NULL))
    WHEN 'expired'::text THEN ((started_by_user_id IS NULL) AND (started_at IS NULL) AND (routine_id IS NULL))
    ELSE false
END),
    CONSTRAINT routine_proposals_value_check CHECK (((channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND ((thread_ts IS NULL) OR (thread_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)) AND (expires_at > opened_at)))
);--> statement-breakpoint
CREATE TABLE public.routine_runs (
    id uuid NOT NULL,
    routine_id uuid NOT NULL,
    scheduled_at timestamp with time zone NOT NULL,
    state text NOT NULL,
    reason text,
    missed_count integer DEFAULT 0 NOT NULL,
    notice_ts text,
    session_id uuid,
    turn_sequence integer,
    session_tokens_at_start bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    session_tokens_at_end bigint,
    github_write_blocked_at timestamp with time zone,
    awaiting_input boolean DEFAULT false NOT NULL,
    marks jsonb,
    unread_targets jsonb DEFAULT '[]'::jsonb NOT NULL,
    manual boolean DEFAULT false NOT NULL,
    place_reads jsonb,
    CONSTRAINT routine_runs_end_tokens_check CHECK (((session_tokens_at_end IS NULL) OR (session_tokens_at_end >= 0))),
    CONSTRAINT routine_runs_missed_check CHECK (((missed_count >= 0) AND ((NOT (reason IS DISTINCT FROM 'server_down'::text)) = (missed_count >= 1)))),
    CONSTRAINT routine_runs_reason_check CHECK ((((state <> 'skipped'::text) OR (reason IS NOT NULL)) AND ((reason IS NULL) OR (state = ANY (ARRAY['skipped'::text, 'failed'::text]))) AND ((reason IS NULL) OR (reason = ANY (ARRAY['agent_stopped'::text, 'awaited_input'::text, 'budget_refused'::text, 'budget_zero'::text, 'channel_shared'::text, 'failed'::text, 'guest_instructions'::text, 'membership_unconfirmed'::text, 'no_agent_admin'::text, 'place_unreachable'::text, 'previous_run_open'::text, 'provider_refused'::text, 'server_down'::text, 'sharing_unconfirmed'::text, 'source_unreadable'::text, 'thread_work_stopped'::text, 'unchanged'::text, 'writer_unconfirmed'::text]))))),
    CONSTRAINT routine_runs_state_check CHECK (((state = ANY (ARRAY['open'::text, 'ended'::text, 'skipped'::text, 'failed'::text])) AND ((state = 'open'::text) = (ended_at IS NULL)))),
    CONSTRAINT routine_runs_value_check CHECK ((((notice_ts IS NULL) OR (notice_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)) AND ((turn_sequence IS NULL) OR (turn_sequence >= 1)) AND ((session_tokens_at_start IS NULL) OR (session_tokens_at_start >= 0))))
);--> statement-breakpoint
CREATE TABLE public.routines (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    created_by_user_id uuid,
    name text NOT NULL,
    instructions text NOT NULL,
    schedule jsonb NOT NULL,
    time_zone text NOT NULL,
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    thread_ts text,
    run_token_max bigint,
    state text NOT NULL,
    paused_reason text,
    next_run_at timestamp with time zone,
    consecutive_misses integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    kind text DEFAULT 'task'::text NOT NULL,
    sources jsonb,
    maker_checked boolean DEFAULT false NOT NULL,
    resumed_at timestamp with time zone,
    instructions_by_user_id uuid,
    instructions_by_kind text,
    revision integer DEFAULT 0 NOT NULL,
    found_by_search jsonb,
    CONSTRAINT routines_kind_check CHECK (((kind = ANY (ARRAY['task'::text, 'look_around'::text])) AND
CASE
    WHEN (kind = 'look_around'::text) THEN ((thread_ts IS NULL) AND (sources IS NOT NULL) AND
    CASE
        WHEN (jsonb_typeof(sources) = 'array'::text) THEN (jsonb_array_length(sources) >= 1)
        ELSE false
    END)
    ELSE (sources IS NULL)
END)),
    CONSTRAINT routines_run_token_max_check CHECK (((run_token_max IS NULL) OR (run_token_max > 0))),
    CONSTRAINT routines_state_check CHECK (((state = ANY (ARRAY['on'::text, 'paused'::text, 'ended'::text, 'deleted'::text])) AND ((state = 'paused'::text) = (paused_reason IS NOT NULL)) AND ((paused_reason IS NULL) OR (paused_reason = ANY (ARRAY['person'::text, 'misses'::text, 'ignored'::text, 'managing_team_changed'::text]))) AND ((paused_reason IS DISTINCT FROM 'ignored'::text) OR (kind = 'look_around'::text)) AND ((state = 'deleted'::text) = (deleted_at IS NOT NULL)))),
    CONSTRAINT routines_value_check CHECK (((name <> ''::text) AND (instructions <> ''::text) AND (time_zone <> ''::text) AND ((schedule ->> 'kind'::text) = ANY (ARRAY['once'::text, 'daily'::text, 'weekdays'::text, 'weekly'::text, 'monthly'::text, 'every_hours'::text])) AND (channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND ((thread_ts IS NULL) OR (thread_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)) AND (consecutive_misses >= 0)))
);--> statement-breakpoint
CREATE TABLE public.scheduler_pass_totals (
    id boolean DEFAULT true NOT NULL,
    completed bigint NOT NULL,
    more bigint NOT NULL,
    duration_seconds double precision NOT NULL,
    duration_le bigint[] NOT NULL,
    launches bigint NOT NULL,
    reconciled bigint NOT NULL,
    idle_stops bigint NOT NULL,
    workspaces_scanned bigint NOT NULL,
    reconcile_seconds double precision NOT NULL,
    make_room_seconds double precision NOT NULL,
    fill_seconds double precision NOT NULL,
    workspaces_seconds double precision NOT NULL,
    last_pass_end_at timestamp with time zone NOT NULL,
    failed bigint DEFAULT 0 NOT NULL,
    CONSTRAINT scheduler_pass_totals_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.secret_values (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    owner_ref text NOT NULL,
    purpose text NOT NULL,
    secret_version integer NOT NULL,
    key_version integer NOT NULL,
    nonce bytea NOT NULL,
    ciphertext bytea NOT NULL,
    last4 text NOT NULL,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT secret_values_last4_check CHECK ((length(last4) = 4)),
    CONSTRAINT secret_values_versions_check CHECK (((secret_version > 0) AND (key_version > 0)))
);--> statement-breakpoint
CREATE TABLE public.session_achievements (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    agent_id uuid,
    agent_release_id text,
    rule_id uuid NOT NULL,
    rule_family_id uuid NOT NULL,
    type_id uuid NOT NULL,
    title text NOT NULL,
    link text NOT NULL,
    evidence_kind text NOT NULL,
    evidence_id text,
    payload jsonb,
    judge text NOT NULL,
    probability double precision,
    judgment_id uuid NOT NULL,
    review_state text NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    review_note text,
    superseded_at timestamp with time zone,
    superseded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_achievements_auto_check CHECK (((review_state <> 'auto'::text) OR (evidence_kind = ANY (ARRAY['github_pull_request'::text, 'github_review'::text])))),
    CONSTRAINT session_achievements_evidence_id_check CHECK (((evidence_id IS NULL) = (evidence_kind = 'conversation'::text))),
    CONSTRAINT session_achievements_evidence_kind_check CHECK ((evidence_kind = ANY (ARRAY['github_pull_request'::text, 'github_review'::text, 'out_file'::text, 'conversation'::text]))),
    CONSTRAINT session_achievements_judge_check CHECK ((judge = ANY (ARRAY['always'::text, 'luna'::text]))),
    CONSTRAINT session_achievements_probability_check CHECK ((((probability IS NULL) = (judge = 'always'::text)) AND ((probability IS NULL) OR ((probability >= (0)::double precision) AND (probability <= (1)::double precision))))),
    CONSTRAINT session_achievements_review_state_check CHECK ((review_state = ANY (ARRAY['auto'::text, 'needs_review'::text, 'confirmed'::text, 'rejected'::text]))),
    CONSTRAINT session_achievements_reviewed_check CHECK (((reviewed_by IS NULL) = (reviewed_at IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.session_cleanup_sweep (
    id boolean DEFAULT true NOT NULL,
    last_run_at timestamp with time zone NOT NULL,
    after_created_at timestamp with time zone,
    after_id uuid,
    CONSTRAINT session_cleanup_sweep_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.session_cleanups (
    session_id uuid NOT NULL,
    workspace_id uuid,
    state text NOT NULL,
    notice_id uuid NOT NULL,
    period_days integer NOT NULL,
    last_used_at timestamp with time zone NOT NULL,
    notified_at timestamp with time zone NOT NULL,
    slack_notice text NOT NULL,
    notice_settled_at timestamp with time zone,
    delete_after timestamp with time zone,
    deleted_at timestamp with time zone,
    purge_after timestamp with time zone,
    purge_claimed_at timestamp with time zone,
    purged_at timestamp with time zone,
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    deferred_at timestamp with time zone,
    deferred_reason text,
    CONSTRAINT session_cleanups_deferred_check CHECK ((((deferred_at IS NULL) = (deferred_reason IS NULL)) AND ((deferred_at IS NULL) OR (state = 'restored'::text)) AND ((deferred_reason IS NULL) OR (deferred_reason = ANY (ARRAY['push_request_undecided'::text, 'recovery_required'::text]))))),
    CONSTRAINT session_cleanups_state_check CHECK ((((state <> ALL (ARRAY['deleted'::text, 'purging'::text, 'purged'::text])) OR ((deleted_at IS NOT NULL) AND (purge_after IS NOT NULL))) AND ((state <> 'purging'::text) OR (purge_claimed_at IS NOT NULL)) AND ((state <> 'purged'::text) OR (purged_at IS NOT NULL)) AND ((state <> 'restored'::text) OR (restored_at IS NOT NULL)))),
    CONSTRAINT session_cleanups_value_check CHECK (((state = ANY (ARRAY['notified'::text, 'deleted'::text, 'purging'::text, 'purged'::text, 'restored'::text])) AND (slack_notice = ANY (ARRAY['pending'::text, 'sent'::text, 'no_thread'::text, 'failed'::text])) AND ((period_days >= 30) AND (period_days <= 3650))))
);--> statement-breakpoint
CREATE TABLE public.session_commit_attributions (
    session_id uuid NOT NULL,
    digest text NOT NULL,
    author_name text NOT NULL,
    author_email text NOT NULL,
    co_author_name text,
    co_author_email text,
    agent_session text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_commit_attributions_co_author_check CHECK (((co_author_name IS NULL) = (co_author_email IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.session_ending_notices (
    receipt_id uuid NOT NULL,
    user_id uuid NOT NULL,
    asked_as text NOT NULL,
    way text NOT NULL,
    told_at timestamp with time zone DEFAULT now() NOT NULL,
    seen_at timestamp with time zone,
    CONSTRAINT session_ending_notices_check CHECK (((asked_as = ANY (ARRAY['requester'::text, 'agent_admin'::text, 'workspace_admin'::text])) AND (way = ANY (ARRAY['slack'::text, 'inbox'::text]))))
);--> statement-breakpoint
CREATE TABLE public.session_endings (
    receipt_id uuid NOT NULL,
    session_id uuid NOT NULL,
    turn_id bigint,
    open_push_ids uuid[] NOT NULL,
    work jsonb,
    gone_at timestamp with time zone,
    told_at timestamp with time zone,
    next_look_at timestamp with time zone DEFAULT now(),
    read_due_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    saved_at timestamp with time zone,
    continued_at timestamp with time zone
);--> statement-breakpoint
CREATE TABLE public.session_event_archives (
    session_id uuid NOT NULL,
    from_id bigint NOT NULL,
    through_id bigint NOT NULL,
    object_key text NOT NULL,
    version_id text NOT NULL,
    sha256 text NOT NULL,
    event_count integer NOT NULL,
    bytes bigint NOT NULL,
    last_created_at timestamp with time zone NOT NULL,
    last_occurred_at timestamp with time zone NOT NULL,
    activity jsonb DEFAULT '{"last": null, "window": {"since": null, "events": 0, "complete": false}, "tool_count": 0, "error_count": 0, "current_tool": null, "subagent_count": 0}'::jsonb NOT NULL,
    activity_through bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_event_archives_range_check CHECK (((from_id <= through_id) AND (event_count > 0)))
);--> statement-breakpoint
CREATE TABLE public.session_forks (
    id uuid NOT NULL,
    owner_id text NOT NULL,
    request_key text NOT NULL,
    source_session_id uuid NOT NULL,
    source_revision integer NOT NULL,
    source_manifest_ref text NOT NULL,
    source_manifest_sha256 text NOT NULL,
    source_manifest_version text NOT NULL,
    status text DEFAULT 'requested'::text NOT NULL,
    failure_reason text,
    copied jsonb,
    first_input text,
    requested_by uuid NOT NULL,
    origin jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    cleaned_at timestamp with time zone,
    CONSTRAINT session_forks_status_check CHECK (((status = ANY (ARRAY['requested'::text, 'copying'::text, 'copied'::text, 'opened'::text, 'failed'::text])) AND ((status = 'failed'::text) = (failure_reason IS NOT NULL)) AND ((status = ANY (ARRAY['copied'::text, 'opened'::text])) = (copied IS NOT NULL)) AND ((status = ANY (ARRAY['opened'::text, 'failed'::text])) = (settled_at IS NOT NULL)) AND ((cleaned_at IS NULL) OR (status = 'failed'::text))))
);--> statement-breakpoint
CREATE TABLE public.session_links (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid,
    surface text DEFAULT 'slack'::text NOT NULL,
    installation_id uuid NOT NULL,
    surface_binding_id uuid NOT NULL,
    surface_ref text NOT NULL,
    channel_id text NOT NULL,
    thread_id text NOT NULL,
    opened_by_ts text NOT NULL,
    agent_id uuid NOT NULL,
    release_id text NOT NULL,
    role text DEFAULT 'primary'::text NOT NULL,
    visibility text DEFAULT 'full'::text NOT NULL,
    muted boolean DEFAULT false NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    answered_through integer DEFAULT 0 NOT NULL,
    closed_at timestamp with time zone,
    closed_reason text,
    report_mode text,
    mirror_instructions boolean DEFAULT true NOT NULL,
    post_prompts boolean DEFAULT true NOT NULL,
    after_turn_since timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_links_closed_check CHECK (((closed_at IS NULL) = (closed_reason IS NULL))),
    CONSTRAINT session_links_closed_reason_check CHECK ((closed_reason = ANY (ARRAY['completed'::text, 'cancelled'::text, 'failed'::text, 'abandoned'::text]))),
    CONSTRAINT session_links_report_mode_check CHECK (((report_mode IS NULL) OR (report_mode = ANY (ARRAY['notify_only'::text, 'progress'::text, 'per_step'::text, 'none'::text])))),
    CONSTRAINT session_links_revision_check CHECK ((revision >= 1)),
    CONSTRAINT session_links_role_check CHECK ((role = ANY (ARRAY['primary'::text, 'mirror'::text]))),
    CONSTRAINT session_links_surface_check CHECK ((surface = 'slack'::text)),
    CONSTRAINT session_links_visibility_check CHECK ((visibility = ANY (ARRAY['full'::text, 'summary'::text])))
);--> statement-breakpoint
CREATE TABLE public.session_model_usage (
    session_id uuid NOT NULL,
    model text NOT NULL,
    session_created_at timestamp with time zone NOT NULL,
    agent_id uuid,
    input_tokens bigint NOT NULL,
    output_tokens bigint NOT NULL,
    cache_read_input_tokens bigint NOT NULL,
    cache_creation_input_tokens bigint NOT NULL,
    cost_usd numeric(14,6) NOT NULL,
    cache_creation_1h_input_tokens bigint
);--> statement-breakpoint
CREATE TABLE public.session_opened_files (
    session_id uuid NOT NULL,
    file_id text NOT NULL,
    turn_sequence integer NOT NULL,
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    name text
);--> statement-breakpoint
CREATE TABLE public.session_outcomes (
    id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    agent_release_id text,
    agent_id uuid,
    type text NOT NULL,
    url text NOT NULL,
    repository_id text,
    external_id text,
    state text NOT NULL,
    state_changed_at timestamp with time zone NOT NULL,
    merged_at timestamp with time zone,
    closed_at timestamp with time zone,
    state_checked_at timestamp with time zone,
    lease_token uuid,
    lease_expires_at timestamp with time zone,
    check_error text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    receipt_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    files_added integer,
    files_modified integer,
    files_removed integer,
    CONSTRAINT session_outcomes_check_error_check CHECK (((check_error IS NULL) OR (check_error = ANY (ARRAY['not_found'::text, 'forge_failed'::text, 'github_refused'::text])))),
    CONSTRAINT session_outcomes_lease_check CHECK (((lease_token IS NULL) = (lease_expires_at IS NULL))),
    CONSTRAINT session_outcomes_pull_request_state_check CHECK (((type <> 'github_pull_request'::text) OR (state = ANY (ARRAY['open'::text, 'merged'::text, 'closed'::text])))),
    CONSTRAINT session_outcomes_review_state_check CHECK (((type <> 'github_review'::text) OR (state = 'submitted'::text))),
    CONSTRAINT session_outcomes_type_check CHECK ((type = ANY (ARRAY['github_pull_request'::text, 'github_review'::text])))
);--> statement-breakpoint
CREATE TABLE public.session_pre_metering_cost (
    session_id uuid NOT NULL,
    session_created_at timestamp with time zone NOT NULL,
    cost_usd numeric(14,6) NOT NULL
);--> statement-breakpoint
CREATE TABLE public.session_progress_notes (
    session_id uuid NOT NULL,
    turn_sequence integer NOT NULL,
    plan text,
    now text,
    changed text,
    learned text,
    blocked_on text,
    revision integer DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_progress_notes_said_check CHECK (((plan IS NOT NULL) OR (now IS NOT NULL)))
);--> statement-breakpoint
CREATE TABLE public.session_pushes (
    id uuid NOT NULL,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    turn_sequence integer,
    request_id text NOT NULL,
    actor jsonb NOT NULL,
    repository_id text NOT NULL,
    ref text NOT NULL,
    previous_commit text,
    commit text,
    state text DEFAULT 'sent'::text NOT NULL,
    reason text,
    sent_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    CONSTRAINT session_pushes_state_check CHECK (((state = ANY (ARRAY['sent'::text, 'pushed'::text, 'refused'::text])) AND ((state = 'sent'::text) = (ended_at IS NULL))))
);--> statement-breakpoint
CREATE TABLE public.session_repository_attachments (
    session_id uuid NOT NULL,
    repository_id text NOT NULL,
    attempt_id text NOT NULL,
    branch text NOT NULL,
    status text NOT NULL,
    git_commit text,
    failure text,
    receipt_id uuid NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT session_repository_attachments_settled_check CHECK ((((status = 'attached'::text) = (git_commit IS NOT NULL)) AND ((status = 'failed'::text) = (failure IS NOT NULL)) AND ((status = 'pending'::text) = (settled_at IS NULL)))),
    CONSTRAINT session_repository_attachments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'attached'::text, 'failed'::text])))
);--> statement-breakpoint
CREATE TABLE public.session_repository_commands (
    session_id uuid NOT NULL,
    repository_id text NOT NULL,
    turn_id bigint NOT NULL,
    attempt_id text NOT NULL,
    moment text NOT NULL,
    config_commit text NOT NULL,
    config_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    can_report boolean DEFAULT false NOT NULL,
    outcome text,
    reported_at timestamp with time zone,
    reason text,
    CONSTRAINT session_repository_commands_moment_check CHECK ((moment = ANY (ARRAY['session_start'::text, 'resume'::text]))),
    CONSTRAINT session_repository_commands_outcome_check CHECK ((((outcome IS NULL) = (reported_at IS NULL)) AND (outcome = ANY (ARRAY['succeeded'::text, 'refused'::text, 'command_failed'::text, 'no_result'::text]))))
);--> statement-breakpoint
CREATE TABLE public.session_repository_pins (
    session_id uuid NOT NULL,
    repository_id text NOT NULL,
    git_commit text NOT NULL,
    pinned_at timestamp with time zone DEFAULT now() NOT NULL,
    restore_failed_at timestamp with time zone,
    CONSTRAINT session_repository_pins_commit_check CHECK ((git_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'::text))
);--> statement-breakpoint
CREATE TABLE public.session_sent_files (
    id uuid NOT NULL,
    session_id uuid NOT NULL,
    turn_sequence integer NOT NULL,
    attempt_id text NOT NULL,
    link_id uuid NOT NULL,
    "position" integer NOT NULL,
    path text NOT NULL,
    state text DEFAULT 'picked'::text NOT NULL,
    kept text,
    sha256 text,
    bytes bigint,
    object_key text,
    object_version text,
    slack_file_id text,
    tries integer DEFAULT 0 NOT NULL,
    next_at timestamp with time zone,
    stopped_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_sent_files_kept_check CHECK ((((state = 'kept'::text) = (kept IS NOT NULL)) AND ((kept IS NULL) OR (kept = ANY (ARRAY['secret'::text, 'unchecked'::text, 'too_large'::text, 'missing'::text, 'shared'::text, 'no_answer'::text, 'withheld'::text, 'no_permission'::text, 'refused'::text, 'unsure'::text, 'stopped'::text]))))),
    CONSTRAINT session_sent_files_object_check CHECK (((state = ANY (ARRAY['picked'::text, 'kept'::text])) OR ((object_key IS NOT NULL) AND (sha256 IS NOT NULL) AND (bytes IS NOT NULL)))),
    CONSTRAINT session_sent_files_state_check CHECK ((state = ANY (ARRAY['picked'::text, 'clear'::text, 'uploaded'::text, 'posted'::text, 'kept'::text])))
);--> statement-breakpoint
CREATE TABLE public.session_share_targets (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    session_id uuid NOT NULL,
    user_id uuid,
    team_id uuid,
    added_by uuid,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT session_share_targets_one_check CHECK (((user_id IS NULL) <> (team_id IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.session_shares (
    session_id uuid NOT NULL,
    owner_id text NOT NULL,
    workspace_id uuid NOT NULL,
    scope text NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    CONSTRAINT session_shares_scope_check CHECK ((scope = ANY (ARRAY['private'::text, 'people'::text, 'team'::text, 'workspace'::text, 'private_channel'::text])))
);--> statement-breakpoint
CREATE TABLE public.session_stops (
    session_id uuid NOT NULL,
    idempotency_key text NOT NULL,
    cancelled integer NOT NULL,
    running_turn_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    kind text DEFAULT 'stop'::text NOT NULL,
    own_input_of uuid,
    others_wait boolean DEFAULT false NOT NULL,
    through_turn integer,
    by_user_id uuid,
    requests_cancelled integer DEFAULT 0 NOT NULL,
    waits integer DEFAULT 0 NOT NULL,
    asked_by uuid
);--> statement-breakpoint
CREATE TABLE public.session_title_requests (
    session_id uuid NOT NULL,
    attempt_id text NOT NULL,
    token_hash bytea NOT NULL,
    auth_revision integer NOT NULL,
    issued_title text,
    claimed_at timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.session_unread_files (
    session_id uuid NOT NULL,
    file_id text NOT NULL,
    reason text NOT NULL,
    CONSTRAINT session_unread_files_reason_check CHECK ((reason = ANY (ARRAY['no_permission'::text, 'too_large'::text, 'unsupported'::text, 'external'::text, 'deleted'::text, 'failed'::text, 'too_many'::text, 'outsider'::text, 'unknown_poster'::text])))
);--> statement-breakpoint
CREATE TABLE public.sessions (
    id uuid NOT NULL,
    claude_session_id text,
    owner_id text NOT NULL,
    repo_url text,
    branch text,
    status public.session_status DEFAULT 'queued'::public.session_status NOT NULL,
    pod_id text,
    pinned boolean DEFAULT false NOT NULL,
    last_turn_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    admission_state public.admission_state DEFAULT 'active'::public.admission_state NOT NULL,
    revision integer DEFAULT 0 NOT NULL,
    lease_epoch integer DEFAULT 0 NOT NULL,
    execution_id text,
    repository_id text,
    checkpoint_revision integer,
    checkpoint_committed_at timestamp with time zone,
    execution_generation integer DEFAULT 0 NOT NULL,
    auth_revision integer DEFAULT 0 NOT NULL,
    workspace_id uuid,
    created_by_user_id uuid,
    agent_release_id text,
    checkpoint_pending_reason text,
    checkpoint_pending_attempt_id text,
    last_transcript_persisted_at timestamp with time zone,
    cost_usd numeric(14,6) DEFAULT 0 NOT NULL,
    workspace_reclaim_id text,
    workspace_reclaim_workspace_id text,
    workspace_reclaim_claimed_at timestamp with time zone,
    workspace_reclaimed_at timestamp with time zone,
    checkpoint_fallback_revision integer,
    checkpoint_restore_attempt_id text,
    context_reset_turn_sequence integer,
    context_reset_checkpoint_revision integer,
    input_announced boolean DEFAULT false NOT NULL,
    execution_revoked_at timestamp with time zone,
    execution_revoked_reason text,
    restore_attempt_id text,
    restore_failure_count integer DEFAULT 0 NOT NULL,
    restore_retry_at timestamp with time zone,
    restore_failure_reason text,
    partition text DEFAULT 'default'::text NOT NULL,
    provider_tokens bigint DEFAULT 0 NOT NULL,
    unmetered boolean DEFAULT false NOT NULL,
    created_by_api_key_id uuid,
    takeover_required_at timestamp with time zone,
    repository_mode text DEFAULT 'repository'::text NOT NULL,
    title text,
    channel text,
    model text,
    pause_reason text,
    permission_wait_override jsonb,
    title_source text DEFAULT 'user'::text NOT NULL,
    first_worker_image text,
    runtime_engine text,
    runtime_sdk_version text,
    runtime_cli_version text,
    runtime_profile_sha256 text,
    checkpoint_collection_settled_at timestamp with time zone,
    attached_repository_ids text[],
    platform_prompt jsonb,
    github_policy_source text DEFAULT 'release'::text NOT NULL,
    github_policy_start jsonb,
    mcp_start jsonb,
    extensions jsonb,
    legacy_runtime_configs jsonb,
    runtime_spec jsonb,
    spec_source jsonb,
    spec_source_digest text,
    spec_digest text,
    engine_settings_start jsonb,
    usage_basis text,
    usage_team_id uuid,
    requester_kind text,
    requester_id text,
    caller_limit jsonb,
    caller_limit_digest text,
    paused_at timestamp with time zone,
    workspace_mcp_start jsonb,
    preview boolean DEFAULT false NOT NULL,
    personal_subjects uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    parent_conversation_id uuid,
    source_deleted_at timestamp with time zone,
    task_request jsonb,
    task_interpretation jsonb,
    task_closing jsonb,
    task_closed_reason text,
    workspace_retained_until timestamp with time zone,
    dormant_since timestamp with time zone,
    token_pause_base bigint DEFAULT 0 NOT NULL,
    release_unapplied_id text,
    release_unapplied_reason text,
    forked_from_session_id uuid,
    forked_from_revision integer,
    context_restart_requested_at timestamp with time zone,
    workspace_restore_revision integer,
    execution_revoked_by text,
    admin_stop jsonb,
    task_closed_at timestamp with time zone,
    workspace_stamp jsonb,
    closed_unfinished boolean,
    closed_to_guests boolean DEFAULT false NOT NULL,
    told_channel_ids text[],
    found_by_search jsonb,
    workspace_away_attempt_id text,
    restore_success_count integer DEFAULT 0 NOT NULL,
    unsaved_turn_sequence integer,
    unsaved_told_at timestamp with time zone,
    handed_by_agent_id uuid,
    handed_from_session_id uuid,
    handed_share_scope text,
    CONSTRAINT sessions_channel_check CHECK ((channel = ANY (ARRAY['web'::text, 'slack'::text, 'api'::text]))),
    CONSTRAINT sessions_cost_usd_nonneg CHECK ((cost_usd >= (0)::numeric)),
    CONSTRAINT sessions_execution_revoked_check CHECK ((((execution_revoked_at IS NULL) = (execution_revoked_reason IS NULL)) AND ((execution_revoked_by IS NULL) OR ((execution_revoked_at IS NOT NULL) AND (execution_revoked_by = ANY (ARRAY['operator'::text, 'admin'::text])))))),
    CONSTRAINT sessions_github_policy_source_check CHECK ((github_policy_source = ANY (ARRAY['release'::text, 'agent'::text]))),
    CONSTRAINT sessions_pause_reason_check CHECK (((pause_reason IS NULL) OR ((pause_reason = ANY (ARRAY['awaiting_input'::text, 'emergency_stopped'::text, 'heavy_token_use'::text])) AND (admission_state = ANY (ARRAY['pausing'::public.admission_state, 'paused'::public.admission_state]))))),
    CONSTRAINT sessions_repository_mode_check CHECK ((((repository_mode = 'repository'::text) AND (repo_url IS NOT NULL) AND (branch IS NOT NULL)) OR ((repository_mode = 'none'::text) AND (repository_id IS NULL) AND (repo_url IS NULL) AND (branch IS NULL)))),
    CONSTRAINT sessions_restore_failure_count_check CHECK ((restore_failure_count >= 0)),
    CONSTRAINT sessions_spec_check CHECK ((((runtime_spec IS NULL) = (spec_source IS NULL)) AND ((runtime_spec IS NULL) = (spec_source_digest IS NULL)) AND ((runtime_spec IS NULL) = (spec_digest IS NULL)))),
    CONSTRAINT sessions_task_closed_reason_check CHECK (((task_closed_reason IS NULL) OR ((task_closed_reason = ANY (ARRAY['completed'::text, 'cancelled'::text, 'failed'::text, 'abandoned'::text])) AND (admission_state = ANY (ARRAY['closing'::public.admission_state, 'closed'::public.admission_state]))))),
    CONSTRAINT sessions_title_source_check CHECK ((title_source = ANY (ARRAY['derived'::text, 'user'::text, 'generated'::text])))
);--> statement-breakpoint
CREATE TABLE public.settings_generation (
    id integer DEFAULT 1 NOT NULL,
    generation bigint DEFAULT 0 NOT NULL,
    seed_decided_at timestamp with time zone,
    CONSTRAINT settings_generation_single_check CHECK ((id = 1))
);--> statement-breakpoint
CREATE SEQUENCE public.setup_link_epoch
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
CREATE TABLE public.setup_links (
    token_hash bytea NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    epoch bigint NOT NULL,
    id uuid,
    email text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.skill_default_installs (
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    set_by uuid,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT skill_default_installs_name_check CHECK ((name ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'::text))
);--> statement-breakpoint
CREATE TABLE public.skill_git_sources (
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    connection_id uuid NOT NULL,
    installation_id bigint NOT NULL,
    repository_id bigint NOT NULL,
    repository text NOT NULL,
    path text NOT NULL,
    ref text NOT NULL,
    sync_enabled boolean DEFAULT true NOT NULL,
    last_checked_at timestamp with time zone,
    last_check jsonb,
    checking_until timestamp with time zone,
    checking_token uuid,
    check_again jsonb,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    auto_approve text DEFAULT 'off'::text NOT NULL,
    auto_approve_requested_by uuid,
    auto_approve_consented_by uuid,
    auto_approve_grant_id uuid,
    auto_approve_checks_grant_id uuid,
    access text DEFAULT 'installation'::text NOT NULL,
    repository_source_id uuid NOT NULL,
    CONSTRAINT skill_git_sources_access_check CHECK ((access = ANY (ARRAY['installation'::text, 'public'::text]))),
    CONSTRAINT skill_git_sources_auto_approve_check CHECK (((auto_approve = ANY (ARRAY['off'::text, 'requested'::text, 'on'::text])) AND ((auto_approve = 'off'::text) = (auto_approve_requested_by IS NULL)) AND ((auto_approve = 'on'::text) = (auto_approve_consented_by IS NOT NULL)) AND ((auto_approve = 'on'::text) = (auto_approve_grant_id IS NOT NULL)))),
    CONSTRAINT skill_git_sources_ids_check CHECK (((installation_id > 0) AND (repository_id > 0))),
    CONSTRAINT skill_git_sources_name_check CHECK ((name ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT skill_git_sources_repository_name_check CHECK (((repository_source_id IS NULL) = (strpos(name, ':'::text) = 0))),
    CONSTRAINT skill_git_sources_repository_sync_check CHECK (((repository_source_id IS NULL) OR (NOT sync_enabled)))
);--> statement-breakpoint
CREATE TABLE public.skill_repositories (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    repository_id bigint NOT NULL,
    repository text NOT NULL,
    ref text NOT NULL,
    access text DEFAULT 'public'::text NOT NULL,
    connection_id uuid NOT NULL,
    installation_id bigint NOT NULL,
    owner_id bigint NOT NULL,
    license text,
    generation bigint DEFAULT 1 NOT NULL,
    last_commit text,
    last_sync jsonb,
    last_checked_at timestamp with time zone,
    checking_until timestamp with time zone,
    checking_token uuid,
    check_again jsonb,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    removed_at timestamp with time zone,
    removed_by uuid,
    source_name text NOT NULL,
    CONSTRAINT skill_repositories_access_check CHECK ((access = ANY (ARRAY['public'::text, 'installation'::text]))),
    CONSTRAINT skill_repositories_ids_check CHECK (((installation_id > 0) AND (repository_id > 0) AND (owner_id > 0) AND (generation > 0))),
    CONSTRAINT skill_repositories_removed_check CHECK (((removed_at IS NULL) = (removed_by IS NULL))),
    CONSTRAINT skill_repositories_source_name_check CHECK ((source_name ~ '^[a-z0-9][a-z0-9-]{0,62}$'::text))
);--> statement-breakpoint
CREATE TABLE public.skill_repository_skills (
    id uuid NOT NULL,
    skill_repository_id uuid NOT NULL,
    path text NOT NULL,
    name text,
    description text,
    license text,
    tree_sha text NOT NULL,
    passed_tree_sha text,
    file_count integer NOT NULL,
    total_bytes bigint NOT NULL,
    has_scripts boolean NOT NULL,
    listing_issues jsonb DEFAULT '[]'::jsonb NOT NULL,
    present boolean DEFAULT true NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    enabled_by uuid,
    enabled_at timestamp with time zone,
    enable_grant_id uuid,
    last_gate jsonb,
    notice jsonb,
    acknowledged_at timestamp with time zone,
    acknowledged_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT skill_repository_skills_enabled_check CHECK (((NOT enabled) OR (enable_grant_id IS NOT NULL))),
    CONSTRAINT skill_repository_skills_name_check CHECK (((name IS NULL) OR (name ~ '^[a-z0-9][a-z0-9-]{0,63}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.slack_app_cleanups (
    slack_app_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    receipt_id uuid,
    attempts integer NOT NULL,
    next_at timestamp with time zone,
    delete_refused boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.slack_app_questions (
    slack_app_id uuid NOT NULL,
    tried_of text NOT NULL,
    tried_at timestamp with time zone NOT NULL,
    made_of text,
    questions jsonb,
    sent text
);--> statement-breakpoint
CREATE TABLE public.slack_apps (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind text NOT NULL,
    agent_id uuid,
    state text NOT NULL,
    app_id text,
    client_id text,
    redirect_url text NOT NULL,
    created_by_token_user text,
    created_by uuid,
    signing_secret_ref text,
    client_secret_ref text,
    bot_token_ref text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    events_state text DEFAULT 'pending'::text NOT NULL,
    events_checked_at timestamp with time zone,
    events_error text,
    events_url text,
    events_received_at timestamp with time zone,
    manifest_sync_error text,
    manifest_sync_checked_at timestamp with time zone,
    bot_scopes text[],
    notice_hold text,
    notice_hold_channel_id text,
    notice_outbox_key text,
    approval_started_by uuid,
    approval_started_at timestamp with time zone,
    approved_by uuid,
    approved_at timestamp with time zone,
    CONSTRAINT slack_apps_agent_check CHECK (((kind = 'agent'::text) = (agent_id IS NOT NULL))),
    CONSTRAINT slack_apps_created_check CHECK (((state <> ALL (ARRAY['created'::text, 'deleting'::text, 'deleted'::text])) OR ((app_id IS NOT NULL) AND (client_id IS NOT NULL)))),
    CONSTRAINT slack_apps_events_state_check CHECK ((events_state = ANY (ARRAY['pending'::text, 'verified'::text, 'failed'::text]))),
    CONSTRAINT slack_apps_kind_check CHECK ((kind = ANY (ARRAY['agent'::text, 'link'::text, 'manual'::text]))),
    CONSTRAINT slack_apps_manifest_sync_error_check CHECK (((manifest_sync_error IS NULL) OR (manifest_sync_error = ANY (ARRAY['config_token_inactive'::text, 'events_url_unset'::text, 'slack_refused'::text, 'no_answer'::text])))),
    CONSTRAINT slack_apps_notice_hold_check CHECK ((((notice_hold IS NULL) = (notice_hold_channel_id IS NULL)) AND ((notice_hold IS NULL) OR (notice_hold = 'invite_needed'::text)))),
    CONSTRAINT slack_apps_state_check CHECK ((state = ANY (ARRAY['creating'::text, 'created'::text, 'failed'::text, 'abandoned'::text, 'deleting'::text, 'deleted'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_channel_kind_checks (
    installation_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    channel_id text NOT NULL,
    checked_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.slack_channel_lifecycle (
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    last_event_us bigint NOT NULL,
    last_join_us bigint,
    last_leave_us bigint
);--> statement-breakpoint
CREATE TABLE public.slack_channel_member_cache (
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    member_ids text[] DEFAULT '{}'::text[] NOT NULL,
    fetched_at timestamp with time zone,
    invalidated_at timestamp with time zone,
    CONSTRAINT slack_channel_member_cache_time_check CHECK (((fetched_at IS NOT NULL) OR (invalidated_at IS NOT NULL)))
);--> statement-breakpoint
COMMENT ON TABLE public.slack_channel_member_cache IS 'Temporary cache for the channel member check, 5 minutes: Slack user ids and read times only.';--> statement-breakpoint
CREATE TABLE public.slack_config_tokens (
    workspace_id uuid NOT NULL,
    state text NOT NULL,
    access_expires_at timestamp with time zone,
    issuer_user_id text,
    issuer_team_id text,
    previous_issuer_user_id text,
    issuer_changed_at timestamp with time zone,
    lease_id uuid,
    lease_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT slack_config_tokens_deleted_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT slack_config_tokens_lease_check CHECK (((lease_id IS NULL) = (lease_until IS NULL))),
    CONSTRAINT slack_config_tokens_state_check CHECK ((state = ANY (ARRAY['active'::text, 'needs_reentry'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_emoji_asks (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    post_ts text NOT NULL,
    ask text NOT NULL,
    ts text NOT NULL,
    agent_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT slack_emoji_asks_ask_check CHECK ((ask = ANY (ARRAY['take'::text, 'look'::text, 'tidy'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_finish_tells (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    slack_user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.slack_held_files (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    file_id text NOT NULL,
    "position" integer NOT NULL,
    name text,
    held text NOT NULL,
    CONSTRAINT slack_held_files_held_check CHECK ((held = ANY (ARRAY['too_many'::text, 'outsider'::text, 'unknown_poster'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_inbound_events (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    slack_app_id uuid NOT NULL,
    team_id text NOT NULL,
    app_id text NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    event_subtype text,
    event_time timestamp with time zone,
    status text NOT NULL,
    drop_reason text,
    payload jsonb,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    conversation_key text,
    claim_token uuid,
    lease_expires_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    drop_fields jsonb,
    from_bot boolean,
    stop_word boolean,
    answer_wait_until timestamp with time zone,
    trace_context text,
    author_user_id text,
    CONSTRAINT slack_inbound_events_claim_check CHECK ((((claim_token IS NULL) = (lease_expires_at IS NULL)) AND ((status = 'received'::text) OR (claim_token IS NULL)))),
    CONSTRAINT slack_inbound_events_conversation_check CHECK (((status <> 'dropped'::text) OR (conversation_key IS NULL))),
    CONSTRAINT slack_inbound_events_drop_fields_check CHECK (((status = 'dropped'::text) OR (drop_fields IS NULL))),
    CONSTRAINT slack_inbound_events_drop_reason_check CHECK (((drop_reason IS NULL) OR (drop_reason = ANY (ARRAY['not_installed'::text, 'installation_unverified'::text, 'installation_revoked'::text, 'unidentified'::text, 'identity_revoked'::text, 'bot_mismatch'::text, 'agent_mismatch'::text, 'agent_archived'::text, 'app_mismatch'::text, 'bot_message'::text, 'bot_allowlist_empty'::text, 'bot_not_allowed'::text, 'own_bot_user'::text, 'werft_agent_bot'::text, 'slackbot'::text, 'message_subtype'::text, 'unsupported_event'::text, 'user_tokens_only'::text, 'channel_pending_approval'::text, 'channel_left'::text, 'channel_gone'::text, 'storage_limit_exceeded'::text, 'stop_failed'::text])))),
    CONSTRAINT slack_inbound_events_payload_check CHECK ((((status = 'dropped'::text) = (drop_reason IS NOT NULL)) AND ((status <> 'received'::text) OR (payload IS NOT NULL)) AND ((status <> 'dropped'::text) OR (payload IS NULL)))),
    CONSTRAINT slack_inbound_events_status_check CHECK ((status = ANY (ARRAY['received'::text, 'dropped'::text, 'processed'::text, 'failed'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_install_states (
    state_hash bytea NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid,
    slack_app_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    team_id text NOT NULL,
    redirect_url text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    return_to text,
    CONSTRAINT slack_install_states_return_to_check CHECK (((return_to IS NULL) OR (return_to = ANY (ARRAY['approvals'::text, 'agent'::text]))))
);--> statement-breakpoint
CREATE TABLE public.slack_installations (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    app_id text NOT NULL,
    team_id text NOT NULL,
    bot_user_id text,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    verified_at timestamp with time zone,
    revoked_at timestamp with time zone,
    connected_at timestamp with time zone,
    connected_by uuid,
    CONSTRAINT slack_installations_revoked_check CHECK (((status = 'revoked'::text) = (revoked_at IS NOT NULL))),
    CONSTRAINT slack_installations_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'revoked'::text]))),
    CONSTRAINT slack_installations_verified_check CHECK (((status <> 'verified'::text) OR ((bot_user_id IS NOT NULL) AND (verified_at IS NOT NULL))))
);--> statement-breakpoint
CREATE TABLE public.slack_member_notices (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    slack_app_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    source_key text NOT NULL,
    kind text NOT NULL,
    user_id uuid NOT NULL,
    slack_user_id text,
    facts jsonb NOT NULL,
    status text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    attempted_at timestamp with time zone,
    slack_ts text,
    error_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    CONSTRAINT slack_member_notices_recipient_check CHECK (((slack_user_id ~ '^[UW][A-Z0-9]+$'::text) AND ((slack_user_id IS NOT NULL) OR (status = 'skipped'::text)))),
    CONSTRAINT slack_member_notices_settled_check CHECK (((status = ANY (ARRAY['pending'::text, 'sending'::text])) = (settled_at IS NULL))),
    CONSTRAINT slack_member_notices_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'skipped'::text, 'failed'::text, 'uncertain'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_outbox (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    slack_app_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    kind text NOT NULL,
    channel_id text NOT NULL,
    thread_ts text NOT NULL,
    slack_user_id text,
    session_id uuid,
    body jsonb NOT NULL,
    dedupe_key text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    claim_token uuid,
    lease_expires_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    slack_ts text,
    error_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    seq bigint NOT NULL,
    settle_state text,
    settle_rendered text,
    settle_inflight_at timestamp with time zone,
    settle_uncertain_rev integer DEFAULT 0 NOT NULL,
    settle_uncertain_latest_at timestamp with time zone,
    settle_claim_token uuid,
    settle_lease_expires_at timestamp with time zone,
    settle_attempts integer DEFAULT 0 NOT NULL,
    settle_next_at timestamp with time zone,
    settle_error text,
    session_link_id uuid,
    sources jsonb,
    sources_turn integer,
    input_id uuid,
    correlation_id uuid,
    held_for_input_id uuid,
    progress_key text,
    progress_ts text,
    conversation_turn_id uuid,
    row_error_since timestamp with time zone,
    CONSTRAINT slack_outbox_channel_check CHECK (((channel_id !~ '^[UW]'::text) OR (kind = ANY (ARRAY['model_notice'::text, 'approval_dm'::text, 'agent_admin_dm'::text, 'publish_dm'::text, 'finish_dm'::text])))),
    CONSTRAINT slack_outbox_claim_check CHECK ((((claim_token IS NULL) = (lease_expires_at IS NULL)) AND ((status = ANY (ARRAY['pending'::text, 'sending'::text])) OR (claim_token IS NULL)) AND ((status <> 'sending'::text) OR (claim_token IS NOT NULL)))),
    CONSTRAINT slack_outbox_conversation_reply_check CHECK (((((kind = ANY (ARRAY['conversation_reply'::text, 'task_proposal'::text, 'routine_proposal'::text, 'channel_introduction'::text])) = (conversation_turn_id IS NOT NULL)) OR (kind = 'channel_introduction'::text)) AND ((kind <> ALL (ARRAY['conversation_reply'::text, 'task_proposal'::text, 'routine_proposal'::text])) OR ((session_id IS NULL) AND (session_link_id IS NULL) AND (thread_ts <> ''::text))) AND ((kind <> 'channel_introduction'::text) OR ((session_id IS NULL) AND (session_link_id IS NULL) AND (thread_ts = ''::text))))),
    CONSTRAINT slack_outbox_correlation_check CHECK ((((correlation_id IS NULL) OR (kind = 'input_mirror'::text)) AND ((held_for_input_id IS NULL) OR (kind <> 'input_mirror'::text)))),
    CONSTRAINT slack_outbox_input_check CHECK (((kind = 'input_mirror'::text) = (input_id IS NOT NULL))),
    CONSTRAINT slack_outbox_kind_check CHECK ((kind = ANY (ARRAY['instruction'::text, 'reply'::text, 'notice'::text, 'failure_notice'::text, 'input_notice'::text, 'welcome'::text, 'action_notice'::text, 'model_notice'::text, 'input_mirror'::text, 'channel_notice'::text, 'progress'::text, 'reaction'::text, 'conversation_reply'::text, 'emergency_stop_notice'::text, 'approval_dm'::text, 'task_proposal'::text, 'routine_notice'::text, 'routine_proposal'::text, 'channel_introduction'::text, 'publish_notice'::text, 'channel_scope_notice'::text, 'agent_admin_dm'::text, 'listen_change'::text, 'publish_dm'::text, 'look_around_post'::text, 'look_around_proposal'::text, 'budget_notice'::text, 'finish_dm'::text, 'thread_post'::text, 'handoff_line'::text, 'file_post'::text]))),
    CONSTRAINT slack_outbox_progress_check CHECK ((((kind = ANY (ARRAY['progress'::text, 'handoff_line'::text])) = (progress_key IS NOT NULL)) AND ((progress_ts IS NULL) OR (progress_key IS NOT NULL)))),
    CONSTRAINT slack_outbox_settle_claim_check CHECK (((settle_claim_token IS NULL) = (settle_lease_expires_at IS NULL))),
    CONSTRAINT slack_outbox_settle_state_check CHECK ((settle_state = ANY (ARRAY['due'::text, 'settled'::text, 'abandoned'::text]))),
    CONSTRAINT slack_outbox_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'failed'::text, 'uncertain'::text, 'voided_by_delete'::text]))),
    CONSTRAINT slack_outbox_user_check CHECK (((kind = 'notice'::text) = (slack_user_id IS NOT NULL)))
);--> statement-breakpoint
CREATE TABLE public.slack_outbox_rate_blocks (
    installation_id uuid NOT NULL,
    scope text NOT NULL,
    blocked_until timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE SEQUENCE public.slack_outbox_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
ALTER SEQUENCE public.slack_outbox_seq_seq OWNED BY public.slack_outbox.seq;--> statement-breakpoint
CREATE TABLE public.slack_people_kinds (
    installation_id uuid NOT NULL,
    slack_user_id text NOT NULL,
    kind text NOT NULL,
    seen_at timestamp with time zone NOT NULL,
    CONSTRAINT slack_people_kinds_kind_check CHECK ((kind = ANY (ARRAY['member'::text, 'guest'::text, 'external'::text])))
);--> statement-breakpoint
CREATE TABLE public.slack_people_reads (
    installation_id uuid NOT NULL,
    read_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.slack_post_authors (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    author_kind text NOT NULL,
    author_id text,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    files jsonb,
    CONSTRAINT slack_post_authors_author_check CHECK (
CASE author_kind
    WHEN 'slack_user'::text THEN (author_id IS NOT NULL)
    WHEN 'agent'::text THEN (author_id IS NOT NULL)
    WHEN 'bot'::text THEN true
    WHEN 'unknown'::text THEN (author_id IS NULL)
    ELSE false
END)
);--> statement-breakpoint
CREATE TABLE public.slack_request_marks (
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    ask_ts text NOT NULL,
    shown text,
    placed text[] DEFAULT '{}'::text[] NOT NULL,
    tries integer DEFAULT 0 NOT NULL,
    next_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT slack_request_marks_shown_check CHECK (((shown IS NULL) OR (shown = ANY (ARRAY['eyes'::text, 'raising_hand'::text, 'white_check_mark'::text, 'warning'::text]))))
);--> statement-breakpoint
CREATE TABLE public.slack_settings (
    id boolean DEFAULT true NOT NULL,
    events_public_url text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT slack_settings_single_row_check CHECK (id)
);--> statement-breakpoint
CREATE TABLE public.slack_thread_bot_turns (
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    thread_ts text NOT NULL,
    counted_turns text[] DEFAULT '{}'::text[] NOT NULL,
    human_ts text,
    stop_turn text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.slack_thread_status (
    session_link_id uuid NOT NULL,
    dirty_rev bigint DEFAULT 1 NOT NULL,
    sent_rev bigint DEFAULT 0 NOT NULL,
    sent_status text,
    sent_at timestamp with time zone,
    claim_token uuid,
    lease_expires_at timestamp with time zone,
    next_at timestamp with time zone,
    inflight_at timestamp with time zone,
    uncertain_rev integer DEFAULT 0 NOT NULL,
    uncertain_latest_at timestamp with time zone,
    reconciled_at timestamp with time zone,
    disabled_reason text,
    disabled_at timestamp with time zone,
    CONSTRAINT slack_thread_status_claim_check CHECK (((claim_token IS NULL) = (lease_expires_at IS NULL))),
    CONSTRAINT slack_thread_status_disabled_check CHECK (((disabled_reason IS NULL) = (disabled_at IS NULL)))
);--> statement-breakpoint
CREATE TABLE public.slack_uninstall_purges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    revoked_at timestamp with time zone NOT NULL,
    booked_by_user_id uuid,
    purge_after timestamp with time zone NOT NULL,
    due_at timestamp with time zone NOT NULL,
    cancelled_at timestamp with time zone,
    finished_at timestamp with time zone,
    counts jsonb DEFAULT '{}'::jsonb NOT NULL,
    session_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL
);--> statement-breakpoint
CREATE TABLE public.storage_usage (
    scope text NOT NULL,
    bytes bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_usage_bytes_nonneg CHECK ((bytes >= 0))
);--> statement-breakpoint
CREATE TABLE public.surface_bindings (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    surface text DEFAULT 'slack'::text NOT NULL,
    installation_id uuid,
    external_surface_id text,
    surface_kind text,
    mode text NOT NULL,
    ceiling_actions text[] NOT NULL,
    ceiling_disclosure text NOT NULL,
    home boolean DEFAULT false NOT NULL,
    memory_write_policy text DEFAULT 'deny'::text NOT NULL,
    status text DEFAULT 'ready'::text NOT NULL,
    muted boolean DEFAULT false NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    membership text,
    membership_error text,
    approved_at timestamp with time zone,
    approved_lifecycle_us bigint,
    listen text DEFAULT 'free'::text NOT NULL,
    report_mode text,
    external_shared boolean DEFAULT false NOT NULL,
    external_shared_at timestamp with time zone,
    m1_judgments_per_hour integer DEFAULT 12 NOT NULL,
    emergency_stopped_at timestamp with time zone,
    emergency_stopped_by uuid,
    emergency_stop_reason text,
    emergency_stop_prior_mode text,
    listen_changed_at timestamp with time zone,
    listen_changed_by uuid,
    listen_changed_via text,
    agent_account boolean,
    agent_account_guest_paused_at timestamp with time zone,
    CONSTRAINT surface_bindings_ceiling_check CHECK (((ceiling_actions <@ ARRAY['session.read'::text, 'session.submit'::text, 'session.control'::text, 'session.approve'::text]) AND (ceiling_disclosure = ANY (ARRAY['full'::text, 'summary'::text])))),
    CONSTRAINT surface_bindings_dm_check CHECK (((surface_kind IS DISTINCT FROM 'dm'::text) OR ((external_surface_id IS NULL) AND (NOT home)))),
    CONSTRAINT surface_bindings_emergency_stop_check CHECK ((((emergency_stopped_at IS NULL) = (emergency_stop_reason IS NULL)) AND ((emergency_stopped_at IS NULL) OR (mode = 'off'::text)) AND ((emergency_stop_prior_mode IS NULL) OR (emergency_stop_prior_mode = ANY (ARRAY['off'::text, 'on'::text]))))),
    CONSTRAINT surface_bindings_gone_check CHECK (((status <> 'gone'::text) OR ((surface = 'slack'::text) AND (installation_id IS NOT NULL) AND (external_surface_id IS NOT NULL) AND COALESCE((surface_kind = ANY (ARRAY['public_channel'::text, 'private_channel'::text])), false) AND (NOT home) AND (approved_at IS NULL) AND (approved_lifecycle_us IS NULL)))),
    CONSTRAINT surface_bindings_left_check CHECK (((status <> 'left'::text) OR ((surface = 'slack'::text) AND (installation_id IS NOT NULL) AND (external_surface_id IS NOT NULL) AND COALESCE((surface_kind = 'private_channel'::text), false) AND (NOT home) AND (approved_at IS NULL) AND (approved_lifecycle_us IS NULL)))),
    CONSTRAINT surface_bindings_listen_changed_check CHECK (((num_nulls(listen_changed_at, listen_changed_by, listen_changed_via) = ANY (ARRAY[0, 3])) AND (listen_changed_via = ANY (ARRAY['slack'::text, 'web'::text])))),
    CONSTRAINT surface_bindings_listen_check CHECK ((listen = ANY (ARRAY['free'::text, 'mention'::text, 'off'::text]))),
    CONSTRAINT surface_bindings_m1_judgments_per_hour_check CHECK (((m1_judgments_per_hour >= 1) AND (m1_judgments_per_hour <= 60))),
    CONSTRAINT surface_bindings_membership_check CHECK ((((membership IS NULL) OR (membership = ANY (ARRAY['joined'::text, 'awaiting_invite'::text, 'config_error'::text, 'join_failed'::text]))) AND ((membership_error IS NULL) OR (membership IS NOT NULL)))),
    CONSTRAINT surface_bindings_memory_write_policy_check CHECK ((memory_write_policy = ANY (ARRAY['deny'::text, 'allow_explicit'::text]))),
    CONSTRAINT surface_bindings_mode_check CHECK ((mode = ANY (ARRAY['off'::text, 'on'::text]))),
    CONSTRAINT surface_bindings_pending_check CHECK (((status <> 'pending_approval'::text) OR ((surface = 'slack'::text) AND (installation_id IS NOT NULL) AND (external_surface_id IS NOT NULL) AND (surface_kind = 'private_channel'::text) AND (NOT home)))),
    CONSTRAINT surface_bindings_ready_check CHECK (((surface <> 'slack'::text) OR (status <> 'ready'::text) OR ((installation_id IS NOT NULL) AND (surface_kind IS NOT NULL) AND ((external_surface_id IS NOT NULL) OR (surface_kind = 'dm'::text))))),
    CONSTRAINT surface_bindings_report_mode_check CHECK ((report_mode = ANY (ARRAY['notify_only'::text, 'progress'::text, 'per_step'::text]))),
    CONSTRAINT surface_bindings_revision_check CHECK ((revision >= 1)),
    CONSTRAINT surface_bindings_revoked_check CHECK (((status = 'revoked'::text) = (revoked_at IS NOT NULL))),
    CONSTRAINT surface_bindings_status_check CHECK ((status = ANY (ARRAY['ready'::text, 'pending_approval'::text, 'left'::text, 'gone'::text, 'partial'::text, 'failed'::text, 'revoked'::text]))),
    CONSTRAINT surface_bindings_surface_check CHECK ((surface = ANY (ARRAY['web'::text, 'slack'::text, 'api'::text]))),
    CONSTRAINT surface_bindings_surface_kind_check CHECK ((surface_kind = ANY (ARRAY['public_channel'::text, 'private_channel'::text, 'dm'::text])))
);--> statement-breakpoint
CREATE TABLE public.task_proposal_skips (
    proposal_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    skipped_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.task_proposal_sources (
    proposal_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    team_id text NOT NULL,
    channel_id text NOT NULL,
    ts text NOT NULL,
    CONSTRAINT task_proposal_sources_slack_check CHECK (((team_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (channel_id ~ '^[A-Za-z0-9_-]{1,64}$'::text) AND (ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.task_proposals (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    conversation_id uuid,
    topic_id uuid,
    turn_id uuid,
    source_ts text,
    draft jsonb NOT NULL,
    state text NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    started_by_user_id uuid,
    started_at timestamp with time zone,
    started_session_id uuid,
    ended_at timestamp with time zone,
    sources_overflow boolean DEFAULT false NOT NULL,
    withdrawn_reason text,
    start_reply_ts text,
    first_reply_at timestamp with time zone,
    replies_recorded boolean DEFAULT false NOT NULL,
    source_kind text DEFAULT 'conversation'::text NOT NULL,
    routine_run_id uuid,
    target_key text,
    seq integer DEFAULT 0 NOT NULL,
    importance text,
    start_post_ts text,
    start_post_claimed_at timestamp with time zone,
    target_state text,
    target_checked_at timestamp with time zone,
    pressed_at timestamp with time zone,
    undated_changes text,
    CONSTRAINT task_proposals_importance_check CHECK (((importance IS NULL) OR ((source_kind = 'look_around'::text) AND (importance = ANY (ARRAY['high'::text, 'medium'::text, 'low'::text]))))),
    CONSTRAINT task_proposals_seq_check CHECK (((seq >= 0) AND (seq <= 2))),
    CONSTRAINT task_proposals_shape_check CHECK (((expires_at > opened_at) AND
CASE state
    WHEN 'open'::text THEN ((started_by_user_id IS NULL) AND (started_at IS NULL) AND (started_session_id IS NULL) AND (ended_at IS NULL))
    WHEN 'started'::text THEN ((started_by_user_id IS NOT NULL) AND (started_at IS NOT NULL) AND (ended_at IS NULL))
    ELSE ((started_by_user_id IS NULL) AND (started_at IS NULL) AND (started_session_id IS NULL) AND (ended_at IS NOT NULL))
END)),
    CONSTRAINT task_proposals_source_check CHECK ((source_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)),
    CONSTRAINT task_proposals_source_kind_check CHECK (
CASE source_kind
    WHEN 'conversation'::text THEN ((conversation_id IS NOT NULL) AND (topic_id IS NOT NULL) AND (turn_id IS NOT NULL) AND (source_ts IS NOT NULL) AND (routine_run_id IS NULL) AND (target_key IS NULL))
    WHEN 'look_around'::text THEN ((conversation_id IS NULL) AND (topic_id IS NULL) AND (turn_id IS NULL) AND (source_ts IS NULL) AND (routine_run_id IS NOT NULL) AND (target_key IS NOT NULL) AND ((char_length(target_key) >= 1) AND (char_length(target_key) <= 1024)))
    ELSE false
END),
    CONSTRAINT task_proposals_start_post_check CHECK (((start_post_ts IS NULL) OR ((source_kind = 'look_around'::text) AND (start_post_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)))),
    CONSTRAINT task_proposals_start_reply_check CHECK (((start_reply_ts IS NULL) OR ((state = 'started'::text) AND (start_reply_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)))),
    CONSTRAINT task_proposals_state_check CHECK ((state = ANY (ARRAY['open'::text, 'started'::text, 'expired'::text, 'withdrawn'::text]))),
    CONSTRAINT task_proposals_target_state_check CHECK (((target_state IS NULL) OR ((source_kind = 'look_around'::text) AND (target_state = ANY (ARRAY['open'::text, 'closed'::text]))))),
    CONSTRAINT task_proposals_withdrawn_check CHECK (((withdrawn_reason IS NULL) OR ((state = 'withdrawn'::text) AND (withdrawn_reason = ANY (ARRAY['source_deleted'::text, 'thread_work'::text, 'target_gone'::text, 'target_closed'::text, 'unposted'::text, 'no_home'::text, 'home_off'::text, 'home_outsiders'::text, 'home_unconfirmed'::text])))))
);--> statement-breakpoint
CREATE TABLE public.task_thread_mirrors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    thread_ts text NOT NULL,
    session_id uuid NOT NULL,
    rev integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT task_thread_mirrors_rev_check CHECK ((rev >= 1))
);--> statement-breakpoint
CREATE TABLE public.thread_personal_sessions (
    session_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    channel_id text NOT NULL,
    thread_ts text NOT NULL,
    requester_user_id uuid NOT NULL,
    post_mode text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    unmarked_attempt_id text,
    CONSTRAINT thread_personal_sessions_post_mode_check CHECK ((post_mode = ANY (ARRAY['allow'::text, 'review'::text]))),
    CONSTRAINT thread_personal_sessions_slack_check CHECK (((channel_id ~ '^[A-Za-z0-9]{1,64}$'::text) AND (thread_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.tool_call_audits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    workspace_id uuid,
    owner_id text NOT NULL,
    session_id uuid NOT NULL,
    turn_id bigint NOT NULL,
    attempt_id text NOT NULL,
    call_key text NOT NULL,
    phase text NOT NULL,
    tool_use_id text,
    parent_tool_use_id text,
    tool_name text NOT NULL,
    mcp_server text,
    input_sha256 text,
    input_bytes integer,
    decision text NOT NULL,
    basis text NOT NULL,
    agent_id uuid,
    agent_release_id text,
    actor_user_id uuid,
    principal_kind text,
    principal_id text,
    surface text,
    pending_request_id text,
    answered_by jsonb,
    answer_surface text,
    answer_decision_id uuid,
    source text NOT NULL,
    record_version integer NOT NULL,
    requester_kind text,
    requester_id text,
    CONSTRAINT tool_call_audits_decision_check CHECK ((decision = ANY (ARRAY['allow'::text, 'deny'::text, 'require_approval'::text, 'unknown'::text]))),
    CONSTRAINT tool_call_audits_input_check CHECK (((input_sha256 IS NULL) = (input_bytes IS NULL))),
    CONSTRAINT tool_call_audits_phase_check CHECK ((phase = ANY (ARRAY['asked'::text, 'decided'::text]))),
    CONSTRAINT tool_call_audits_phase_decision_check CHECK (((phase = 'asked'::text) = (decision = 'require_approval'::text))),
    CONSTRAINT tool_call_audits_principal_check CHECK (((principal_kind IS NULL) = (principal_id IS NULL))),
    CONSTRAINT tool_call_audits_source_check CHECK ((source = ANY (ARRAY['platform'::text, 'worker_report'::text]))),
    CONSTRAINT tool_call_audits_surface_check CHECK (((surface IS NULL) OR (surface = ANY (ARRAY['web'::text, 'slack'::text, 'api'::text]))))
);--> statement-breakpoint
CREATE TABLE public.tool_call_days (
    scope_key text NOT NULL,
    agent_key text NOT NULL,
    day date NOT NULL,
    name text NOT NULL,
    calls integer NOT NULL,
    failed integer NOT NULL,
    timed integer NOT NULL,
    total_ms bigint NOT NULL,
    max_ms bigint NOT NULL,
    hist integer[] NOT NULL,
    CONSTRAINT tool_call_days_hist_check CHECK ((array_length(hist, 1) = 161))
);--> statement-breakpoint
CREATE TABLE public.tool_call_outcomes (
    name text NOT NULL,
    outcome text NOT NULL,
    calls bigint NOT NULL,
    first_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.tool_call_progress (
    id integer NOT NULL,
    applied_through bigint DEFAULT 0 NOT NULL,
    batch_size integer,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tool_call_progress_one_row CHECK ((id = 1))
);--> statement-breakpoint
CREATE TABLE public.tool_calls (
    use_event_id bigint NOT NULL,
    ord integer NOT NULL,
    session_id uuid NOT NULL,
    attempt_key text NOT NULL,
    tool_use_id text,
    name text NOT NULL,
    used_at timestamp with time zone,
    at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    result_event_id bigint,
    result_at timestamp with time zone,
    outcome text DEFAULT 'unknown'::text NOT NULL,
    ms bigint,
    CONSTRAINT tool_calls_ms_check CHECK ((ms >= 0)),
    CONSTRAINT tool_calls_outcome_check CHECK ((outcome = ANY (ARRAY['ok'::text, 'failed'::text, 'unknown'::text])))
);--> statement-breakpoint
CREATE TABLE public.tool_descriptions (
    session_id uuid NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    event_id bigint NOT NULL,
    CONSTRAINT tool_descriptions_description_check CHECK (((char_length(description) >= 1) AND (char_length(description) <= 200)))
);--> statement-breakpoint
CREATE TABLE public.turn_continuations (
    turn_id bigint NOT NULL,
    parked_turn_id bigint NOT NULL
);--> statement-breakpoint
CREATE TABLE public.turn_settled_totals (
    status text NOT NULL,
    upto integer NOT NULL,
    turns bigint NOT NULL,
    seconds numeric NOT NULL,
    CONSTRAINT turn_settled_totals_upto_check CHECK (((upto >= '-1'::integer) AND (upto <= 3601)))
);--> statement-breakpoint
CREATE TABLE public.turns (
    id bigint NOT NULL,
    session_id uuid NOT NULL,
    message text NOT NULL,
    status text NOT NULL,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    result_json jsonb,
    attempt_id text,
    delivery_started_at timestamp with time zone,
    terminal_reason text,
    outcome_unknown boolean DEFAULT false NOT NULL,
    sequence integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    actor_id uuid,
    channel text,
    slack_message jsonb,
    trace_context text,
    usage_basis text,
    usage_team_id uuid,
    requester_kind text,
    requester_id text,
    caller_channel text,
    caller_limit_digest text,
    requester_auth jsonb,
    sources jsonb,
    prepended_turn integer,
    prepend_skip_reason text,
    memory_access text,
    first_reply_at timestamp with time zone,
    queue_owner text,
    queue_source text,
    queue_since timestamp with time zone,
    boundary_stop_requested_at timestamp with time zone,
    boundary_stop_reason text,
    boundary_stop_declined_at timestamp with time zone,
    sent_by_person boolean DEFAULT false NOT NULL,
    from_person_message boolean DEFAULT false NOT NULL,
    forward_allowed_at timestamp with time zone,
    agents_md_digest text,
    text_authors jsonb,
    sign_in_again jsonb,
    asked_sequence integer,
    CONSTRAINT turns_boundary_stop_check CHECK ((((boundary_stop_requested_at IS NULL) = (boundary_stop_reason IS NULL)) AND ((boundary_stop_reason IS NULL) OR (boundary_stop_reason = 'yield'::text)) AND ((boundary_stop_declined_at IS NULL) OR (boundary_stop_requested_at IS NOT NULL)))),
    CONSTRAINT turns_channel_check CHECK ((channel = ANY (ARRAY['web'::text, 'slack'::text, 'api'::text]))),
    CONSTRAINT turns_memory_access_check CHECK ((memory_access = ANY (ARRAY['off'::text, 'read_only'::text, 'read_write'::text]))),
    CONSTRAINT turns_prepend_skip_reason_check CHECK (((prepend_skip_reason IS NULL) OR ((prepended_turn IS NOT NULL) AND (prepend_skip_reason = ANY (ARRAY['continuation'::text, 'deleted_source'::text, 'unreadable_web_input'::text, 'emergency_stopped'::text, 'retry'::text, 'left_trace'::text, 'edited_source'::text])))))
);--> statement-breakpoint
CREATE SEQUENCE public.turns_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;--> statement-breakpoint
ALTER SEQUENCE public.turns_id_seq OWNED BY public.turns.id;--> statement-breakpoint
CREATE TABLE public.unassigned_sessions (
    session_id uuid NOT NULL,
    signaled_at timestamp with time zone DEFAULT now() NOT NULL,
    partition text DEFAULT 'default'::text NOT NULL
);--> statement-breakpoint
CREATE TABLE public.user_photos (
    user_id uuid NOT NULL,
    login_method_id uuid NOT NULL,
    content_type text NOT NULL,
    bytes bytea NOT NULL,
    version text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_photos_content_type_check CHECK ((content_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text])))
);--> statement-breakpoint
CREATE TABLE public.users (
    id uuid NOT NULL,
    email text NOT NULL,
    password_hash text,
    display_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    disabled_at timestamp with time zone,
    locale text,
    CONSTRAINT users_email_lower_check CHECK ((email = lower(email))),
    CONSTRAINT users_locale_check CHECK ((locale = ANY (ARRAY['ko'::text, 'ja'::text, 'en'::text])))
);--> statement-breakpoint
CREATE TABLE public.view_marks (
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    view text NOT NULL,
    seen_at timestamp with time zone NOT NULL,
    CONSTRAINT view_marks_view_check CHECK ((view = 'home'::text))
);--> statement-breakpoint
CREATE TABLE public.web_sessions (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    last_seen_at timestamp with time zone,
    user_agent text,
    login_method_id uuid
);--> statement-breakpoint
CREATE TABLE public.worker_credentials (
    token_hash bytea NOT NULL,
    attempt_id text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    purpose text DEFAULT 'gateway'::text NOT NULL,
    binding text,
    start_bound_at timestamp with time zone,
    CONSTRAINT worker_credentials_binding_check CHECK (((purpose = 'gateway'::text) = (binding IS NULL))),
    CONSTRAINT worker_credentials_purpose_check CHECK ((purpose = ANY (ARRAY['gateway'::text, 'provider'::text, 'repository'::text, 'object_store'::text, 'mcp'::text, 'packages'::text, 'egress_report'::text])))
);--> statement-breakpoint
CREATE TABLE public.worker_image_packages (
    digest text NOT NULL,
    packages jsonb NOT NULL,
    reported_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.worker_image_refusals (
    image text NOT NULL,
    assumed_engine text NOT NULL,
    assumed_sdk_version text NOT NULL,
    assumed_cli_version text NOT NULL,
    assumed_profile_scheme integer NOT NULL,
    claimed jsonb NOT NULL,
    execution_id text NOT NULL,
    refused_at timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE public.worker_launches (
    execution_id text NOT NULL,
    generation integer NOT NULL,
    partition text DEFAULT 'default'::text NOT NULL,
    session_id uuid,
    backend text NOT NULL,
    nonce_hash bytea,
    nonce_expires_at timestamp with time zone,
    claimed_attempt_id text,
    slot_reserved_at timestamp with time zone DEFAULT now() NOT NULL,
    slot_released_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    replacement_reason text,
    replacement_count integer DEFAULT 0 NOT NULL,
    image text,
    resources jsonb,
    launch_failure_count integer DEFAULT 0 NOT NULL,
    launch_attempts integer DEFAULT 0 NOT NULL,
    launch_retry_at timestamp with time zone,
    last_launch_error text,
    drain_requested_at timestamp with time zone,
    runtime_engine text,
    runtime_sdk_version text,
    runtime_cli_version text,
    runtime_profile_scheme integer,
    capacity_wait_since timestamp with time zone,
    capacity_wait_message text,
    queue_owner text,
    queue_source text,
    handover_requested_at timestamp with time zone,
    handover_told_at timestamp with time zone,
    runtime text,
    plan_id uuid,
    warm boolean DEFAULT false NOT NULL,
    warm_first_polled_at timestamp with time zone,
    CONSTRAINT worker_launches_launch_attempts_check CHECK ((launch_attempts >= 0)),
    CONSTRAINT worker_launches_launch_failure_count_check CHECK ((launch_failure_count >= 0)),
    CONSTRAINT worker_launches_launch_spec_check CHECK (((image IS NULL) = (resources IS NULL))),
    CONSTRAINT worker_launches_replacement_count_check CHECK ((replacement_count >= 0)),
    CONSTRAINT worker_launches_replacement_reason_check CHECK (((replacement_reason IS NULL) OR (replacement_reason = ANY (ARRAY['credential_mismatch'::text, 'nonce_expired'::text, 'spec_mismatch'::text, 'stale_isolation'::text])))),
    CONSTRAINT worker_launches_runtime_check CHECK (((runtime IS NULL) OR (runtime = ANY (ARRAY['default'::text, 'standard'::text, 'highest'::text])))),
    CONSTRAINT worker_launches_warm_generation_check CHECK (((generation >= 0) AND (((session_id IS NOT NULL) AND (generation > 0)) OR ((session_id IS NULL) AND ((generation = 0) = warm)))))
);--> statement-breakpoint
CREATE TABLE public.worker_startup_totals (
    start_kind text NOT NULL,
    startups bigint NOT NULL,
    launch_count bigint NOT NULL,
    launch_seconds double precision NOT NULL,
    launch_le bigint[] NOT NULL,
    workspace_seconds double precision NOT NULL,
    workspace_le bigint[] NOT NULL,
    engine_seconds double precision NOT NULL,
    engine_le bigint[] NOT NULL,
    CONSTRAINT worker_startup_totals_start_kind_check CHECK ((start_kind = ANY (ARRAY['restore'::text, 'clone'::text, 'reuse'::text, 'recreate'::text, 'init'::text, 'keep'::text])))
);--> statement-breakpoint
CREATE TABLE public.workers (
    pod_id text NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    lease_expires_at timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE public.workspace_mcp_connections (
    server_id uuid NOT NULL,
    subject text NOT NULL,
    state text DEFAULT 'none'::text NOT NULL,
    reauth_reason text,
    generation integer DEFAULT 0 NOT NULL,
    pending_flow_id uuid,
    pending_state_sha256 bytea,
    pending_started_by_user_id uuid,
    pending_expires_at timestamp with time zone,
    connected_by_user_id uuid,
    connected_at timestamp with time zone,
    access_expires_at timestamp with time zone,
    granted_scope text,
    refresh_failed_at timestamp with time zone,
    auth_kind text,
    tool_list jsonb,
    CONSTRAINT workspace_mcp_connections_auth_kind_check CHECK ((((subject = 'workspace'::text) = (auth_kind IS NULL)) AND ((auth_kind IS NULL) OR (auth_kind = ANY (ARRAY['oauth'::text, 'bearer'::text]))))),
    CONSTRAINT workspace_mcp_connections_connected_check CHECK (((state = 'none'::text) OR (connected_at IS NOT NULL))),
    CONSTRAINT workspace_mcp_connections_pending_check CHECK ((((pending_flow_id IS NULL) = (pending_state_sha256 IS NULL)) AND ((pending_flow_id IS NULL) = (pending_started_by_user_id IS NULL)) AND ((pending_flow_id IS NULL) = (pending_expires_at IS NULL)))),
    CONSTRAINT workspace_mcp_connections_reauth_check CHECK ((((state = 'needs_reauth'::text) = (reauth_reason IS NOT NULL)) AND ((reauth_reason IS NULL) OR (reauth_reason = ANY (ARRAY['invalid_grant'::text, 'invalid_client'::text, 'scope_widened'::text, 'expired'::text]))))),
    CONSTRAINT workspace_mcp_connections_state_check CHECK ((state = ANY (ARRAY['none'::text, 'active'::text, 'needs_reauth'::text]))),
    CONSTRAINT workspace_mcp_connections_subject_check CHECK (((subject = 'workspace'::text) OR (subject ~ '^(agent|user):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)))
);--> statement-breakpoint
CREATE TABLE public.workspace_mcp_servers (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    auth_kind text NOT NULL,
    oauth jsonb,
    tools jsonb DEFAULT '[]'::jsonb NOT NULL,
    tools_skipped integer DEFAULT 0 NOT NULL,
    tools_read_at timestamp with time zone,
    created_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    network text,
    tool_default text DEFAULT 'read_only'::text NOT NULL,
    tool_choices jsonb DEFAULT '{}'::jsonb NOT NULL,
    tools_read_only text[] DEFAULT '{}'::text[] NOT NULL,
    tools_hints_read_at timestamp with time zone,
    tools_unlistable jsonb,
    default_install boolean DEFAULT true NOT NULL,
    tools_incomplete text,
    accepted_auth_kinds text[],
    connection_layers text[],
    CONSTRAINT workspace_mcp_servers_accepted_auth_kinds_check CHECK (((accepted_auth_kinds IS NULL) OR ((cardinality(accepted_auth_kinds) >= 1) AND (accepted_auth_kinds <@ ARRAY['oauth'::text, 'bearer'::text]) AND (auth_kind = ANY (accepted_auth_kinds))))),
    CONSTRAINT workspace_mcp_servers_auth_kind_check CHECK ((auth_kind = ANY (ARRAY['oauth'::text, 'bearer'::text, 'none'::text]))),
    CONSTRAINT workspace_mcp_servers_connection_layers_check CHECK (((connection_layers IS NULL) OR ((cardinality(connection_layers) >= 1) AND (connection_layers <@ ARRAY['workspace'::text, 'agent'::text, 'user'::text])))),
    CONSTRAINT workspace_mcp_servers_deleted_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT workspace_mcp_servers_name_check CHECK (((name ~ '^[a-z0-9](?:[a-z0-9-]|_(?!_)){0,31}$'::text) AND (name <> ALL (ARRAY['github'::text, 'browser'::text])))),
    CONSTRAINT workspace_mcp_servers_network_check CHECK ((network = ANY (ARRAY['public'::text, 'private'::text, 'unchecked'::text]))),
    CONSTRAINT workspace_mcp_servers_oauth_check CHECK (((deleted_at IS NOT NULL) OR (oauth IS NOT NULL) OR (NOT (network IS DISTINCT FROM 'unchecked'::text)) OR ((auth_kind <> 'oauth'::text) AND ((accepted_auth_kinds IS NULL) OR (NOT ('oauth'::text = ANY (accepted_auth_kinds))))))),
    CONSTRAINT workspace_mcp_servers_tool_choices_check CHECK ((jsonb_typeof(tool_choices) = 'object'::text)),
    CONSTRAINT workspace_mcp_servers_tool_default_check CHECK ((tool_default = ANY (ARRAY['allow_all'::text, 'read_only'::text]))),
    CONSTRAINT workspace_mcp_servers_tools_check CHECK (((jsonb_typeof(tools) = 'array'::text) AND (tools_skipped >= 0))),
    CONSTRAINT workspace_mcp_servers_tools_incomplete_check CHECK ((tools_incomplete = ANY (ARRAY['too_large'::text, 'unfinished'::text])))
);--> statement-breakpoint
CREATE TABLE public.workspace_permission_policies (
    workspace_id uuid NOT NULL,
    revision integer NOT NULL,
    policy jsonb NOT NULL,
    changed_by uuid NOT NULL,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workspace_permission_policies_revision_check CHECK ((revision > 0)),
    CONSTRAINT workspace_permission_policies_workspace_check CHECK ((NOT ((policy ->> 'workspace_id'::text) IS DISTINCT FROM (workspace_id)::text)))
);--> statement-breakpoint
CREATE TABLE public.workspaces (
    id uuid NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    primary_owner_user_id uuid
);--> statement-breakpoint
CREATE TABLE werft_private.audit_export_key (
    id boolean DEFAULT true NOT NULL,
    value text NOT NULL,
    CONSTRAINT audit_export_key_single_row_check CHECK (id)
);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_queue ALTER COLUMN seq SET DEFAULT nextval('public.conversation_turn_queue_seq_seq'::regclass);--> statement-breakpoint
ALTER TABLE ONLY public.events ALTER COLUMN id SET DEFAULT nextval('public.events_id_seq'::regclass);--> statement-breakpoint
ALTER TABLE ONLY public.queue_messages ALTER COLUMN id SET DEFAULT nextval('public.queue_messages_id_seq'::regclass);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox ALTER COLUMN seq SET DEFAULT nextval('public.slack_outbox_seq_seq'::regclass);--> statement-breakpoint
ALTER TABLE ONLY public.turns ALTER COLUMN id SET DEFAULT nextval('public.turns_id_seq'::regclass);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_categories
    ADD CONSTRAINT achievement_categories_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_judgment_exchanges
    ADD CONSTRAINT achievement_judgment_exchanges_pkey PRIMARY KEY (exchange_id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_judgment_usage
    ADD CONSTRAINT achievement_judgment_usage_pkey PRIMARY KEY (exchange_id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_judgments
    ADD CONSTRAINT achievement_judgments_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_family_version_uniq UNIQUE (family_id, version);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_types
    ADD CONSTRAINT achievement_types_key_uniq UNIQUE (workspace_id, key);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_types
    ADD CONSTRAINT achievement_types_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admin_teams
    ADD CONSTRAINT agent_admin_teams_agent_id_team_id_pk PRIMARY KEY (agent_id, team_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admins
    ADD CONSTRAINT agent_admins_agent_id_user_id_pk PRIMARY KEY (agent_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_api_connections
    ADD CONSTRAINT agent_api_connections_agent_id_connection_id_pk PRIMARY KEY (agent_id, connection_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_budget_alerts
    ADD CONSTRAINT agent_budget_alerts_account_id_line_pk PRIMARY KEY (account_id, line);--> statement-breakpoint
ALTER TABLE ONLY public.agent_caller_limits
    ADD CONSTRAINT agent_caller_limits_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_caller_limits
    ADD CONSTRAINT agent_caller_limits_target_uniq UNIQUE NULLS NOT DISTINCT (agent_id, target_kind, team_id, channel_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_github_settings
    ADD CONSTRAINT agent_github_settings_pkey PRIMARY KEY (agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_receiver_session_uniq UNIQUE (receiver_session_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_identities
    ADD CONSTRAINT agent_identities_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_pull_request_settings
    ADD CONSTRAINT agent_pull_request_settings_pkey PRIMARY KEY (agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_pushed_branches
    ADD CONSTRAINT agent_pushed_branches_pkey PRIMARY KEY (github_repository_id, branch);--> statement-breakpoint
ALTER TABLE ONLY public.agent_releases
    ADD CONSTRAINT agent_releases_agent_id_key UNIQUE (agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_releases
    ADD CONSTRAINT agent_releases_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_changes
    ADD CONSTRAINT agent_team_changes_pkey PRIMARY KEY (agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_periods
    ADD CONSTRAINT agent_team_periods_agent_id_started_at_pk PRIMARY KEY (agent_id, started_at);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage
    ADD CONSTRAINT agent_usage_pkey PRIMARY KEY (agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage_targets
    ADD CONSTRAINT agent_usage_targets_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage
    ADD CONSTRAINT agent_usage_workspace_agent_uniq UNIQUE (workspace_id, agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_agent_id_key UNIQUE (agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_waits
    ADD CONSTRAINT agent_waits_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_server_tools
    ADD CONSTRAINT agent_workspace_mcp_server_tools_agent_id_server_id_pk PRIMARY KEY (agent_id, server_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_servers
    ADD CONSTRAINT agent_workspace_mcp_servers_agent_id_server_id_pk PRIMARY KEY (agent_id, server_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_servers_off
    ADD CONSTRAINT agent_workspace_mcp_servers_off_agent_id_server_id_pk PRIMARY KEY (agent_id, server_id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.api_connection_fields
    ADD CONSTRAINT api_connection_fields_pk PRIMARY KEY (connection_id, field_no);--> statement-breakpoint
ALTER TABLE ONLY public.api_connection_hosts
    ADD CONSTRAINT api_connection_hosts_pk PRIMARY KEY (connection_id, host, port);--> statement-breakpoint
ALTER TABLE ONLY public.api_connection_keys
    ADD CONSTRAINT api_connection_keys_pk PRIMARY KEY (connection_id, subject);--> statement-breakpoint
ALTER TABLE ONLY public.api_connections
    ADD CONSTRAINT api_connections_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.api_connections
    ADD CONSTRAINT api_connections_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_key_hash_unique UNIQUE (key_hash);--> statement-breakpoint
ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.applied_deletion_records
    ADD CONSTRAINT applied_deletion_records_pkey PRIMARY KEY (record_id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoint_voids
    ADD CONSTRAINT approval_checkpoint_voids_manifest_ref_session_id_attempt_id_pk PRIMARY KEY (manifest_ref, session_id, attempt_id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoints
    ADD CONSTRAINT approval_checkpoints_pkey PRIMARY KEY (manifest_ref);--> statement-breakpoint
ALTER TABLE ONLY public.approval_spends
    ADD CONSTRAINT approval_spends_pkey PRIMARY KEY (request_id);--> statement-breakpoint
ALTER TABLE ONLY public.attempts
    ADD CONSTRAINT attempts_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.audit_export_backfills
    ADD CONSTRAINT audit_export_backfills_pkey PRIMARY KEY (table_name);--> statement-breakpoint
ALTER TABLE ONLY public.audit_export_bundles
    ADD CONSTRAINT audit_export_bundles_pkey PRIMARY KEY (object_key);--> statement-breakpoint
ALTER TABLE ONLY public.audit_export_marks
    ADD CONSTRAINT audit_export_marks_table_name_row_id_pk PRIMARY KEY (table_name, row_id);--> statement-breakpoint
ALTER TABLE ONLY public.audit_export_start
    ADD CONSTRAINT audit_export_start_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.audit_export_status
    ADD CONSTRAINT audit_export_status_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.auth_attempt_windows
    ADD CONSTRAINT auth_attempt_windows_pk PRIMARY KEY (kind, key);--> statement-breakpoint
ALTER TABLE ONLY public.authz_decision_repeats
    ADD CONSTRAINT authz_decision_repeats_pkey PRIMARY KEY (decision_id);--> statement-breakpoint
ALTER TABLE ONLY public.authz_decision_repeats
    ADD CONSTRAINT authz_decision_repeats_window_key UNIQUE (read_key, window_start);--> statement-breakpoint
ALTER TABLE ONLY public.authz_decisions
    ADD CONSTRAINT authz_decisions_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.bootstrap_token_uses
    ADD CONSTRAINT bootstrap_token_uses_pkey PRIMARY KEY (token_hash);--> statement-breakpoint
ALTER TABLE ONLY public.budget_accounts
    ADD CONSTRAINT budget_accounts_owner_period_key UNIQUE (workspace_id, owner_kind, owner_id, period_start);--> statement-breakpoint
ALTER TABLE ONLY public.budget_accounts
    ADD CONSTRAINT budget_accounts_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_adjustments
    ADD CONSTRAINT budget_adjustments_pkey PRIMARY KEY (call_id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_limits
    ADD CONSTRAINT budget_limits_subject_key UNIQUE NULLS NOT DISTINCT (workspace_id, subject, subject_id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_reservations
    ADD CONSTRAINT budget_reservations_pkey PRIMARY KEY (call_id);--> statement-breakpoint
ALTER TABLE ONLY public.catalog_repositories
    ADD CONSTRAINT catalog_repositories_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.catalog_repository_github_apps
    ADD CONSTRAINT catalog_repository_github_apps_repository_id_role_pk PRIMARY KEY (repository_id, role);--> statement-breakpoint
ALTER TABLE ONLY public.channel_contexts
    ADD CONSTRAINT channel_contexts_channel_uniq UNIQUE (workspace_id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_contexts
    ADD CONSTRAINT channel_contexts_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_introductions
    ADD CONSTRAINT channel_introductions_pkey PRIMARY KEY (installation_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summaries
    ADD CONSTRAINT channel_summaries_workspace_id_team_id_channel_id_pk PRIMARY KEY (workspace_id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_line_sources
    ADD CONSTRAINT channel_summary_line_sources_line_id_input_id_pk PRIMARY KEY (line_id, input_id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_lines
    ADD CONSTRAINT channel_summary_lines_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_versions
    ADD CONSTRAINT channel_summary_versions_workspace_id_team_id_channel_id_versio PRIMARY KEY (workspace_id, team_id, channel_id, version);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_bundle_verdicts
    ADD CONSTRAINT checkpoint_bundle_verdicts_session_id_revision_pk PRIMARY KEY (session_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_file_changes
    ADD CONSTRAINT checkpoint_file_changes_session_id_revision_position_pk PRIMARY KEY (session_id, revision, "position");--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_output_objects
    ADD CONSTRAINT checkpoint_output_objects_session_id_object_key_pk PRIMARY KEY (session_id, object_key);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_output_totals
    ADD CONSTRAINT checkpoint_output_totals_pkey PRIMARY KEY (scope);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_outputs
    ADD CONSTRAINT checkpoint_outputs_session_id_revision_object_key_pk PRIMARY KEY (session_id, revision, object_key);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_restore_check
    ADD CONSTRAINT checkpoint_restore_check_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoints
    ADD CONSTRAINT checkpoints_session_id_revision_pk PRIMARY KEY (session_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.code_channels
    ADD CONSTRAINT code_channels_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.control_intents
    ADD CONSTRAINT control_intents_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_engagements
    ADD CONSTRAINT conversation_engagements_agent_id_team_id_channel_id_ts_pk PRIMARY KEY (agent_id, team_id, channel_id, ts);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_follow_ups
    ADD CONSTRAINT conversation_follow_ups_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_hide_requests
    ADD CONSTRAINT conversation_hide_requests_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_seq_uniq UNIQUE (topic_id, seq);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_slack_uniq UNIQUE (agent_id, slack_team_id, slack_channel_id, slack_ts);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_repository_read_tallies
    ADD CONSTRAINT conversation_repository_read_tallies_pk PRIMARY KEY (tool, outcome);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_runtime_reports
    ADD CONSTRAINT conversation_runtime_reports_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_runtime_tokens
    ADD CONSTRAINT conversation_runtime_tokens_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_topics
    ADD CONSTRAINT conversation_topics_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_topics
    ADD CONSTRAINT conversation_topics_slack_uniq UNIQUE (agent_id, slack_team_id, slack_channel_id, slack_thread_ts);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_channel_reads
    ADD CONSTRAINT conversation_turn_channel_reads_channel_key UNIQUE NULLS NOT DISTINCT (turn_id, channel_id, method, refused);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_permits
    ADD CONSTRAINT conversation_turn_permits_pkey PRIMARY KEY (turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_queue
    ADD CONSTRAINT conversation_turn_queue_attempt_uniq UNIQUE (input_id, attempt);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_queue
    ADD CONSTRAINT conversation_turn_queue_pkey PRIMARY KEY (turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_repository_reads
    ADD CONSTRAINT conversation_turn_repository_reads_place_key UNIQUE NULLS NOT DISTINCT (turn_id, repository, kind, path, number, commit_sha);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_sessions
    ADD CONSTRAINT conversation_turn_sessions_turn_id_session_id_pk PRIMARY KEY (turn_id, session_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turns
    ADD CONSTRAINT conversation_turns_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_agent_kind_key UNIQUE (workspace_id, agent_id, id, kind);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_channel_key UNIQUE (id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_channel_uniq UNIQUE (agent_id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_dm_uniq UNIQUE (agent_id, person_user_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.credential_bindings
    ADD CONSTRAINT credential_bindings_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.deleted_sources
    ADD CONSTRAINT deleted_sources_workspace_id_team_id_channel_id_ts_pk PRIMARY KEY (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
ALTER TABLE ONLY public.deletion_replay
    ADD CONSTRAINT deletion_replay_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.edited_sources
    ADD CONSTRAINT edited_sources_workspace_id_team_id_channel_id_ts_pk PRIMARY KEY (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
ALTER TABLE ONLY public.egress_access_reporters
    ADD CONSTRAINT egress_access_reporters_pkey PRIMARY KEY (instance_id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_accesses
    ADD CONSTRAINT egress_accesses_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_accesses
    ADD CONSTRAINT egress_accesses_turn_route_key UNIQUE NULLS NOT DISTINCT (attempt_id, turn_id, route, route_ref, host, port);--> statement-breakpoint
ALTER TABLE ONLY public.egress_allow_request_agents
    ADD CONSTRAINT egress_allow_request_agents_request_id_agent_id_pk PRIMARY KEY (request_id, agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_allow_requests
    ADD CONSTRAINT egress_allow_requests_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundle_entries
    ADD CONSTRAINT egress_bundle_entries_key UNIQUE NULLS NOT DISTINCT (bundle_id, kind, host, port, methods, path_patterns);--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundle_entries
    ADD CONSTRAINT egress_bundle_entries_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundle_places
    ADD CONSTRAINT egress_bundle_places_key UNIQUE NULLS NOT DISTINCT (bundle_id, agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundles
    ADD CONSTRAINT egress_bundles_name_key UNIQUE (workspace_id, name);--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundles
    ADD CONSTRAINT egress_bundles_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundles
    ADD CONSTRAINT egress_bundles_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_cas
    ADD CONSTRAINT egress_cas_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE public.egress_denials
    ADD CONSTRAINT egress_denials_host_check CHECK ((char_length(host) <= 253)) NOT VALID;--> statement-breakpoint
ALTER TABLE ONLY public.egress_denials
    ADD CONSTRAINT egress_denials_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_denials
    ADD CONSTRAINT egress_denials_repeat_key UNIQUE NULLS NOT DISTINCT (attempt_id, turn_id, host, port, method, reason);--> statement-breakpoint
ALTER TABLE ONLY public.egress_requests
    ADD CONSTRAINT egress_requests_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.execution_queue_samples
    ADD CONSTRAINT execution_queue_samples_pkey PRIMARY KEY (minute);--> statement-breakpoint
ALTER TABLE ONLY public.execution_seats
    ADD CONSTRAINT execution_seats_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.executions
    ADD CONSTRAINT executions_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_attachments
    ADD CONSTRAINT extension_attachments_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_bundles
    ADD CONSTRAINT extension_bundles_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.github_app_manifest_states
    ADD CONSTRAINT github_app_manifest_states_pkey PRIMARY KEY (state_hash);--> statement-breakpoint
ALTER TABLE ONLY public.github_apps
    ADD CONSTRAINT github_apps_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_links
    ADD CONSTRAINT github_installation_links_connection_id_installation_id_pk PRIMARY KEY (connection_id, installation_id);--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_snapshots
    ADD CONSTRAINT github_installation_snapshots_pkey PRIMARY KEY (connection_id);--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_states
    ADD CONSTRAINT github_installation_states_pkey PRIMARY KEY (state_hash);--> statement-breakpoint
ALTER TABLE ONLY public.github_packages_settings
    ADD CONSTRAINT github_packages_settings_pkey PRIMARY KEY (workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.github_webhook_deliveries
    ADD CONSTRAINT github_webhook_deliveries_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.github_webhook_mismatches
    ADD CONSTRAINT github_webhook_mismatches_pkey PRIMARY KEY (connection_id);--> statement-breakpoint
ALTER TABLE ONLY public.github_webhook_settings
    ADD CONSTRAINT github_webhook_settings_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.github_workflow_dispatches
    ADD CONSTRAINT github_workflow_dispatches_pkey PRIMARY KEY (repository_id, run_id);--> statement-breakpoint
ALTER TABLE ONLY public.github_workspace_settings
    ADD CONSTRAINT github_workspace_settings_pkey PRIMARY KEY (workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.grants
    ADD CONSTRAINT grants_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_lines
    ADD CONSTRAINT handoff_lines_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_lines
    ADD CONSTRAINT handoff_lines_session_uniq UNIQUE (giver_session_id, giver_turn_sequence);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_lines
    ADD CONSTRAINT handoff_lines_turn_uniq UNIQUE (giver_turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_messages
    ADD CONSTRAINT handoff_messages_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_messages
    ADD CONSTRAINT handoff_messages_sequence_uniq UNIQUE (handoff_id, sequence);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_messages
    ADD CONSTRAINT handoff_messages_written_uniq UNIQUE (handoff_id, written_key);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_wakes
    ADD CONSTRAINT handoff_wakes_input_uniq UNIQUE (input_id, attempt);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_wakes
    ADD CONSTRAINT handoff_wakes_pkey PRIMARY KEY (turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.hidden_conversations
    ADD CONSTRAINT hidden_conversations_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.hidden_sessions
    ADD CONSTRAINT hidden_sessions_pkey PRIMARY KEY (session_id, hidden_id);--> statement-breakpoint
ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_principal_operation_resource_key_pk PRIMARY KEY (principal, operation, resource, key);--> statement-breakpoint
ALTER TABLE ONLY public.inbound_events
    ADD CONSTRAINT inbound_events_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.installation_component_addresses
    ADD CONSTRAINT installation_component_addresses_pkey PRIMARY KEY (instance_id);--> statement-breakpoint
ALTER TABLE ONLY public.installation_config
    ADD CONSTRAINT installation_config_pkey PRIMARY KEY (key);--> statement-breakpoint
ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_token_hash_unique UNIQUE (token_hash);--> statement-breakpoint
ALTER TABLE ONLY public.isolation_checks
    ADD CONSTRAINT isolation_checks_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_batches
    ADD CONSTRAINT judgment_batches_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_buffer_overflows
    ADD CONSTRAINT judgment_buffer_overflows_pk PRIMARY KEY (agent_id, slack_team_id, slack_channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_channel_tallies
    ADD CONSTRAINT judgment_channel_tallies_pk PRIMARY KEY (agent_id, slack_team_id, slack_channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.launch_plans
    ADD CONSTRAINT launch_plans_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.linked_accounts
    ADD CONSTRAINT linked_accounts_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.login_methods
    ADD CONSTRAINT login_methods_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.login_providers
    ADD CONSTRAINT login_providers_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.login_settings
    ADD CONSTRAINT login_settings_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.look_around_channels
    ADD CONSTRAINT look_around_channels_pkey PRIMARY KEY (run_id, source_id);--> statement-breakpoint
ALTER TABLE ONLY public.look_around_marks
    ADD CONSTRAINT look_around_marks_pkey PRIMARY KEY (workspace_id, repository_id, kind);--> statement-breakpoint
ALTER TABLE ONLY public.lost_checkpoint_notices
    ADD CONSTRAINT lost_checkpoint_notices_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.mcp_account_asks
    ADD CONSTRAINT mcp_account_asks_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.member_team_members
    ADD CONSTRAINT member_team_members_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.member_teams
    ADD CONSTRAINT member_teams_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.member_teams
    ADD CONSTRAINT member_teams_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_workspace_id_user_id_pk PRIMARY KEY (workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_candidate_releases
    ADD CONSTRAINT memory_candidate_releases_pk PRIMARY KEY (document_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_candidates
    ADD CONSTRAINT memory_candidates_pkey PRIMARY KEY (document_id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_derivations
    ADD CONSTRAINT memory_derivations_pk PRIMARY KEY (document_id, derives_from_id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_dropped_paths
    ADD CONSTRAINT memory_dropped_paths_pk PRIMARY KEY (session_id, path);--> statement-breakpoint
ALTER TABLE ONLY public.memory_harvest_answers
    ADD CONSTRAINT memory_harvest_answers_pk PRIMARY KEY (session_id, turn_id, request_sha256);--> statement-breakpoint
ALTER TABLE ONLY public.memory_harvest_refusals
    ADD CONSTRAINT memory_harvest_refusals_pk PRIMARY KEY (agent_id, path, body_sha256);--> statement-breakpoint
ALTER TABLE ONLY public.memory_index_lines
    ADD CONSTRAINT memory_index_lines_pk PRIMARY KEY (document_id, line_sha256);--> statement-breakpoint
ALTER TABLE ONLY public.memory_mounts
    ADD CONSTRAINT memory_mounts_pk PRIMARY KEY (attempt_id, document_id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_promotions
    ADD CONSTRAINT memory_promotions_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_revisions
    ADD CONSTRAINT memory_revisions_pk PRIMARY KEY (document_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.memory_tombstones
    ADD CONSTRAINT memory_tombstones_pkey PRIMARY KEY (document_id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_workspace_settings
    ADD CONSTRAINT memory_workspace_settings_pkey PRIMARY KEY (workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.mention_thread_statuses
    ADD CONSTRAINT mention_thread_statuses_pkey PRIMARY KEY (agent_id, team_id, channel_id, thread_ts);--> statement-breakpoint
ALTER TABLE ONLY public.model_call_added_days
    ADD CONSTRAINT model_call_added_days_pkey PRIMARY KEY (day);--> statement-breakpoint
ALTER TABLE ONLY public.model_calls
    ADD CONSTRAINT model_calls_pkey PRIMARY KEY (exchange_id);--> statement-breakpoint
ALTER TABLE ONLY public.neutral_field_progress
    ADD CONSTRAINT neutral_field_progress_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.no_approver_notices
    ADD CONSTRAINT no_approver_notices_session_id_request_id_pk PRIMARY KEY (session_id, request_id);--> statement-breakpoint
ALTER TABLE ONLY public.outcome_refresh_quotas
    ADD CONSTRAINT outcome_refresh_quotas_pkey PRIMARY KEY (quota_key);--> statement-breakpoint
ALTER TABLE ONLY public.password_resets
    ADD CONSTRAINT password_resets_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.password_resets
    ADD CONSTRAINT password_resets_token_hash_unique UNIQUE (token_hash);--> statement-breakpoint
ALTER TABLE ONLY public.pending_deletion_records
    ADD CONSTRAINT pending_deletion_records_pkey PRIMARY KEY (record_id);--> statement-breakpoint
ALTER TABLE ONLY public.pending_requests
    ADD CONSTRAINT pending_requests_pkey PRIMARY KEY (request_id);--> statement-breakpoint
ALTER TABLE ONLY public.permission_grants
    ADD CONSTRAINT permission_grants_pkey PRIMARY KEY (request_id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_call_line
    ADD CONSTRAINT provider_call_line_connection_id_model_line_key_pk PRIMARY KEY (connection_id, model, line_key);--> statement-breakpoint
ALTER TABLE ONLY public.provider_connections
    ADD CONSTRAINT provider_connections_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_exchanges
    ADD CONSTRAINT provider_exchanges_pkey PRIMARY KEY (exchange_id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_refusals
    ADD CONSTRAINT provider_refusals_connection_id_model_pk PRIMARY KEY (connection_id, model);--> statement-breakpoint
ALTER TABLE ONLY public.provider_throttles
    ADD CONSTRAINT provider_throttles_connection_id_model_pk PRIMARY KEY (connection_id, model);--> statement-breakpoint
ALTER TABLE ONLY public.provider_usage
    ADD CONSTRAINT provider_usage_pkey PRIMARY KEY (exchange_id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_usage_totals
    ADD CONSTRAINT provider_usage_totals_model_priced_by_pk PRIMARY KEY (model, priced_by);--> statement-breakpoint
ALTER TABLE ONLY public.pull_requests
    ADD CONSTRAINT pull_requests_session_id_url_pk PRIMARY KEY (session_id, url);--> statement-breakpoint
ALTER TABLE ONLY public.push_follow_ups
    ADD CONSTRAINT push_follow_ups_pkey PRIMARY KEY (push_request_id);--> statement-breakpoint
ALTER TABLE ONLY public.push_intents
    ADD CONSTRAINT push_intents_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.push_requests
    ADD CONSTRAINT push_requests_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.queue_messages
    ADD CONSTRAINT queue_messages_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.repository_configs
    ADD CONSTRAINT repository_configs_workspace_id_repository_id_branch_pk PRIMARY KEY (workspace_id, repository_id, branch);--> statement-breakpoint
ALTER TABLE ONLY public.repository_docker_notices
    ADD CONSTRAINT repository_docker_notices_agent_id_repository_id_pk PRIMARY KEY (agent_id, repository_id);--> statement-breakpoint
ALTER TABLE ONLY public.retired_catalog_mcp_notices
    ADD CONSTRAINT retired_catalog_mcp_notices_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.retired_catalog_mcp
    ADD CONSTRAINT retired_catalog_mcp_pkey PRIMARY KEY (name);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_turn_uniq UNIQUE (turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_runs
    ADD CONSTRAINT routine_runs_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_runs
    ADD CONSTRAINT routine_runs_scheduled_uniq UNIQUE (routine_id, scheduled_at);--> statement-breakpoint
ALTER TABLE ONLY public.routines
    ADD CONSTRAINT routines_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.scheduler_pass_totals
    ADD CONSTRAINT scheduler_pass_totals_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.secret_values
    ADD CONSTRAINT secret_values_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.secret_values
    ADD CONSTRAINT secret_values_slot_uniq UNIQUE (workspace_id, owner_ref, purpose);--> statement-breakpoint
ALTER TABLE ONLY public.session_achievements
    ADD CONSTRAINT session_achievements_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_cleanup_sweep
    ADD CONSTRAINT session_cleanup_sweep_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_cleanups
    ADD CONSTRAINT session_cleanups_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_commit_attributions
    ADD CONSTRAINT session_commit_attributions_pk PRIMARY KEY (session_id, digest);--> statement-breakpoint
ALTER TABLE ONLY public.session_ending_notices
    ADD CONSTRAINT session_ending_notices_receipt_id_user_id_pk PRIMARY KEY (receipt_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_endings
    ADD CONSTRAINT session_endings_pkey PRIMARY KEY (receipt_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_event_archives
    ADD CONSTRAINT session_event_archives_session_id_from_id_pk PRIMARY KEY (session_id, from_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_forks
    ADD CONSTRAINT session_forks_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_forks
    ADD CONSTRAINT session_forks_request_uniq UNIQUE (owner_id, requested_by, request_key);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_model_usage
    ADD CONSTRAINT session_model_usage_session_id_model_pk PRIMARY KEY (session_id, model);--> statement-breakpoint
ALTER TABLE ONLY public.session_opened_files
    ADD CONSTRAINT session_opened_files_pk PRIMARY KEY (session_id, file_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_outcomes
    ADD CONSTRAINT session_outcomes_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_outcomes
    ADD CONSTRAINT session_outcomes_session_type_url_key UNIQUE (session_id, type, url);--> statement-breakpoint
ALTER TABLE ONLY public.session_pre_metering_cost
    ADD CONSTRAINT session_pre_metering_cost_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_progress_notes
    ADD CONSTRAINT session_progress_notes_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_pushes
    ADD CONSTRAINT session_pushes_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_attachments
    ADD CONSTRAINT session_repository_attachments_session_id_repository_id_pk PRIMARY KEY (session_id, repository_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_commands
    ADD CONSTRAINT session_repository_commands_pk PRIMARY KEY (session_id, repository_id, turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_pins
    ADD CONSTRAINT session_repository_pins_session_id_repository_id_pk PRIMARY KEY (session_id, repository_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_sent_files
    ADD CONSTRAINT session_sent_files_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_share_targets
    ADD CONSTRAINT session_share_targets_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.session_shares
    ADD CONSTRAINT session_shares_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_shares
    ADD CONSTRAINT session_shares_workspace_session_key UNIQUE (workspace_id, session_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_stops
    ADD CONSTRAINT session_stops_session_id_idempotency_key_pk PRIMARY KEY (session_id, idempotency_key);--> statement-breakpoint
ALTER TABLE ONLY public.session_title_requests
    ADD CONSTRAINT session_title_requests_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_unread_files
    ADD CONSTRAINT session_unread_files_pk PRIMARY KEY (session_id, file_id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_id_owner_workspace_uniq UNIQUE (id, owner_id, workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.settings_generation
    ADD CONSTRAINT settings_generation_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.setup_links
    ADD CONSTRAINT setup_links_pkey PRIMARY KEY (token_hash);--> statement-breakpoint
ALTER TABLE ONLY public.skill_default_installs
    ADD CONSTRAINT skill_default_installs_pk PRIMARY KEY (workspace_id, name);--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_workspace_id_name_pk PRIMARY KEY (workspace_id, name);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repositories
    ADD CONSTRAINT skill_repositories_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repository_skills
    ADD CONSTRAINT skill_repository_skills_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_app_cleanups
    ADD CONSTRAINT slack_app_cleanups_pkey PRIMARY KEY (slack_app_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_app_questions
    ADD CONSTRAINT slack_app_questions_pkey PRIMARY KEY (slack_app_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_apps
    ADD CONSTRAINT slack_apps_app_id_key UNIQUE (app_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_apps
    ADD CONSTRAINT slack_apps_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_channel_kind_checks
    ADD CONSTRAINT slack_channel_kind_checks_pk PRIMARY KEY (installation_id, agent_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_channel_lifecycle
    ADD CONSTRAINT slack_channel_lifecycle_pk PRIMARY KEY (installation_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_channel_member_cache
    ADD CONSTRAINT slack_channel_member_cache_pk PRIMARY KEY (installation_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_config_tokens
    ADD CONSTRAINT slack_config_tokens_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_emoji_asks
    ADD CONSTRAINT slack_emoji_asks_pk PRIMARY KEY (workspace_id, team_id, channel_id, post_ts, ask);--> statement-breakpoint
ALTER TABLE ONLY public.slack_finish_tells
    ADD CONSTRAINT slack_finish_tells_pk PRIMARY KEY (agent_id, team_id, channel_id, ts, slack_user_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_held_files
    ADD CONSTRAINT slack_held_files_pk PRIMARY KEY (workspace_id, team_id, channel_id, ts, file_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_inbound_events
    ADD CONSTRAINT slack_inbound_events_app_event_key UNIQUE (app_id, event_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_inbound_events
    ADD CONSTRAINT slack_inbound_events_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_install_states
    ADD CONSTRAINT slack_install_states_pkey PRIMARY KEY (state_hash);--> statement-breakpoint
ALTER TABLE ONLY public.slack_installations
    ADD CONSTRAINT slack_installations_app_team_uniq UNIQUE (app_id, team_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_installations
    ADD CONSTRAINT slack_installations_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_installations
    ADD CONSTRAINT slack_installations_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_member_notices
    ADD CONSTRAINT slack_member_notices_event_key UNIQUE (workspace_id, source_key, kind, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_member_notices
    ADD CONSTRAINT slack_member_notices_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_dedupe_key UNIQUE (dedupe_key);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox_rate_blocks
    ADD CONSTRAINT slack_outbox_rate_blocks_installation_id_scope_pk PRIMARY KEY (installation_id, scope);--> statement-breakpoint
ALTER TABLE ONLY public.slack_people_kinds
    ADD CONSTRAINT slack_people_kinds_pk PRIMARY KEY (installation_id, slack_user_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_people_reads
    ADD CONSTRAINT slack_people_reads_pkey PRIMARY KEY (installation_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_post_authors
    ADD CONSTRAINT slack_post_authors_pk PRIMARY KEY (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
ALTER TABLE ONLY public.slack_request_marks
    ADD CONSTRAINT slack_request_marks_pk PRIMARY KEY (agent_id, team_id, channel_id, ts);--> statement-breakpoint
ALTER TABLE ONLY public.slack_settings
    ADD CONSTRAINT slack_settings_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_thread_bot_turns
    ADD CONSTRAINT slack_thread_bot_turns_pkey PRIMARY KEY (workspace_id, team_id, channel_id, thread_ts);--> statement-breakpoint
ALTER TABLE ONLY public.slack_thread_status
    ADD CONSTRAINT slack_thread_status_pkey PRIMARY KEY (session_link_id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_uninstall_purges
    ADD CONSTRAINT slack_uninstall_purges_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_uninstall_purges
    ADD CONSTRAINT slack_uninstall_purges_removal_key UNIQUE (installation_id, revoked_at);--> statement-breakpoint
ALTER TABLE ONLY public.storage_usage
    ADD CONSTRAINT storage_usage_pkey PRIMARY KEY (scope);--> statement-breakpoint
ALTER TABLE ONLY public.surface_bindings
    ADD CONSTRAINT surface_bindings_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposal_skips
    ADD CONSTRAINT task_proposal_skips_pkey PRIMARY KEY (proposal_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposal_sources
    ADD CONSTRAINT task_proposal_sources_pkey PRIMARY KEY (proposal_id, team_id, channel_id, ts);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_turn_seq_uniq UNIQUE (turn_id, seq);--> statement-breakpoint
ALTER TABLE ONLY public.task_thread_mirrors
    ADD CONSTRAINT task_thread_mirrors_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.thread_personal_sessions
    ADD CONSTRAINT thread_personal_sessions_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.tool_call_audits
    ADD CONSTRAINT tool_call_audits_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.tool_call_days
    ADD CONSTRAINT tool_call_days_scope_key_agent_key_day_name_pk PRIMARY KEY (scope_key, agent_key, day, name);--> statement-breakpoint
ALTER TABLE ONLY public.tool_call_outcomes
    ADD CONSTRAINT tool_call_outcomes_name_outcome_pk PRIMARY KEY (name, outcome);--> statement-breakpoint
ALTER TABLE ONLY public.tool_call_progress
    ADD CONSTRAINT tool_call_progress_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.tool_calls
    ADD CONSTRAINT tool_calls_use_event_id_ord_pk PRIMARY KEY (use_event_id, ord);--> statement-breakpoint
ALTER TABLE ONLY public.tool_descriptions
    ADD CONSTRAINT tool_descriptions_session_id_name_pk PRIMARY KEY (session_id, name);--> statement-breakpoint
ALTER TABLE ONLY public.turn_continuations
    ADD CONSTRAINT turn_continuations_parked_turn_id_unique UNIQUE (parked_turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.turn_continuations
    ADD CONSTRAINT turn_continuations_pkey PRIMARY KEY (turn_id);--> statement-breakpoint
ALTER TABLE ONLY public.turn_settled_totals
    ADD CONSTRAINT turn_settled_totals_status_upto_pk PRIMARY KEY (status, upto);--> statement-breakpoint
ALTER TABLE ONLY public.turns
    ADD CONSTRAINT turns_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.unassigned_sessions
    ADD CONSTRAINT unassigned_sessions_pkey PRIMARY KEY (session_id);--> statement-breakpoint
ALTER TABLE ONLY public.user_photos
    ADD CONSTRAINT user_photos_pkey PRIMARY KEY (user_id);--> statement-breakpoint
ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_unique UNIQUE (email);--> statement-breakpoint
ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.view_marks
    ADD CONSTRAINT view_marks_workspace_id_user_id_view_pk PRIMARY KEY (workspace_id, user_id, view);--> statement-breakpoint
ALTER TABLE ONLY public.web_sessions
    ADD CONSTRAINT web_sessions_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.web_sessions
    ADD CONSTRAINT web_sessions_token_hash_unique UNIQUE (token_hash);--> statement-breakpoint
ALTER TABLE ONLY public.worker_credentials
    ADD CONSTRAINT worker_credentials_pkey PRIMARY KEY (token_hash);--> statement-breakpoint
ALTER TABLE ONLY public.worker_image_packages
    ADD CONSTRAINT worker_image_packages_pkey PRIMARY KEY (digest);--> statement-breakpoint
ALTER TABLE ONLY public.worker_image_refusals
    ADD CONSTRAINT worker_image_refusals_pkey PRIMARY KEY (image, assumed_engine, assumed_sdk_version, assumed_cli_version, assumed_profile_scheme);--> statement-breakpoint
ALTER TABLE ONLY public.worker_launches
    ADD CONSTRAINT worker_launches_nonce_hash_unique UNIQUE (nonce_hash);--> statement-breakpoint
ALTER TABLE ONLY public.worker_launches
    ADD CONSTRAINT worker_launches_pkey PRIMARY KEY (execution_id);--> statement-breakpoint
ALTER TABLE ONLY public.worker_startup_totals
    ADD CONSTRAINT worker_startup_totals_pkey PRIMARY KEY (start_kind);--> statement-breakpoint
ALTER TABLE ONLY public.workers
    ADD CONSTRAINT workers_pkey PRIMARY KEY (pod_id);--> statement-breakpoint
ALTER TABLE ONLY public.workspace_mcp_connections
    ADD CONSTRAINT workspace_mcp_connections_pk PRIMARY KEY (server_id, subject);--> statement-breakpoint
ALTER TABLE ONLY public.workspace_mcp_servers
    ADD CONSTRAINT workspace_mcp_servers_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.workspace_mcp_servers
    ADD CONSTRAINT workspace_mcp_servers_workspace_id_key UNIQUE (workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.workspace_permission_policies
    ADD CONSTRAINT workspace_permission_policies_workspace_id_revision_pk PRIMARY KEY (workspace_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);--> statement-breakpoint
ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_slug_unique UNIQUE (slug);--> statement-breakpoint
ALTER TABLE ONLY werft_private.audit_export_key
    ADD CONSTRAINT audit_export_key_pkey PRIMARY KEY (id);--> statement-breakpoint
CREATE UNIQUE INDEX achievement_categories_live_name_uniq ON public.achievement_categories USING btree (workspace_id, name) WHERE (archived_at IS NULL);--> statement-breakpoint
CREATE INDEX achievement_judgment_exchanges_lease_idx ON public.achievement_judgment_exchanges USING btree (lease_expires_at);--> statement-breakpoint
CREATE INDEX achievement_judgment_usage_workspace_idx ON public.achievement_judgment_usage USING btree (workspace_id, created_at);--> statement-breakpoint
CREATE INDEX achievement_judgments_pending_due_idx ON public.achievement_judgments USING btree (next_attempt_at) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text, 'deferred'::text]));--> statement-breakpoint
CREATE UNIQUE INDEX achievement_judgments_pending_uniq ON public.achievement_judgments USING btree (session_id) WHERE (status = ANY (ARRAY['queued'::text, 'deferred'::text]));--> statement-breakpoint
CREATE INDEX achievement_judgments_session_idx ON public.achievement_judgments USING btree (session_id, created_at);--> statement-breakpoint
CREATE UNIQUE INDEX achievement_judgments_token_uniq ON public.achievement_judgments USING btree (token_hash) WHERE (token_hash IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX achievement_rules_type_in_use_uniq ON public.achievement_rules USING btree (type_id) WHERE ((superseded_by IS NULL) AND (disabled_at IS NULL));--> statement-breakpoint
CREATE INDEX achievement_rules_workspace_idx ON public.achievement_rules USING btree (workspace_id);--> statement-breakpoint
CREATE INDEX agent_activation_events_agent_idx ON public.agent_activation_events USING btree (agent_id, created_at);--> statement-breakpoint
CREATE INDEX agent_admin_teams_team_idx ON public.agent_admin_teams USING btree (team_id);--> statement-breakpoint
CREATE INDEX agent_admins_user_idx ON public.agent_admins USING btree (workspace_id, user_id);--> statement-breakpoint
CREATE INDEX agent_api_connections_connection_idx ON public.agent_api_connections USING btree (connection_id);--> statement-breakpoint
CREATE INDEX agent_caller_limits_team_idx ON public.agent_caller_limits USING btree (team_id);--> statement-breakpoint
CREATE INDEX agent_handoffs_giver_idx ON public.agent_handoffs USING btree (workspace_id, giver_agent_id, created_at);--> statement-breakpoint
CREATE INDEX agent_handoffs_open_idx ON public.agent_handoffs USING btree (state, next_open_at) WHERE (state <> 'ended'::text);--> statement-breakpoint
CREATE INDEX agent_handoffs_receiver_idx ON public.agent_handoffs USING btree (workspace_id, receiver_agent_id, created_at);--> statement-breakpoint
CREATE UNIQUE INDEX agent_handoffs_session_send_uniq ON public.agent_handoffs USING btree (giver_session_id, giver_turn_sequence, send_key) WHERE (giver_session_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX agent_handoffs_topic_idx ON public.agent_handoffs USING btree (giver_topic_id, created_at);--> statement-breakpoint
CREATE UNIQUE INDEX agent_handoffs_turn_send_uniq ON public.agent_handoffs USING btree (giver_turn_id, send_key) WHERE (giver_turn_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX agent_handoffs_untold_idx ON public.agent_handoffs USING btree (ended_at) WHERE ((state = 'ended'::text) AND (end_told_at IS NULL));--> statement-breakpoint
CREATE INDEX agent_identities_agent_idx ON public.agent_identities USING btree (agent_id);--> statement-breakpoint
CREATE UNIQUE INDEX agent_identities_installation_live_uniq ON public.agent_identities USING btree (installation_id) WHERE (status = 'active'::text);--> statement-breakpoint
CREATE INDEX agent_team_periods_team_idx ON public.agent_team_periods USING btree (team_id);--> statement-breakpoint
CREATE INDEX agent_usage_targets_team_idx ON public.agent_usage_targets USING btree (team_id);--> statement-breakpoint
CREATE UNIQUE INDEX agent_usage_targets_team_uniq ON public.agent_usage_targets USING btree (agent_id, team_id) WHERE (team_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX agent_usage_targets_user_uniq ON public.agent_usage_targets USING btree (agent_id, user_id) WHERE (user_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX agent_versions_content_idx ON public.agent_versions USING btree (agent_id, content_sha256);--> statement-breakpoint
CREATE UNIQUE INDEX agent_versions_number_idx ON public.agent_versions USING btree (agent_id, version_no);--> statement-breakpoint
CREATE INDEX agent_waits_agent_idx ON public.agent_waits USING btree (workspace_id, agent_id, created_at);--> statement-breakpoint
CREATE INDEX agent_waits_armed_turn_idx ON public.agent_waits USING btree (armed_turn_id);--> statement-breakpoint
CREATE INDEX agent_waits_author_check_idx ON public.agent_waits USING btree (author_check_at) WHERE (author_check_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX agent_waits_kept_note_idx ON public.agent_waits USING btree (expires_at) WHERE ((state = 'ended'::text) AND (note IS NOT NULL));--> statement-breakpoint
CREATE INDEX agent_waits_next_check_idx ON public.agent_waits USING btree (next_check_at) WHERE (state <> 'ended'::text);--> statement-breakpoint
CREATE UNIQUE INDEX agent_waits_open_pull_request_uniq ON public.agent_waits USING btree (COALESCE(session_id, topic_id), target_kind, repository_id, pull_request_number) WHERE ((state <> 'ended'::text) AND (repository_id IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX agent_waits_open_push_uniq ON public.agent_waits USING btree (COALESCE(session_id, topic_id), target_kind, repository_id, push_branch) WHERE ((state <> 'ended'::text) AND (repository_id IS NOT NULL) AND (pull_request_number IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX agent_waits_open_thread_uniq ON public.agent_waits USING btree (COALESCE(session_id, topic_id), slack_thread_key) WHERE ((state <> 'ended'::text) AND (slack_thread_key IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX agent_waits_rearmed_from_uniq ON public.agent_waits USING btree (rearmed_from) WHERE (rearmed_from IS NOT NULL);--> statement-breakpoint
CREATE INDEX agent_waits_session_idx ON public.agent_waits USING btree (session_id);--> statement-breakpoint
CREATE INDEX agent_waits_topic_idx ON public.agent_waits USING btree (topic_id);--> statement-breakpoint
CREATE INDEX agent_workspace_mcp_server_tools_server_idx ON public.agent_workspace_mcp_server_tools USING btree (server_id);--> statement-breakpoint
CREATE INDEX agent_workspace_mcp_servers_off_server_idx ON public.agent_workspace_mcp_servers_off USING btree (server_id);--> statement-breakpoint
CREATE INDEX agent_workspace_mcp_servers_server_idx ON public.agent_workspace_mcp_servers USING btree (server_id);--> statement-breakpoint
CREATE INDEX agents_managing_team_idx ON public.agents USING btree (managing_team_id);--> statement-breakpoint
CREATE UNIQUE INDEX agents_workspace_slug_idx ON public.agents USING btree (workspace_id, slug) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX api_connection_fields_agent_env_name_idx ON public.api_connection_fields USING btree (workspace_id, agent_id, env_name) WHERE (agent_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX api_connection_fields_workspace_env_name_idx ON public.api_connection_fields USING btree (workspace_id, env_name) WHERE (agent_id IS NULL);--> statement-breakpoint
CREATE INDEX api_connection_hosts_address_idx ON public.api_connection_hosts USING btree (workspace_id, host, port);--> statement-breakpoint
CREATE INDEX api_connection_keys_set_by_idx ON public.api_connection_keys USING btree (set_by_user_id);--> statement-breakpoint
CREATE UNIQUE INDEX api_connections_agent_name_idx ON public.api_connections USING btree (workspace_id, agent_id, name) WHERE (agent_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX api_connections_workspace_name_idx ON public.api_connections USING btree (workspace_id, name) WHERE (agent_id IS NULL);--> statement-breakpoint
CREATE INDEX api_keys_agent_idx ON public.api_keys USING btree (agent_id) WHERE (agent_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX api_keys_personal_creator_idx ON public.api_keys USING btree (created_by_user_id) WHERE (kind = 'personal'::text);--> statement-breakpoint
CREATE INDEX api_keys_workspace_idx ON public.api_keys USING btree (workspace_id) WHERE (workspace_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX attempts_open_lease_idx ON public.attempts USING btree (lease_expires_at, id) WHERE (state <> ALL (ARRAY['exited'::text, 'lost'::text]));--> statement-breakpoint
CREATE INDEX attempts_session_started_idx ON public.attempts USING btree (session_id, started_at);--> statement-breakpoint
CREATE INDEX audit_export_bundles_table_idx ON public.audit_export_bundles USING btree (table_name, workspace_id, first_at);--> statement-breakpoint
CREATE INDEX audit_export_marks_oldest_idx ON public.audit_export_marks USING btree (table_name, marked_at);--> statement-breakpoint
CREATE INDEX auth_attempt_windows_started_idx ON public.auth_attempt_windows USING btree (window_started_at);--> statement-breakpoint
CREATE INDEX authz_decisions_at_idx ON public.authz_decisions USING btree (at);--> statement-breakpoint
CREATE INDEX authz_decisions_listed_idx ON public.authz_decisions USING btree (owner_id, at) WHERE (NOT ordinary_allow);--> statement-breakpoint
CREATE INDEX authz_decisions_owner_at_idx ON public.authz_decisions USING btree (owner_id, at);--> statement-breakpoint
CREATE INDEX authz_decisions_request_idx ON public.authz_decisions USING btree (request_id);--> statement-breakpoint
CREATE INDEX budget_adjustments_account_idx ON public.budget_adjustments USING btree (account_id);--> statement-breakpoint
CREATE INDEX budget_reservations_account_idx ON public.budget_reservations USING btree (account_id);--> statement-breakpoint
CREATE INDEX budget_reservations_unknown_idx ON public.budget_reservations USING btree (account_id) WHERE ((state = 'reserved'::text) AND (unknown_at IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX catalog_repositories_full_name_key ON public.catalog_repositories USING btree (lower(owner), lower(name)) WHERE ((removed_at IS NULL) AND (auth_kind = 'github_app'::text));--> statement-breakpoint
CREATE UNIQUE INDEX catalog_repositories_github_id_key ON public.catalog_repositories USING btree (github_repository_id) WHERE (removed_at IS NULL);--> statement-breakpoint
CREATE INDEX catalog_repository_github_apps_connection_idx ON public.catalog_repository_github_apps USING btree (connection_id);--> statement-breakpoint
CREATE INDEX channel_introductions_turn_idx ON public.channel_introductions USING btree (turn_id) WHERE (turn_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX channel_summary_line_sources_message_idx ON public.channel_summary_line_sources USING btree (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
CREATE INDEX channel_summary_lines_summary_idx ON public.channel_summary_lines USING btree (workspace_id, team_id, channel_id, from_version);--> statement-breakpoint
CREATE INDEX channel_summary_versions_made_idx ON public.channel_summary_versions USING btree (made_at);--> statement-breakpoint
CREATE INDEX checkpoint_output_objects_first_at_idx ON public.checkpoint_output_objects USING btree (first_at);--> statement-breakpoint
CREATE INDEX checkpoint_output_objects_released_at_idx ON public.checkpoint_output_objects USING btree (released_at) WHERE (live_refs = 0);--> statement-breakpoint
CREATE INDEX checkpoint_restore_check_latest_idx ON public.checkpoint_restore_check USING btree (session_id, revision, checked_at);--> statement-breakpoint
CREATE INDEX checkpoints_outputs_unrecorded_idx ON public.checkpoints USING btree (session_id) WHERE ((objects_purged_at IS NULL) AND (NOT outputs_recorded));--> statement-breakpoint
CREATE UNIQUE INDEX code_channels_active_session_uniq ON public.code_channels USING btree (session_id) WHERE (state = ANY (ARRAY['asked'::text, 'open'::text]));--> statement-breakpoint
CREATE UNIQUE INDEX code_channels_channel_uniq ON public.code_channels USING btree (installation_id, channel_id) WHERE (channel_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX code_channels_due_idx ON public.code_channels USING btree (next_attempt_at) WHERE ((state = ANY (ARRAY['asked'::text, 'ended'::text])) OR ((told_at IS NULL) AND (state <> 'archived'::text)));--> statement-breakpoint
CREATE INDEX code_channels_link_idx ON public.code_channels USING btree (link_id);--> statement-breakpoint
CREATE INDEX code_channels_origin_idx ON public.code_channels USING btree (origin_link_id) WHERE (state = 'open'::text);--> statement-breakpoint
CREATE INDEX code_channels_session_idx ON public.code_channels USING btree (session_id);--> statement-breakpoint
CREATE INDEX control_intents_interrupt_turn_idx ON public.control_intents USING btree (target_turn_id) WHERE (kind = 'interrupt'::text);--> statement-breakpoint
CREATE INDEX control_intents_open_attempt_idx ON public.control_intents USING btree (attempt_id, issued_at) WHERE (settled_at IS NULL);--> statement-breakpoint
CREATE INDEX control_intents_open_turn_idx ON public.control_intents USING btree (target_turn_id) WHERE (settled_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX control_intents_receipt_uniq ON public.control_intents USING btree (receipt_id);--> statement-breakpoint
CREATE INDEX conversation_calls_agent_open_idx ON public.conversation_calls USING btree (agent_id) WHERE (state = ANY (ARRAY['reserved'::text, 'in_flight'::text]));--> statement-breakpoint
CREATE UNIQUE INDEX conversation_calls_call_key_uniq ON public.conversation_calls USING btree (agent_id, call_key, attempt);--> statement-breakpoint
CREATE INDEX conversation_calls_conversation_turn_idx ON public.conversation_calls USING btree (conversation_turn_id) WHERE (conversation_turn_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_calls_exchange_uniq ON public.conversation_calls USING btree (exchange_id);--> statement-breakpoint
CREATE INDEX conversation_calls_in_flight_started_idx ON public.conversation_calls USING btree (started_at) WHERE ((state = 'in_flight'::text) AND (unknown_at IS NULL));--> statement-breakpoint
CREATE INDEX conversation_calls_period_idx ON public.conversation_calls USING btree (created_at) WHERE (state <> 'released'::text);--> statement-breakpoint
CREATE INDEX conversation_calls_reserved_expiry_idx ON public.conversation_calls USING btree (expires_at) WHERE (state = 'reserved'::text);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_calls_token_uniq ON public.conversation_calls USING btree (token_hash);--> statement-breakpoint
CREATE INDEX conversation_calls_topic_idx ON public.conversation_calls USING btree (topic_id) WHERE (topic_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_engagements_conversation_turn_idx ON public.conversation_engagements USING btree (conversation_turn_id) WHERE (conversation_turn_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_engagements_message_idx ON public.conversation_engagements USING btree (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
CREATE INDEX conversation_engagements_session_idx ON public.conversation_engagements USING btree (session_id);--> statement-breakpoint
CREATE INDEX conversation_follow_ups_agent_idx ON public.conversation_follow_ups USING btree (agent_id, created_at);--> statement-breakpoint
CREATE INDEX conversation_follow_ups_armed_turn_idx ON public.conversation_follow_ups USING btree (armed_turn_id);--> statement-breakpoint
CREATE INDEX conversation_follow_ups_due_idx ON public.conversation_follow_ups USING btree (due_at) WHERE (state = 'pending'::text);--> statement-breakpoint
CREATE INDEX conversation_follow_ups_kept_note_idx ON public.conversation_follow_ups USING btree (due_at) WHERE ((state = 'dropped'::text) AND (note IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX conversation_follow_ups_open_uniq ON public.conversation_follow_ups USING btree (agent_id, topic_id) WHERE (state = ANY (ARRAY['pending'::text, 'held'::text]));--> statement-breakpoint
CREATE UNIQUE INDEX conversation_follow_ups_rearmed_from_uniq ON public.conversation_follow_ups USING btree (rearmed_from) WHERE (rearmed_from IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_follow_ups_woken_turn_idx ON public.conversation_follow_ups USING btree (woken_turn_id);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_hide_requests_session_uniq ON public.conversation_hide_requests USING btree (session_id) WHERE ((session_id IS NOT NULL) AND (state = 'waiting'::text));--> statement-breakpoint
CREATE UNIQUE INDEX conversation_hide_requests_topic_uniq ON public.conversation_hide_requests USING btree (topic_id) WHERE ((topic_id IS NOT NULL) AND (state = 'waiting'::text));--> statement-breakpoint
CREATE INDEX conversation_hide_requests_waiting_idx ON public.conversation_hide_requests USING btree (workspace_id, requested_at, id) WHERE (state = 'waiting'::text);--> statement-breakpoint
CREATE INDEX conversation_inputs_buffer_expiry_idx ON public.conversation_inputs USING btree (buffer_expires_at) WHERE (buffer_expires_at IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_inputs_client_message_uniq ON public.conversation_inputs USING btree (agent_id, requester_kind, requester_id, client_message_id) WHERE (client_message_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_inputs_conversation_turn_idx ON public.conversation_inputs USING btree (conversation_turn_id) WHERE (conversation_turn_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_inputs_judgment_batch_idx ON public.conversation_inputs USING btree (judgment_batch_id) WHERE (judgment_batch_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_inputs_mirror_due_idx ON public.conversation_inputs USING btree (received_at) WHERE ((slack_mirror = 'pending'::text) AND (slack_ts IS NULL));--> statement-breakpoint
CREATE INDEX conversation_inputs_slack_message_idx ON public.conversation_inputs USING btree (workspace_id, slack_team_id, slack_channel_id, slack_ts);--> statement-breakpoint
CREATE INDEX conversation_judgments_answer_due_idx ON public.conversation_judgments USING btree (answer_due_at) WHERE (answer_due_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_judgments_batch_idx ON public.conversation_judgments USING btree (judgment_batch_id) WHERE (judgment_batch_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_judgments_channel_idx ON public.conversation_judgments USING btree (agent_id, slack_team_id, slack_channel_id, created_at);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_judgments_input_uniq ON public.conversation_judgments USING btree (input_id) WHERE (input_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_judgments_turn_uniq ON public.conversation_judgments USING btree (turn_id) WHERE (turn_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_judgments_waiting_idx ON public.conversation_judgments USING btree (created_at) WHERE (outcome IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_runtime_tokens_hash_uniq ON public.conversation_runtime_tokens USING btree (token_hash);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_runtime_tokens_live_seat_uniq ON public.conversation_runtime_tokens USING btree (seat) WHERE ((origin = 'enrolled'::text) AND (revoked_at IS NULL));--> statement-breakpoint
CREATE INDEX conversation_topics_conversation_idx ON public.conversation_topics USING btree (conversation_id);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_turn_permits_token_uniq ON public.conversation_turn_permits USING btree (token_hash);--> statement-breakpoint
CREATE INDEX conversation_turn_queue_ended_idx ON public.conversation_turn_queue USING btree (ended_at) WHERE (state = 'ended'::text);--> statement-breakpoint
CREATE INDEX conversation_turn_queue_kept_idx ON public.conversation_turn_queue USING btree (input_kept_until) WHERE (input_kept_until IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_turn_queue_open_idx ON public.conversation_turn_queue USING btree (seq) WHERE (state = ANY (ARRAY['queued'::text, 'leased'::text]));--> statement-breakpoint
CREATE INDEX conversation_turn_queue_topic_idx ON public.conversation_turn_queue USING btree (topic_id, ended_at);--> statement-breakpoint
CREATE UNIQUE INDEX conversation_turn_sessions_session_uniq ON public.conversation_turn_sessions USING btree (session_id);--> statement-breakpoint
CREATE INDEX conversation_turns_agent_page_idx ON public.conversation_turns USING btree (agent_id, created_at, id) WHERE (origin = 'm2'::text);--> statement-breakpoint
CREATE INDEX conversation_turns_conversation_idx ON public.conversation_turns USING btree (conversation_id);--> statement-breakpoint
CREATE INDEX conversation_turns_slack_status_due_idx ON public.conversation_turns USING btree (created_at) WHERE ((slack_status_reset_at IS NULL) AND (slack_installation_id IS NOT NULL) AND (origin = 'm2'::text));--> statement-breakpoint
CREATE INDEX conversation_turns_sources_idx ON public.conversation_turns USING gin (sources jsonb_path_ops) WHERE (sources IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_turns_topic_idx ON public.conversation_turns USING btree (topic_id) WHERE (topic_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX conversation_turns_web_status_due_idx ON public.conversation_turns USING btree (created_at) WHERE ((slack_status_reset_at IS NULL) AND (slack_installation_id IS NULL) AND (origin = 'm2'::text) AND (requester_kind = 'user'::text));--> statement-breakpoint
CREATE INDEX conversation_turns_workspace_reply_idx ON public.conversation_turns USING btree (workspace_id, ended_at) WHERE (decision = 'reply'::text);--> statement-breakpoint
CREATE UNIQUE INDEX credential_bindings_live_idx ON public.credential_bindings USING btree (target, target_id, credential_ref) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE INDEX credential_bindings_ref_idx ON public.credential_bindings USING btree (workspace_id, credential_ref) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE INDEX deleted_sources_marked_idx ON public.deleted_sources USING btree (marked_at);--> statement-breakpoint
CREATE INDEX edited_sources_marked_idx ON public.edited_sources USING btree (marked_at);--> statement-breakpoint
CREATE INDEX egress_accesses_agent_idx ON public.egress_accesses USING btree (workspace_id, agent_id, last_at);--> statement-breakpoint
CREATE INDEX egress_accesses_session_idx ON public.egress_accesses USING btree (session_id, first_allowed_at);--> statement-breakpoint
CREATE INDEX egress_allow_request_agents_agent_idx ON public.egress_allow_request_agents USING btree (workspace_id, agent_id);--> statement-breakpoint
CREATE INDEX egress_allow_requests_address_idx ON public.egress_allow_requests USING btree (workspace_id, host, port);--> statement-breakpoint
CREATE UNIQUE INDEX egress_allow_requests_open_key ON public.egress_allow_requests USING btree (workspace_id, host, port) WHERE (state = 'open'::text);--> statement-breakpoint
CREATE INDEX egress_allow_requests_workspace_idx ON public.egress_allow_requests USING btree (workspace_id, created_at);--> statement-breakpoint
CREATE INDEX egress_bundle_entries_address_idx ON public.egress_bundle_entries USING btree (workspace_id, host, port);--> statement-breakpoint
CREATE INDEX egress_bundle_places_agent_idx ON public.egress_bundle_places USING btree (workspace_id, agent_id);--> statement-breakpoint
CREATE UNIQUE INDEX egress_cas_state_key ON public.egress_cas USING btree (state) WHERE (state <> 'retired'::text);--> statement-breakpoint
CREATE INDEX egress_denials_created_at_idx ON public.egress_denials USING btree (created_at);--> statement-breakpoint
CREATE INDEX egress_denials_session_idx ON public.egress_denials USING btree (session_id, created_at);--> statement-breakpoint
CREATE INDEX egress_requests_agent_idx ON public.egress_requests USING btree (workspace_id, agent_id, allowed_at);--> statement-breakpoint
CREATE INDEX egress_requests_connection_idx ON public.egress_requests USING btree (connection_id, allowed_at) WHERE (key_subject IS NOT NULL);--> statement-breakpoint
CREATE INDEX egress_requests_session_idx ON public.egress_requests USING btree (session_id, allowed_at);--> statement-breakpoint
CREATE INDEX egress_requests_workspace_idx ON public.egress_requests USING btree (workspace_id, allowed_at);--> statement-breakpoint
CREATE INDEX events_after_turn_result_idx ON public.events USING btree (session_id, id) WHERE ((type = 'result'::text) AND ((neutral ->> 'after_turn'::text) IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX events_attempt_sequence_uniq ON public.events USING btree (session_id, attempt_id, source_sequence) WHERE (attempt_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX events_session_id_idx ON public.events USING btree (session_id, id);--> statement-breakpoint
CREATE INDEX events_wakeup_idx ON public.events USING btree (session_id, attempt_id, id) WHERE ((type = 'system'::text) AND ((payload ->> 'subtype'::text) = ANY (ARRAY['wakeup_set'::text, 'wakeup_dropped'::text, 'wakeup_fired'::text])));--> statement-breakpoint
CREATE UNIQUE INDEX executions_launch_operation_id_uniq ON public.executions USING btree (launch_operation_id) WHERE (launch_operation_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX executions_session_generation_idx ON public.executions USING btree (session_id, generation);--> statement-breakpoint
CREATE UNIQUE INDEX extension_attachments_agent_name_idx ON public.extension_attachments USING btree (agent_id, name) WHERE (scope = 'agent'::text);--> statement-breakpoint
CREATE UNIQUE INDEX extension_attachments_workspace_name_idx ON public.extension_attachments USING btree (workspace_id, name) WHERE (scope = 'workspace'::text);--> statement-breakpoint
CREATE UNIQUE INDEX extension_bundles_workspace_digest_idx ON public.extension_bundles USING btree (workspace_id, digest);--> statement-breakpoint
CREATE UNIQUE INDEX extension_bundles_workspace_name_current_idx ON public.extension_bundles USING btree (workspace_id, name) WHERE current;--> statement-breakpoint
CREATE UNIQUE INDEX extension_bundles_workspace_name_version_idx ON public.extension_bundles USING btree (workspace_id, name, version) WHERE (version IS NOT NULL);--> statement-breakpoint
CREATE INDEX github_app_manifest_states_expires_idx ON public.github_app_manifest_states USING btree (expires_at);--> statement-breakpoint
CREATE UNIQUE INDEX github_apps_workspace_app_uniq ON public.github_apps USING btree (workspace_id, app_id) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE INDEX github_installation_states_expires_idx ON public.github_installation_states USING btree (expires_at);--> statement-breakpoint
CREATE INDEX github_webhook_deliveries_connection_idx ON public.github_webhook_deliveries USING btree (connection_id, received_at);--> statement-breakpoint
CREATE INDEX github_webhook_deliveries_workspace_idx ON public.github_webhook_deliveries USING btree (workspace_id);--> statement-breakpoint
CREATE INDEX grants_lookup_idx ON public.grants USING btree (workspace_id, actor_kind, actor_id, resource_kind, resource_id) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE INDEX handoff_lines_channel_idx ON public.handoff_lines USING btree (installation_id, channel_id) WHERE (cardinality(shown) > 0);--> statement-breakpoint
CREATE INDEX handoff_lines_due_idx ON public.handoff_lines USING btree (look_at) WHERE (live OR (cardinality(shown) > 0));--> statement-breakpoint
CREATE INDEX handoff_messages_sources_idx ON public.handoff_messages USING gin (sources jsonb_path_ops) WHERE (sources IS NOT NULL);--> statement-breakpoint
CREATE INDEX handoff_wakes_handoff_idx ON public.handoff_wakes USING btree (handoff_id, created_at);--> statement-breakpoint
CREATE INDEX handoff_wakes_open_idx ON public.handoff_wakes USING btree (created_at) WHERE (state = 'open'::text);--> statement-breakpoint
CREATE INDEX hidden_conversations_delete_after_idx ON public.hidden_conversations USING btree (delete_after) WHERE (state = ANY (ARRAY['delete_scheduled'::text, 'deleting'::text]));--> statement-breakpoint
CREATE UNIQUE INDEX hidden_conversations_session_uniq ON public.hidden_conversations USING btree (session_id) WHERE ((topic_id IS NULL) AND (slack_thread_ts IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX hidden_conversations_thread_uniq ON public.hidden_conversations USING btree (workspace_id, slack_team_id, slack_channel_id, slack_thread_ts, (
CASE
    WHEN (state = ANY (ARRAY['deleting'::text, 'deleted'::text])) THEN (id)::text
    ELSE ''::text
END)) WHERE (slack_thread_ts IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX hidden_conversations_topic_uniq ON public.hidden_conversations USING btree (topic_id, (
CASE
    WHEN (state = ANY (ARRAY['deleting'::text, 'deleted'::text])) THEN (id)::text
    ELSE ''::text
END)) WHERE (topic_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX hidden_conversations_workspace_idx ON public.hidden_conversations USING btree (workspace_id, hidden_at, id);--> statement-breakpoint
CREATE INDEX hidden_sessions_hidden_idx ON public.hidden_sessions USING btree (hidden_id);--> statement-breakpoint
CREATE INDEX inbound_events_agent_idx ON public.inbound_events USING btree (agent_id, received_at);--> statement-breakpoint
CREATE INDEX inbound_events_conversation_turn_idx ON public.inbound_events USING btree (conversation_turn_id) WHERE (conversation_turn_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX inbound_events_dedupe_uniq ON public.inbound_events USING btree (source, dedupe_key, target_kind, COALESCE(target_id, '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX inbound_events_open_idx ON public.inbound_events USING btree (received_at) WHERE (state = 'received'::text);--> statement-breakpoint
CREATE INDEX inbound_events_target_idx ON public.inbound_events USING btree (target_id, received_at);--> statement-breakpoint
CREATE UNIQUE INDEX invites_live_email_uniq ON public.invites USING btree (workspace_id, email) WHERE ((accepted_at IS NULL) AND (revoked_at IS NULL));--> statement-breakpoint
CREATE INDEX isolation_checks_kind_idx ON public.isolation_checks USING btree (kind, checked_at);--> statement-breakpoint
CREATE UNIQUE INDEX isolation_checks_pod_idx ON public.isolation_checks USING btree (pod_uid) WHERE (pod_uid IS NOT NULL);--> statement-breakpoint
CREATE INDEX judgment_batches_channel_idx ON public.judgment_batches USING btree (agent_id, slack_team_id, slack_channel_id, closed_at);--> statement-breakpoint
CREATE INDEX judgment_batches_closed_idx ON public.judgment_batches USING btree (closed_at);--> statement-breakpoint
CREATE UNIQUE INDEX judgment_batches_judging_uniq ON public.judgment_batches USING btree (agent_id, slack_team_id, slack_channel_id) WHERE (state = 'judging'::text);--> statement-breakpoint
CREATE INDEX launch_plans_agent_highest_idx ON public.launch_plans USING btree (agent_id, created_at) WHERE (runtime = 'highest'::text);--> statement-breakpoint
CREATE UNIQUE INDEX launch_plans_open_session_idx ON public.launch_plans USING btree (session_id) WHERE ((worker_launch_id IS NULL) AND (superseded_at IS NULL));--> statement-breakpoint
CREATE INDEX launch_plans_session_launched_idx ON public.launch_plans USING btree (session_id, generation) WHERE (launched_at IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX launch_plans_worker_launch_idx ON public.launch_plans USING btree (worker_launch_id) WHERE (worker_launch_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX linked_accounts_external_live_uniq ON public.linked_accounts USING btree (provider, external_tenant, external_user_id) WHERE (status <> 'revoked'::text);--> statement-breakpoint
CREATE UNIQUE INDEX linked_accounts_user_live_uniq ON public.linked_accounts USING btree (user_id, provider, external_tenant) WHERE (status <> 'revoked'::text);--> statement-breakpoint
CREATE INDEX linked_accounts_workspace_user_idx ON public.linked_accounts USING btree (workspace_id, user_id);--> statement-breakpoint
CREATE UNIQUE INDEX login_methods_external_uniq ON public.login_methods USING btree (kind, issuer, subject) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX login_methods_password_user_uniq ON public.login_methods USING btree (user_id) WHERE ((kind = 'password'::text) AND (deleted_at IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX login_methods_user_issuer_uniq ON public.login_methods USING btree (user_id, issuer) WHERE ((kind <> 'password'::text) AND (deleted_at IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX login_providers_issuer_uniq ON public.login_providers USING btree (issuer) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE INDEX look_around_channels_turn_idx ON public.look_around_channels USING btree (turn_id) WHERE (turn_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX mcp_account_asks_server_idx ON public.mcp_account_asks USING btree (server_id);--> statement-breakpoint
CREATE INDEX mcp_account_asks_todo_idx ON public.mcp_account_asks USING btree (opened_at) WHERE ((state = 'needed'::text) OR ((state = 'chosen'::text) AND (carried_out_at IS NULL)));--> statement-breakpoint
CREATE UNIQUE INDEX mcp_account_asks_turn_server_idx ON public.mcp_account_asks USING btree (session_id, turn_sequence, server_id);--> statement-breakpoint
CREATE UNIQUE INDEX member_team_members_live_uniq ON public.member_team_members USING btree (team_id, user_id) WHERE (removed_at IS NULL);--> statement-breakpoint
CREATE INDEX member_team_members_user_idx ON public.member_team_members USING btree (workspace_id, user_id) WHERE (removed_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX member_teams_live_name_uniq ON public.member_teams USING btree (workspace_id, name) WHERE (archived_at IS NULL);--> statement-breakpoint
CREATE INDEX memberships_user_idx ON public.memberships USING btree (user_id);--> statement-breakpoint
CREATE INDEX memory_derivations_derives_from_idx ON public.memory_derivations USING btree (derives_from_id);--> statement-breakpoint
CREATE UNIQUE INDEX memory_documents_agent_path_uniq ON public.memory_documents USING btree (workspace_id, agent_id, path) WHERE (path IS NOT NULL);--> statement-breakpoint
CREATE INDEX memory_harvest_refusals_agent_last_at_idx ON public.memory_harvest_refusals USING btree (agent_id, last_at);--> statement-breakpoint
CREATE INDEX memory_harvest_refusals_session_idx ON public.memory_harvest_refusals USING btree (session_id);--> statement-breakpoint
CREATE INDEX memory_index_lines_sources_idx ON public.memory_index_lines USING gin (sources jsonb_path_ops);--> statement-breakpoint
CREATE INDEX memory_mounts_document_idx ON public.memory_mounts USING btree (document_id);--> statement-breakpoint
CREATE INDEX memory_promotions_target_idx ON public.memory_promotions USING btree (target_document_id);--> statement-breakpoint
CREATE INDEX memory_revisions_sources_idx ON public.memory_revisions USING gin (sources jsonb_path_ops) WHERE (sources IS NOT NULL);--> statement-breakpoint
CREATE INDEX model_call_day_hours_idx ON public.model_call_day_hours USING btree (workspace_id, open, day);--> statement-breakpoint
CREATE INDEX model_call_day_places_idx ON public.model_call_day_places USING btree (workspace_id, open, day);--> statement-breakpoint
CREATE INDEX model_call_day_sums_idx ON public.model_call_day_sums USING btree (workspace_id, open, day);--> statement-breakpoint
CREATE INDEX model_calls_conversation_idx ON public.model_calls USING btree (conversation_id, ended_at, workspace_id, agent_id, connection_id, model, kind, ended_as, http_status, first_header_ms, duration_ms, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, recorded_at) WHERE (conversation_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX model_calls_provider_request_idx ON public.model_calls USING btree (provider_request_id) WHERE (provider_request_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX model_calls_requester_idx ON public.model_calls USING btree (requester_user_id, ended_at) WHERE (requester_user_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX model_calls_rest_idx ON public.model_calls USING btree (workspace_id, ended_at) WHERE ((ended_as = 'unreported'::text) OR (recorded_at >= ((date_trunc('day'::text, (ended_at AT TIME ZONE 'UTC'::text)) + '25:00:00'::interval) AT TIME ZONE 'UTC'::text)));--> statement-breakpoint
CREATE INDEX model_calls_session_idx ON public.model_calls USING btree (session_id, ended_at, workspace_id, agent_id, connection_id, model, kind, ended_as, http_status, first_header_ms, duration_ms, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, recorded_at) WHERE (session_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX model_calls_workspace_idx ON public.model_calls USING btree (workspace_id, ended_at, session_id, conversation_id, agent_id, connection_id, model, ended_as, http_status, first_header_ms, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, kind, duration_ms, requester_user_id) WHERE (workspace_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX password_resets_live_user_uniq ON public.password_resets USING btree (user_id) WHERE ((used_at IS NULL) AND (revoked_at IS NULL));--> statement-breakpoint
CREATE INDEX pending_requests_created_at_idx ON public.pending_requests USING btree (created_at);--> statement-breakpoint
CREATE INDEX pending_requests_denied_tool_use_idx ON public.pending_requests USING btree (session_id, tool_use_id) WHERE ((kind = 'permission'::text) AND ((answer ->> 'decision'::text) = 'deny'::text) AND (tool_use_id IS NOT NULL));--> statement-breakpoint
CREATE INDEX pending_requests_park_due ON public.pending_requests USING btree (park_at) WHERE ((parked_at IS NULL) AND (resolved_at IS NULL) AND (park_at IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX pending_requests_session_answer_sequence_idx ON public.pending_requests USING btree (session_id, answer_sequence);--> statement-breakpoint
CREATE INDEX pending_requests_undelivered_attempt_idx ON public.pending_requests USING btree (attempt_id, answer_sequence) WHERE ((answered_at IS NOT NULL) AND (settled_at IS NULL));--> statement-breakpoint
CREATE INDEX pending_requests_unresolved_session_idx ON public.pending_requests USING btree (session_id) WHERE (resolved_at IS NULL);--> statement-breakpoint
CREATE INDEX provider_call_line_exchange_idx ON public.provider_call_line USING btree (passed_exchange_id);--> statement-breakpoint
CREATE INDEX provider_exchanges_lease_idx ON public.provider_exchanges USING btree (lease_expires_at);--> statement-breakpoint
CREATE INDEX provider_exchanges_session_held_idx ON public.provider_exchanges USING btree (session_id) WHERE (released_at IS NULL);--> statement-breakpoint
CREATE INDEX provider_line_outs_line_idx ON public.provider_line_outs USING btree (connection_id, model, owner_key, out_at);--> statement-breakpoint
CREATE INDEX provider_usage_session_idx ON public.provider_usage USING btree (session_id);--> statement-breakpoint
CREATE INDEX provider_usage_session_price_unknown_idx ON public.provider_usage USING btree (session_id) WHERE price_unknown;--> statement-breakpoint
CREATE UNIQUE INDEX pull_requests_push_request_idx ON public.pull_requests USING btree (push_request_id);--> statement-breakpoint
CREATE INDEX push_intents_open_idx ON public.push_intents USING btree (status, created_at) WHERE (status = ANY (ARRAY['deferred'::text, 'pinned'::text]));--> statement-breakpoint
CREATE INDEX push_intents_session_idx ON public.push_intents USING btree (session_id, created_at);--> statement-breakpoint
CREATE UNIQUE INDEX push_intents_turn_target_idx ON public.push_intents USING btree (turn_id, repository_id, target_branch);--> statement-breakpoint
CREATE INDEX push_requests_approved_idx ON public.push_requests USING btree (created_at) WHERE (state = 'approved'::text);--> statement-breakpoint
CREATE UNIQUE INDEX push_requests_open_target_idx ON public.push_requests USING btree (session_id, repository_id, target_branch) WHERE (state = ANY (ARRAY['requested'::text, 'approved'::text, 'pushing'::text]));--> statement-breakpoint
CREATE INDEX push_requests_pr_drain_idx ON public.push_requests USING btree (pr_state, pr_next_attempt_at) WHERE (pr_state = ANY (ARRAY['due'::text, 'opening'::text]));--> statement-breakpoint
CREATE INDEX push_requests_pr_open_idx ON public.push_requests USING btree (session_id, repository_id, target_branch) WHERE (pr_state = ANY (ARRAY['due'::text, 'opening'::text]));--> statement-breakpoint
CREATE INDEX push_requests_pushing_lease_idx ON public.push_requests USING btree (lease_expires_at) WHERE (state = 'pushing'::text);--> statement-breakpoint
CREATE INDEX push_requests_session_created_idx ON public.push_requests USING btree (session_id, created_at);--> statement-breakpoint
CREATE INDEX queue_messages_head_idx ON public.queue_messages USING btree (session_id, kind, id);--> statement-breakpoint
CREATE INDEX queue_messages_pick_idx ON public.queue_messages USING btree (session_id, id) WHERE (claimed_by IS NULL);--> statement-breakpoint
CREATE INDEX receipts_member_notice_idx ON public.receipts USING btree (owner_id, created_at) WHERE (operation = ANY (ARRAY['revoke_api_key'::text, 'transfer_primary_owner'::text, 'set_primary_owner'::text, 'disconnect_slack_system_app'::text, 'delete_slack_app'::text, 'link_login_method'::text, 'unlink_login_method'::text]));--> statement-breakpoint
CREATE INDEX receipts_open_terminate_idx ON public.receipts USING btree (created_at) WHERE ((operation = ANY (ARRAY['terminate'::text, 'revoke_execution'::text])) AND (status = 'accepted'::public.receipt_status));--> statement-breakpoint
CREATE INDEX receipts_owner_created_at_idx ON public.receipts USING btree (owner_id, created_at);--> statement-breakpoint
CREATE INDEX receipts_request_idx ON public.receipts USING btree (request_id);--> statement-breakpoint
CREATE INDEX routine_proposals_open_expiry_idx ON public.routine_proposals USING btree (expires_at) WHERE (state = 'open'::text);--> statement-breakpoint
CREATE INDEX routine_proposals_topic_idx ON public.routine_proposals USING btree (topic_id);--> statement-breakpoint
CREATE INDEX routine_runs_ended_idx ON public.routine_runs USING btree (ended_at);--> statement-breakpoint
CREATE UNIQUE INDEX routine_runs_open_uniq ON public.routine_runs USING btree (routine_id) WHERE (state = 'open'::text);--> statement-breakpoint
CREATE INDEX routine_runs_session_idx ON public.routine_runs USING btree (session_id) WHERE (session_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX routines_agent_idx ON public.routines USING btree (workspace_id, agent_id);--> statement-breakpoint
CREATE INDEX routines_due_idx ON public.routines USING btree (next_run_at) WHERE ((state = 'on'::text) AND (next_run_at IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX session_achievements_conversation_uniq ON public.session_achievements USING btree (rule_family_id, session_id) WHERE ((evidence_id IS NULL) AND (superseded_at IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX session_achievements_evidence_uniq ON public.session_achievements USING btree (rule_family_id, session_id, evidence_id) WHERE ((evidence_id IS NOT NULL) AND (superseded_at IS NULL));--> statement-breakpoint
CREATE INDEX session_achievements_session_idx ON public.session_achievements USING btree (session_id);--> statement-breakpoint
CREATE INDEX session_cleanups_delete_after_idx ON public.session_cleanups USING btree (delete_after) WHERE (state = 'notified'::text);--> statement-breakpoint
CREATE INDEX session_cleanups_purge_after_idx ON public.session_cleanups USING btree (purge_after) WHERE (state = ANY (ARRAY['deleted'::text, 'purging'::text]));--> statement-breakpoint
CREATE INDEX session_cleanups_workspace_state_idx ON public.session_cleanups USING btree (workspace_id, state);--> statement-breakpoint
CREATE INDEX session_ending_notices_inbox_idx ON public.session_ending_notices USING btree (user_id) WHERE (seen_at IS NULL);--> statement-breakpoint
CREATE INDEX session_endings_look_idx ON public.session_endings USING btree (next_look_at) WHERE (next_look_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX session_endings_read_idx ON public.session_endings USING btree (read_due_at) WHERE (read_due_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX session_endings_session_idx ON public.session_endings USING btree (session_id);--> statement-breakpoint
CREATE INDEX session_forks_copy_idx ON public.session_forks USING btree (updated_at) WHERE (status = ANY (ARRAY['requested'::text, 'copying'::text]));--> statement-breakpoint
CREATE INDEX session_forks_source_idx ON public.session_forks USING btree (source_session_id) WHERE (status = ANY (ARRAY['requested'::text, 'copying'::text]));--> statement-breakpoint
CREATE INDEX session_forks_uncleaned_idx ON public.session_forks USING btree (settled_at) WHERE ((status = 'failed'::text) AND (cleaned_at IS NULL));--> statement-breakpoint
CREATE INDEX session_links_closed_surface_ref_idx ON public.session_links USING btree (installation_id, surface_ref) WHERE (closed_at IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX session_links_open_session_uniq ON public.session_links USING btree (session_id) WHERE ((session_id IS NOT NULL) AND (closed_at IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX session_links_open_surface_ref_uniq ON public.session_links USING btree (installation_id, surface_ref) WHERE (closed_at IS NULL);--> statement-breakpoint
CREATE INDEX session_links_open_thread_idx ON public.session_links USING btree (workspace_id, agent_id, channel_id, thread_id) WHERE ((session_id IS NOT NULL) AND (closed_at IS NULL) AND (revoked_at IS NULL));--> statement-breakpoint
CREATE INDEX session_links_recent_closed_idx ON public.session_links USING btree (closed_at) WHERE (closed_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX session_model_usage_created_at_idx ON public.session_model_usage USING btree (session_created_at);--> statement-breakpoint
CREATE INDEX session_opened_files_file_idx ON public.session_opened_files USING btree (workspace_id, team_id, file_id);--> statement-breakpoint
CREATE INDEX session_opened_files_post_idx ON public.session_opened_files USING btree (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
CREATE INDEX session_outcomes_refresh_idx ON public.session_outcomes USING btree (state_checked_at) WHERE ((type = 'github_pull_request'::text) AND (state <> 'merged'::text));--> statement-breakpoint
CREATE INDEX session_pre_metering_cost_created_at_idx ON public.session_pre_metering_cost USING btree (session_created_at);--> statement-breakpoint
CREATE INDEX session_pushes_ref_idx ON public.session_pushes USING btree (session_id, repository_id, ref);--> statement-breakpoint
CREATE INDEX session_pushes_session_idx ON public.session_pushes USING btree (session_id, sent_at);--> statement-breakpoint
CREATE INDEX session_repository_attachments_pending_idx ON public.session_repository_attachments USING btree (session_id) WHERE (status = 'pending'::text);--> statement-breakpoint
CREATE INDEX session_sent_files_due_idx ON public.session_sent_files USING btree (next_at) WHERE (next_at IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX session_sent_files_path_uniq ON public.session_sent_files USING btree (session_id, turn_sequence, path);--> statement-breakpoint
CREATE UNIQUE INDEX session_share_targets_team_uniq ON public.session_share_targets USING btree (session_id, team_id) WHERE (team_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX session_share_targets_user_uniq ON public.session_share_targets USING btree (session_id, user_id) WHERE (user_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX session_title_requests_token_uniq ON public.session_title_requests USING btree (token_hash);--> statement-breakpoint
CREATE INDEX sessions_collection_unsettled_idx ON public.sessions USING btree (id) WHERE (checkpoint_collection_settled_at IS NULL);--> statement-breakpoint
CREATE INDEX sessions_created_at_idx ON public.sessions USING btree (created_at);--> statement-breakpoint
CREATE INDEX sessions_created_by_user_idx ON public.sessions USING btree (created_by_user_id) WHERE (created_by_user_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX sessions_forked_from_idx ON public.sessions USING btree (forked_from_session_id) WHERE (forked_from_session_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX sessions_input_announced_idx ON public.sessions USING btree (id) WHERE input_announced;--> statement-breakpoint
CREATE INDEX sessions_owner_awaiting_input_idx ON public.sessions USING btree (owner_id) WHERE ((admission_state = 'paused'::public.admission_state) AND (pause_reason = 'awaiting_input'::text));--> statement-breakpoint
CREATE INDEX sessions_owner_in_flight_idx ON public.sessions USING btree (owner_id, created_at, id) WHERE (status = ANY (ARRAY['running'::public.session_status, 'needs_input'::public.session_status]));--> statement-breakpoint
CREATE INDEX sessions_owner_parent_idx ON public.sessions USING btree (owner_id, parent_conversation_id) WHERE (parent_conversation_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX sessions_pod_uniq ON public.sessions USING btree (pod_id) WHERE (pod_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX sessions_takeover_idx ON public.sessions USING btree (workspace_id, takeover_required_at) WHERE (takeover_required_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX sessions_workspace_idx ON public.sessions USING btree (workspace_id) WHERE (workspace_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX skill_git_sources_due_idx ON public.skill_git_sources USING btree (last_checked_at);--> statement-breakpoint
CREATE INDEX skill_git_sources_push_idx ON public.skill_git_sources USING btree (installation_id, repository_id);--> statement-breakpoint
CREATE UNIQUE INDEX skill_repositories_workspace_repository_uniq ON public.skill_repositories USING btree (workspace_id, repository_id);--> statement-breakpoint
CREATE UNIQUE INDEX skill_repositories_workspace_source_name_uniq ON public.skill_repositories USING btree (workspace_id, source_name);--> statement-breakpoint
CREATE UNIQUE INDEX skill_repository_skills_path_uniq ON public.skill_repository_skills USING btree (skill_repository_id, path);--> statement-breakpoint
CREATE UNIQUE INDEX slack_apps_live_agent_idx ON public.slack_apps USING btree (workspace_id, agent_id) WHERE ((kind = 'agent'::text) AND (state = ANY (ARRAY['creating'::text, 'created'::text, 'deleting'::text])));--> statement-breakpoint
CREATE UNIQUE INDEX slack_apps_live_link_idx ON public.slack_apps USING btree (workspace_id) WHERE ((kind = 'link'::text) AND (state = ANY (ARRAY['creating'::text, 'created'::text, 'deleting'::text])));--> statement-breakpoint
CREATE UNIQUE INDEX slack_config_tokens_workspace_uniq ON public.slack_config_tokens USING btree (workspace_id) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE INDEX slack_emoji_asks_ts_idx ON public.slack_emoji_asks USING btree (agent_id, team_id, channel_id, ts);--> statement-breakpoint
CREATE INDEX slack_held_files_file_idx ON public.slack_held_files USING btree (workspace_id, team_id, file_id);--> statement-breakpoint
CREATE INDEX slack_inbound_events_conversation_idx ON public.slack_inbound_events USING btree (conversation_key, event_time, received_at) WHERE (status = 'received'::text);--> statement-breakpoint
CREATE INDEX slack_inbound_events_due_idx ON public.slack_inbound_events USING btree (next_attempt_at) WHERE (status = 'received'::text);--> statement-breakpoint
CREATE INDEX slack_inbound_events_failed_payload_idx ON public.slack_inbound_events USING btree (received_at) WHERE ((status = 'failed'::text) AND (payload IS NOT NULL));--> statement-breakpoint
CREATE INDEX slack_inbound_events_thread_received_idx ON public.slack_inbound_events USING btree (conversation_key, received_at) WHERE ((conversation_key IS NOT NULL) AND (from_bot IS NOT TRUE));--> statement-breakpoint
CREATE INDEX slack_install_states_expires_idx ON public.slack_install_states USING btree (expires_at);--> statement-breakpoint
CREATE INDEX slack_member_notices_open_idx ON public.slack_member_notices USING btree (next_attempt_at) WHERE (status = ANY (ARRAY['pending'::text, 'sending'::text]));--> statement-breakpoint
CREATE INDEX slack_outbox_attached_end_idx ON public.slack_outbox USING btree (created_at) WHERE ((session_link_id IS NULL) AND (kind = ANY (ARRAY['thread_post'::text, 'notice'::text])) AND (status = ANY (ARRAY['failed'::text, 'uncertain'::text])));--> statement-breakpoint
CREATE INDEX slack_outbox_correlation_idx ON public.slack_outbox USING btree (correlation_id) WHERE ((correlation_id IS NOT NULL) AND (status = ANY (ARRAY['sending'::text, 'uncertain'::text])));--> statement-breakpoint
CREATE INDEX slack_outbox_due_idx ON public.slack_outbox USING btree (next_attempt_at) WHERE (status = 'pending'::text);--> statement-breakpoint
CREATE INDEX slack_outbox_foot_idx ON public.slack_outbox USING btree (settle_next_at) WHERE ((kind = 'reply'::text) AND (status = 'sent'::text) AND ((settle_state = 'due'::text) OR (settle_uncertain_latest_at IS NOT NULL) OR (settle_rendered ~~ 'foot:wait:%'::text)));--> statement-breakpoint
CREATE INDEX slack_outbox_held_idx ON public.slack_outbox USING btree (held_for_input_id) WHERE (held_for_input_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX slack_outbox_input_idx ON public.slack_outbox USING btree (input_id) WHERE (input_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX slack_outbox_installation_idx ON public.slack_outbox USING btree (installation_id);--> statement-breakpoint
CREATE INDEX slack_outbox_post_idx ON public.slack_outbox USING btree (channel_id, slack_ts) WHERE (slack_ts IS NOT NULL);--> statement-breakpoint
CREATE INDEX slack_outbox_progress_idx ON public.slack_outbox USING btree (installation_id, progress_key, seq) WHERE (progress_key IS NOT NULL);--> statement-breakpoint
CREATE INDEX slack_outbox_row_error_idx ON public.slack_outbox USING btree (status) WHERE (error_code = 'row_error'::text);--> statement-breakpoint
CREATE INDEX slack_outbox_sending_idx ON public.slack_outbox USING btree (lease_expires_at) WHERE (status = 'sending'::text);--> statement-breakpoint
CREATE INDEX slack_outbox_session_idx ON public.slack_outbox USING btree (session_id);--> statement-breakpoint
CREATE INDEX slack_outbox_settle_idx ON public.slack_outbox USING btree (settle_next_at) WHERE (((kind = ANY (ARRAY['input_notice'::text, 'task_proposal'::text, 'routine_proposal'::text, 'channel_introduction'::text, 'look_around_proposal'::text])) OR ((body ->> 'wait_id'::text) IS NOT NULL)) AND (status = 'sent'::text) AND (settle_state IS DISTINCT FROM 'abandoned'::text) AND ((settle_state IS DISTINCT FROM 'settled'::text) OR (settle_uncertain_latest_at IS NOT NULL)));--> statement-breakpoint
CREATE INDEX slack_outbox_sources_idx ON public.slack_outbox USING gin (sources jsonb_path_ops) WHERE (sources IS NOT NULL);--> statement-breakpoint
CREATE INDEX slack_outbox_uncertain_idx ON public.slack_outbox USING btree (seq) WHERE ((status = 'uncertain'::text) AND (kind = 'reply'::text));--> statement-breakpoint
CREATE INDEX slack_outbox_unsure_idx ON public.slack_outbox USING btree (seq) WHERE ((status = 'uncertain'::text) AND (kind = 'conversation_reply'::text));--> statement-breakpoint
CREATE INDEX slack_post_authors_checked_idx ON public.slack_post_authors USING btree (checked_at);--> statement-breakpoint
CREATE INDEX slack_post_authors_files_idx ON public.slack_post_authors USING gin (files jsonb_path_ops) WHERE (files IS NOT NULL);--> statement-breakpoint
CREATE INDEX slack_request_marks_due_idx ON public.slack_request_marks USING btree (next_at) WHERE (settled_at IS NULL);--> statement-breakpoint
CREATE INDEX slack_thread_status_reconciled_idx ON public.slack_thread_status USING btree (reconciled_at);--> statement-breakpoint
CREATE INDEX slack_uninstall_purges_open_idx ON public.slack_uninstall_purges USING btree (purge_after) WHERE ((cancelled_at IS NULL) AND (finished_at IS NULL));--> statement-breakpoint
CREATE INDEX surface_bindings_agent_idx ON public.surface_bindings USING btree (agent_id);--> statement-breakpoint
CREATE UNIQUE INDEX surface_bindings_channel_live_uniq ON public.surface_bindings USING btree (installation_id, external_surface_id) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX surface_bindings_dm_live_uniq ON public.surface_bindings USING btree (installation_id) WHERE ((surface_kind = 'dm'::text) AND (revoked_at IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX surface_bindings_home_live_uniq ON public.surface_bindings USING btree (agent_id) WHERE (home AND (revoked_at IS NULL));--> statement-breakpoint
CREATE INDEX task_proposal_sources_message_idx ON public.task_proposal_sources USING btree (workspace_id, team_id, channel_id, ts);--> statement-breakpoint
CREATE INDEX task_proposals_open_expiry_idx ON public.task_proposals USING btree (expires_at) WHERE (state = 'open'::text);--> statement-breakpoint
CREATE INDEX task_proposals_routine_run_idx ON public.task_proposals USING btree (routine_run_id) WHERE (routine_run_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX task_proposals_target_idx ON public.task_proposals USING btree (workspace_id, agent_id, target_key) WHERE (target_key IS NOT NULL);--> statement-breakpoint
CREATE INDEX task_proposals_topic_idx ON public.task_proposals USING btree (topic_id);--> statement-breakpoint
CREATE INDEX task_thread_mirrors_session_idx ON public.task_thread_mirrors USING btree (session_id);--> statement-breakpoint
CREATE UNIQUE INDEX task_thread_mirrors_thread_idx ON public.task_thread_mirrors USING btree (installation_id, channel_id, thread_ts);--> statement-breakpoint
CREATE UNIQUE INDEX thread_personal_sessions_thread_requester_uniq ON public.thread_personal_sessions USING btree (installation_id, channel_id, thread_ts, requester_user_id);--> statement-breakpoint
CREATE UNIQUE INDEX tool_call_audits_approval_once_idx ON public.tool_call_audits USING btree (pending_request_id) WHERE ((phase = 'decided'::text) AND (basis = 'approval'::text));--> statement-breakpoint
CREATE INDEX tool_call_audits_at_idx ON public.tool_call_audits USING btree (at);--> statement-breakpoint
CREATE UNIQUE INDEX tool_call_audits_call_idx ON public.tool_call_audits USING btree (session_id, attempt_id, turn_id, call_key, phase);--> statement-breakpoint
CREATE INDEX tool_call_audits_session_at_idx ON public.tool_call_audits USING btree (session_id, at);--> statement-breakpoint
CREATE INDEX tool_call_audits_workspace_at_idx ON public.tool_call_audits USING btree (workspace_id, at);--> statement-breakpoint
CREATE INDEX tool_calls_created_at_idx ON public.tool_calls USING btree (created_at);--> statement-breakpoint
CREATE INDEX tool_calls_recent_idx ON public.tool_calls USING btree (name, at DESC NULLS LAST, use_event_id DESC NULLS LAST, ord DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX tool_calls_session_name_idx ON public.tool_calls USING btree (session_id, name);--> statement-breakpoint
CREATE UNIQUE INDEX tool_calls_session_tool_use_uniq ON public.tool_calls USING btree (session_id, tool_use_id, attempt_key) WHERE (tool_use_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX tool_calls_slowest_idx ON public.tool_calls USING btree (name, ms DESC NULLS LAST, use_event_id DESC NULLS LAST, ord DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX tool_descriptions_name_idx ON public.tool_descriptions USING btree (name, event_id DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX turns_attempt_sequence_idx ON public.turns USING btree (attempt_id, sequence) WHERE (attempt_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX turns_ended_at_idx ON public.turns USING btree (ended_at) WHERE (ended_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX turns_queued_owner_idx ON public.turns USING btree (queue_owner) WHERE (status = 'queued'::text);--> statement-breakpoint
CREATE UNIQUE INDEX turns_session_sequence_uniq ON public.turns USING btree (session_id, sequence);--> statement-breakpoint
CREATE INDEX turns_sources_idx ON public.turns USING gin (sources jsonb_path_ops) WHERE (sources IS NOT NULL);--> statement-breakpoint
CREATE INDEX turns_unsettled_status_idx ON public.turns USING btree (status) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text, 'needs_input'::text, 'outcome_unknown'::text]));--> statement-breakpoint
CREATE INDEX user_photos_login_method_idx ON public.user_photos USING btree (login_method_id);--> statement-breakpoint
CREATE INDEX web_sessions_expires_at_idx ON public.web_sessions USING btree (expires_at);--> statement-breakpoint
CREATE INDEX web_sessions_login_method_live_idx ON public.web_sessions USING btree (login_method_id) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE INDEX web_sessions_user_live_idx ON public.web_sessions USING btree (user_id) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE INDEX worker_credentials_egress_address_idx ON public.worker_credentials USING btree (binding) WHERE ((purpose = 'egress_report'::text) AND (revoked_at IS NULL));--> statement-breakpoint
CREATE INDEX worker_credentials_live_idx ON public.worker_credentials USING btree (attempt_id) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX worker_credentials_live_purpose_idx ON public.worker_credentials USING btree (attempt_id, purpose) WHERE (revoked_at IS NULL);--> statement-breakpoint
CREATE INDEX worker_launches_handover_told_idx ON public.worker_launches USING btree (slot_released_at) WHERE (handover_told_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX worker_launches_open_session_idx ON public.worker_launches USING btree (session_id) WHERE ((slot_released_at IS NULL) AND (session_id IS NOT NULL));--> statement-breakpoint
CREATE INDEX worker_launches_open_slot_idx ON public.worker_launches USING btree (partition) WHERE (slot_released_at IS NULL);--> statement-breakpoint
CREATE INDEX worker_launches_owner_released_idx ON public.worker_launches USING btree (queue_owner, slot_released_at DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX worker_launches_owner_reserved_idx ON public.worker_launches USING btree (queue_owner, slot_reserved_at DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX worker_launches_released_idx ON public.worker_launches USING btree (slot_released_at) WHERE (slot_released_at IS NOT NULL);--> statement-breakpoint
CREATE INDEX workspace_mcp_connections_connected_by_idx ON public.workspace_mcp_connections USING btree (connected_by_user_id);--> statement-breakpoint
CREATE UNIQUE INDEX workspace_mcp_servers_name_uniq ON public.workspace_mcp_servers USING btree (workspace_id, name) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE STATISTICS public.sessions_created_day_stats ON ((created_at AT TIME ZONE 'UTC'::text)::date) FROM public.sessions;--> statement-breakpoint
CREATE TRIGGER agent_activation_events_insert_only BEFORE DELETE OR UPDATE ON public.agent_activation_events FOR EACH ROW EXECUTE FUNCTION public.agents_reject_mutation();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER agent_admin_teams_keep_one AFTER DELETE OR UPDATE OF agent_id ON public.agent_admin_teams DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.agent_admins_keep_one();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER agent_admins_keep_one AFTER DELETE OR UPDATE OF agent_id ON public.agent_admins DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.agent_admins_keep_one();--> statement-breakpoint
CREATE TRIGGER agent_identities_refuse_system_app BEFORE INSERT OR UPDATE OF installation_id ON public.agent_identities FOR EACH ROW EXECUTE FUNCTION public.agent_identities_refuse_system_app();--> statement-breakpoint
CREATE TRIGGER agent_releases_approve_once BEFORE DELETE OR UPDATE ON public.agent_releases FOR EACH ROW EXECUTE FUNCTION public.agent_releases_approve_once();--> statement-breakpoint
CREATE TRIGGER agent_releases_catalog_mcp_retired BEFORE INSERT ON public.agent_releases FOR EACH ROW WHEN (public.version_names_catalog_mcp(new.version_id)) EXECUTE FUNCTION public.refuse_catalog_mcp_write();--> statement-breakpoint
CREATE TRIGGER agent_versions_catalog_mcp_retired BEFORE INSERT ON public.agent_versions FOR EACH ROW WHEN (public.card_names_catalog_mcp(new.card)) EXECUTE FUNCTION public.refuse_catalog_mcp_write();--> statement-breakpoint
CREATE TRIGGER agent_versions_insert_only BEFORE DELETE OR UPDATE ON public.agent_versions FOR EACH ROW EXECUTE FUNCTION public.agents_reject_mutation();--> statement-breakpoint
CREATE TRIGGER agents_draft_catalog_mcp_retired BEFORE UPDATE OF draft_version_id ON public.agents FOR EACH ROW WHEN (((new.draft_version_id IS DISTINCT FROM old.draft_version_id) AND public.version_names_catalog_mcp(new.draft_version_id))) EXECUTE FUNCTION public.refuse_catalog_mcp_write();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER agents_managing_team_keep_one AFTER UPDATE OF managing_team_id ON public.agents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.managing_team_keep_one();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER agents_start_with_admin AFTER INSERT ON public.agents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.agents_start_with_admin();--> statement-breakpoint
CREATE TRIGGER agents_team_period_insert AFTER INSERT ON public.agents FOR EACH ROW EXECUTE FUNCTION public.agent_team_periods_follow();--> statement-breakpoint
CREATE TRIGGER agents_team_period_update AFTER UPDATE OF managing_team_id ON public.agents FOR EACH ROW WHEN ((old.managing_team_id IS DISTINCT FROM new.managing_team_id)) EXECUTE FUNCTION public.agent_team_periods_follow();--> statement-breakpoint
CREATE TRIGGER authz_decision_repeats_audit_export_mark AFTER UPDATE ON public.authz_decision_repeats FOR EACH ROW EXECUTE FUNCTION public.authz_decision_repeats_audit_export_mark();--> statement-breakpoint
CREATE TRIGGER authz_decision_repeats_count_up BEFORE UPDATE ON public.authz_decision_repeats FOR EACH ROW EXECUTE FUNCTION public.authz_decision_repeats_count_up();--> statement-breakpoint
CREATE TRIGGER authz_decisions_append_only BEFORE UPDATE ON public.authz_decisions FOR EACH ROW EXECUTE FUNCTION public.authz_decisions_refuse_update();--> statement-breakpoint
CREATE TRIGGER authz_decisions_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.authz_decisions FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE TRIGGER catalog_repositories_settings_generation AFTER INSERT OR DELETE OR UPDATE ON public.catalog_repositories FOR EACH ROW EXECUTE FUNCTION public.bump_settings_generation();--> statement-breakpoint
CREATE TRIGGER checkpoint_outputs_count_delete AFTER DELETE ON public.checkpoint_outputs REFERENCING OLD TABLE AS removed_rows FOR EACH STATEMENT EXECUTE FUNCTION public.checkpoint_output_objects_forget();--> statement-breakpoint
CREATE TRIGGER checkpoint_outputs_count_insert AFTER INSERT ON public.checkpoint_outputs REFERENCING NEW TABLE AS added_rows FOR EACH STATEMENT EXECUTE FUNCTION public.checkpoint_output_objects_add();--> statement-breakpoint
CREATE TRIGGER checkpoint_outputs_count_truncate AFTER TRUNCATE ON public.checkpoint_outputs FOR EACH STATEMENT EXECUTE FUNCTION public.checkpoint_output_objects_clear();--> statement-breakpoint
CREATE TRIGGER checkpoints_count_release AFTER UPDATE ON public.checkpoints REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.checkpoint_output_objects_release();--> statement-breakpoint
CREATE TRIGGER checkpoints_forget_bundle_verdicts AFTER DELETE OR UPDATE OF manifest_ref, manifest_sha256, manifest_version, collected_at ON public.checkpoints FOR EACH ROW EXECUTE FUNCTION public.checkpoints_forget_bundle_verdicts();--> statement-breakpoint
CREATE TRIGGER credential_bindings_exclusive_target BEFORE INSERT OR UPDATE ON public.credential_bindings FOR EACH ROW EXECUTE FUNCTION public.credential_bindings_exclusive_target();--> statement-breakpoint
CREATE TRIGGER egress_accesses_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.egress_accesses FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE TRIGGER egress_denials_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.egress_denials FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE TRIGGER inbound_events_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.inbound_events FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE TRIGGER inbound_events_settle_once BEFORE UPDATE ON public.inbound_events FOR EACH ROW EXECUTE FUNCTION public.inbound_events_settle_once();--> statement-breakpoint
CREATE TRIGGER launch_plans_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.launch_plans FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE TRIGGER launch_plans_fill_once BEFORE UPDATE ON public.launch_plans FOR EACH ROW EXECUTE FUNCTION public.launch_plans_fill_once();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER member_team_members_keep_one AFTER DELETE OR UPDATE OF removed_at, team_id, user_id ON public.member_team_members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.managing_team_keep_one();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER member_teams_keep_one AFTER UPDATE OF archived_at ON public.member_teams DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.managing_team_keep_one();--> statement-breakpoint
CREATE TRIGGER memberships_hold_new_admin AFTER INSERT OR UPDATE OF role, disabled_at, user_id, workspace_id ON public.memberships FOR EACH ROW WHEN (((new.role = 'admin'::text) AND (new.disabled_at IS NULL))) EXECUTE FUNCTION public.memberships_hold_new_admin();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER memberships_keep_admin_delete AFTER DELETE ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION public.memberships_keep_admin();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER memberships_keep_admin_update AFTER UPDATE OF role, disabled_at, workspace_id, user_id ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (old.disabled_at IS NULL) AND ((new.role IS DISTINCT FROM 'admin'::text) OR (new.disabled_at IS NOT NULL) OR (new.workspace_id IS DISTINCT FROM old.workspace_id) OR (new.user_id IS DISTINCT FROM old.user_id)))) EXECUTE FUNCTION public.memberships_keep_admin();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER memberships_keep_primary_owner_delete AFTER DELETE ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION public.primary_owner_stays_admin();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER memberships_keep_primary_owner_update AFTER UPDATE OF role, disabled_at, workspace_id, user_id ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION public.primary_owner_stays_admin();--> statement-breakpoint
CREATE TRIGGER memory_revisions_immutable BEFORE DELETE OR UPDATE ON public.memory_revisions FOR EACH ROW EXECUTE FUNCTION public.memory_revisions_immutable();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER pending_requests_slack_thread_status_insert AFTER INSERT ON public.pending_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER pending_requests_slack_thread_status_update AFTER UPDATE ON public.pending_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.resolved_at IS DISTINCT FROM new.resolved_at) OR (old.answered_at IS DISTINCT FROM new.answered_at) OR (old.parked_at IS DISTINCT FROM new.parked_at) OR (old.expires_at IS DISTINCT FROM new.expires_at))) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_connections_console_value AFTER INSERT ON public.provider_connections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.origin = 'console'::text)) EXECUTE FUNCTION public.settings_console_value_check('connection');--> statement-breakpoint
CREATE TRIGGER provider_connections_judging_since BEFORE INSERT OR UPDATE OF disabled_at ON public.provider_connections FOR EACH ROW WHEN ((((new.definition ->> 'kind'::text) = 'openai_decisions'::text) AND (new.disabled_at IS NULL))) EXECUTE FUNCTION public.provider_connections_judging_since();--> statement-breakpoint
CREATE TRIGGER provider_connections_settings_generation AFTER INSERT OR DELETE OR UPDATE ON public.provider_connections FOR EACH ROW EXECUTE FUNCTION public.bump_settings_generation();--> statement-breakpoint
CREATE TRIGGER provider_usage_correct_count AFTER UPDATE ON public.provider_usage FOR EACH ROW EXECUTE FUNCTION public.sessions_count_provider_tokens();--> statement-breakpoint
CREATE TRIGGER provider_usage_correct_uncount AFTER UPDATE ON public.provider_usage FOR EACH ROW EXECUTE FUNCTION public.sessions_uncount_provider_tokens();--> statement-breakpoint
CREATE TRIGGER provider_usage_count_delete AFTER DELETE ON public.provider_usage REFERENCING OLD TABLE AS removed_rows FOR EACH STATEMENT EXECUTE FUNCTION public.provider_usage_totals_recount();--> statement-breakpoint
CREATE TRIGGER provider_usage_count_insert AFTER INSERT ON public.provider_usage REFERENCING NEW TABLE AS added_rows FOR EACH STATEMENT EXECUTE FUNCTION public.provider_usage_totals_add();--> statement-breakpoint
CREATE TRIGGER provider_usage_count_tokens AFTER INSERT ON public.provider_usage FOR EACH ROW EXECUTE FUNCTION public.sessions_count_provider_tokens();--> statement-breakpoint
CREATE TRIGGER provider_usage_count_truncate AFTER TRUNCATE ON public.provider_usage FOR EACH STATEMENT EXECUTE FUNCTION public.provider_usage_totals_clear();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER push_intents_slack_thread_status_insert AFTER INSERT ON public.push_intents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER push_intents_slack_thread_status_update AFTER UPDATE ON public.push_intents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.status IS DISTINCT FROM new.status)) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE TRIGGER push_requests_carried_binding BEFORE INSERT ON public.push_requests FOR EACH ROW WHEN ((new.repository_binding IS NOT NULL)) EXECUTE FUNCTION public.push_requests_carried_binding();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER push_requests_slack_thread_status_insert AFTER INSERT ON public.push_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER push_requests_slack_thread_status_pr_state AFTER UPDATE ON public.push_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.pr_state IS DISTINCT FROM new.pr_state)) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER push_requests_slack_thread_status_update AFTER UPDATE ON public.push_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.state IS DISTINCT FROM new.state)) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE TRIGGER receipts_agent_workspace_mcp_word AFTER INSERT ON public.receipts FOR EACH ROW WHEN (((new.operation = 'set_agent_workspace_mcp'::text) AND (new.status = 'succeeded'::public.receipt_status))) EXECUTE FUNCTION public.agent_workspace_mcp_receipt_word();--> statement-breakpoint
CREATE TRIGGER receipts_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.receipts FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER session_links_slack_thread_status_insert AFTER INSERT ON public.session_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.session_id IS NOT NULL)) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER session_links_slack_thread_status_update AFTER UPDATE ON public.session_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.session_id IS NOT NULL) AND ((old.session_id IS DISTINCT FROM new.session_id) OR (old.revoked_at IS DISTINCT FROM new.revoked_at) OR (old.muted IS DISTINCT FROM new.muted)))) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE TRIGGER sessions_clear_pause_reason BEFORE UPDATE ON public.sessions FOR EACH ROW WHEN (((new.pause_reason IS NOT NULL) AND (new.admission_state <> ALL (ARRAY['pausing'::public.admission_state, 'paused'::public.admission_state])))) EXECUTE FUNCTION public.sessions_clear_pause_reason();--> statement-breakpoint
CREATE TRIGGER sessions_pin_required_insert BEFORE INSERT ON public.sessions FOR EACH ROW WHEN (((new.status <> ALL (ARRAY['failed'::public.session_status, 'stopped'::public.session_status])) AND ((new.agent_release_id IS NULL) OR (new.runtime_spec IS NULL) OR ((new.runtime_spec ->> 'model'::text) IS DISTINCT FROM new.model)))) EXECUTE FUNCTION public.sessions_pin_required();--> statement-breakpoint
CREATE TRIGGER sessions_pin_required_update BEFORE UPDATE OF status, model, agent_release_id, runtime_spec, spec_source, spec_source_digest, spec_digest ON public.sessions FOR EACH ROW WHEN (((new.status <> ALL (ARRAY['failed'::public.session_status, 'stopped'::public.session_status])) AND ((new.agent_release_id IS NULL) OR (new.runtime_spec IS NULL) OR ((new.runtime_spec ->> 'model'::text) IS DISTINCT FROM new.model)))) EXECUTE FUNCTION public.sessions_pin_required();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sessions_slack_thread_status_update AFTER UPDATE ON public.sessions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.admission_state IS DISTINCT FROM new.admission_state) OR (old.execution_revoked_at IS DISTINCT FROM new.execution_revoked_at) OR (old.checkpoint_revision IS DISTINCT FROM new.checkpoint_revision))) EXECUTE FUNCTION public.slack_thread_status_of_session();--> statement-breakpoint
CREATE TRIGGER sessions_track_paused_at BEFORE UPDATE ON public.sessions FOR EACH ROW WHEN ((old.admission_state IS DISTINCT FROM new.admission_state)) EXECUTE FUNCTION public.sessions_track_paused_at();--> statement-breakpoint
CREATE TRIGGER sessions_workspace_mcp_tool_rules BEFORE INSERT OR UPDATE OF workspace_mcp_start ON public.sessions FOR EACH ROW WHEN ((new.workspace_mcp_start IS NOT NULL)) EXECUTE FUNCTION public.sessions_workspace_mcp_tool_rules();--> statement-breakpoint
CREATE TRIGGER setup_link_epoch_on_membership_change AFTER UPDATE OF role, disabled_at ON public.memberships FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (old.disabled_at IS NULL) AND ((new.role IS DISTINCT FROM 'admin'::text) OR (new.disabled_at IS NOT NULL)))) EXECUTE FUNCTION public.setup_link_epoch_bump();--> statement-breakpoint
CREATE TRIGGER setup_link_epoch_on_membership_delete AFTER DELETE ON public.memberships FOR EACH ROW WHEN (((old.role = 'admin'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION public.setup_link_epoch_bump();--> statement-breakpoint
CREATE TRIGGER setup_link_epoch_on_user_disable AFTER UPDATE OF disabled_at ON public.users FOR EACH ROW WHEN (((old.disabled_at IS NULL) AND (new.disabled_at IS NOT NULL))) EXECUTE FUNCTION public.setup_link_epoch_bump();--> statement-breakpoint
CREATE TRIGGER slack_uninstall_purges_keep_rows BEFORE DELETE ON public.slack_uninstall_purges FOR EACH ROW EXECUTE FUNCTION public.slack_uninstall_purges_refuse_delete();--> statement-breakpoint
CREATE TRIGGER tool_call_audits_append_only BEFORE UPDATE ON public.tool_call_audits FOR EACH ROW EXECUTE FUNCTION public.tool_call_audits_refuse_update();--> statement-breakpoint
CREATE TRIGGER tool_call_audits_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.tool_call_audits FOR EACH ROW EXECUTE FUNCTION public.audit_export_mark();--> statement-breakpoint
CREATE TRIGGER tool_calls_count_delete AFTER DELETE ON public.tool_calls REFERENCING OLD TABLE AS removed_rows FOR EACH STATEMENT EXECUTE FUNCTION public.tool_call_outcomes_recount();--> statement-breakpoint
CREATE TRIGGER tool_calls_count_insert AFTER INSERT ON public.tool_calls REFERENCING NEW TABLE AS added_rows FOR EACH STATEMENT EXECUTE FUNCTION public.tool_call_outcomes_add();--> statement-breakpoint
CREATE TRIGGER tool_calls_count_truncate AFTER TRUNCATE ON public.tool_calls FOR EACH STATEMENT EXECUTE FUNCTION public.tool_call_outcomes_clear();--> statement-breakpoint
CREATE TRIGGER tool_calls_count_update AFTER UPDATE ON public.tool_calls REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.tool_call_outcomes_move();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER turns_charge_storage AFTER INSERT ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.storage_usage_charge_turn();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER turns_settled_count_delete AFTER DELETE ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text]))) EXECUTE FUNCTION public.turn_settled_totals_count();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER turns_settled_count_insert AFTER INSERT ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text]))) EXECUTE FUNCTION public.turn_settled_totals_count();--> statement-breakpoint
CREATE TRIGGER turns_settled_count_truncate AFTER TRUNCATE ON public.turns FOR EACH STATEMENT EXECUTE FUNCTION public.turn_settled_totals_clear();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER turns_settled_count_update AFTER UPDATE ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((old.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text])) OR (new.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text]))) AND ((old.status, old.started_at, old.ended_at) IS DISTINCT FROM (new.status, new.started_at, new.ended_at)))) EXECUTE FUNCTION public.turn_settled_totals_count();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER turns_slack_thread_status_insert AFTER INSERT ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER turns_slack_thread_status_update AFTER UPDATE ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.status IS DISTINCT FROM new.status)) EXECUTE FUNCTION public.slack_thread_status_of_row();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER users_keep_admin AFTER UPDATE OF disabled_at ON public.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.disabled_at IS NULL) AND (new.disabled_at IS NOT NULL))) EXECUTE FUNCTION public.memberships_keep_admin();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER users_keep_admin_insert AFTER INSERT ON public.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.disabled_at IS NOT NULL)) EXECUTE FUNCTION public.memberships_keep_admin();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER users_keep_primary_owner AFTER UPDATE OF disabled_at ON public.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.disabled_at IS NULL) AND (new.disabled_at IS NOT NULL))) EXECUTE FUNCTION public.primary_owner_stays_admin();--> statement-breakpoint
CREATE TRIGGER worker_credentials_carried_binding BEFORE INSERT ON public.worker_credentials FOR EACH ROW WHEN ((new.purpose = 'repository'::text)) EXECUTE FUNCTION public.worker_credentials_carried_binding();--> statement-breakpoint
CREATE TRIGGER workspace_mcp_connections_checked_server BEFORE INSERT OR UPDATE OF state ON public.workspace_mcp_connections FOR EACH ROW EXECUTE FUNCTION public.workspace_mcp_connections_checked_server();--> statement-breakpoint
CREATE TRIGGER workspaces_hold_primary_owner AFTER INSERT OR UPDATE OF primary_owner_user_id ON public.workspaces FOR EACH ROW WHEN ((new.primary_owner_user_id IS NOT NULL)) EXECUTE FUNCTION public.workspaces_hold_primary_owner();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER workspaces_primary_owner_is_admin AFTER INSERT OR UPDATE OF primary_owner_user_id ON public.workspaces DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.primary_owner_user_id IS NOT NULL)) EXECUTE FUNCTION public.primary_owner_stays_admin();--> statement-breakpoint
CREATE TRIGGER workspaces_put_off_deletions AFTER UPDATE OF primary_owner_user_id ON public.workspaces FOR EACH ROW WHEN ((old.primary_owner_user_id IS DISTINCT FROM new.primary_owner_user_id)) EXECUTE FUNCTION public.workspaces_put_off_deletions();--> statement-breakpoint
ALTER TABLE ONLY public.achievement_categories
    ADD CONSTRAINT achievement_categories_archived_by_users_id_fk FOREIGN KEY (archived_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_categories
    ADD CONSTRAINT achievement_categories_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_categories
    ADD CONSTRAINT achievement_categories_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_judgment_usage
    ADD CONSTRAINT achievement_judgment_usage_judgment_id_achievement_judgments_id FOREIGN KEY (judgment_id) REFERENCES public.achievement_judgments(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_judgments
    ADD CONSTRAINT achievement_judgments_session_fk FOREIGN KEY (session_id, owner_id, workspace_id) REFERENCES public.sessions(id, owner_id, workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_category_id_achievement_categories_id_fk FOREIGN KEY (category_id) REFERENCES public.achievement_categories(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_disabled_by_users_id_fk FOREIGN KEY (disabled_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_type_id_achievement_types_id_fk FOREIGN KEY (type_id) REFERENCES public.achievement_types(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_rules
    ADD CONSTRAINT achievement_rules_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_types
    ADD CONSTRAINT achievement_types_archived_by_users_id_fk FOREIGN KEY (archived_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_types
    ADD CONSTRAINT achievement_types_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.achievement_types
    ADD CONSTRAINT achievement_types_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_actor_user_id_users_id_fk FOREIGN KEY (actor_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_previous_release_id_agent_releases_id_f FOREIGN KEY (previous_release_id) REFERENCES public.agent_releases(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_release_id_agent_releases_id_fk FOREIGN KEY (release_id) REFERENCES public.agent_releases(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_activation_events
    ADD CONSTRAINT agent_activation_events_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admin_teams
    ADD CONSTRAINT agent_admin_teams_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admin_teams
    ADD CONSTRAINT agent_admin_teams_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admin_teams
    ADD CONSTRAINT agent_admin_teams_team_fk FOREIGN KEY (workspace_id, team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admins
    ADD CONSTRAINT agent_admins_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admins
    ADD CONSTRAINT agent_admins_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_admins
    ADD CONSTRAINT agent_admins_member_fk FOREIGN KEY (workspace_id, user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_api_connections
    ADD CONSTRAINT agent_api_connections_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_api_connections
    ADD CONSTRAINT agent_api_connections_connection_fk FOREIGN KEY (workspace_id, connection_id) REFERENCES public.api_connections(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_budget_alerts
    ADD CONSTRAINT agent_budget_alerts_account_id_budget_accounts_id_fk FOREIGN KEY (account_id) REFERENCES public.budget_accounts(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_budget_alerts
    ADD CONSTRAINT agent_budget_alerts_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_caller_limits
    ADD CONSTRAINT agent_caller_limits_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_caller_limits
    ADD CONSTRAINT agent_caller_limits_member_fk FOREIGN KEY (workspace_id, user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_caller_limits
    ADD CONSTRAINT agent_caller_limits_team_fk FOREIGN KEY (workspace_id, team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_caller_limits
    ADD CONSTRAINT agent_caller_limits_usage_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agent_usage(workspace_id, agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_github_settings
    ADD CONSTRAINT agent_github_settings_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_asked_by_user_id_users_id_fk FOREIGN KEY (asked_by_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_giver_fk FOREIGN KEY (workspace_id, giver_agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_giver_session_id_sessions_id_fk FOREIGN KEY (giver_session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_receiver_fk FOREIGN KEY (workspace_id, receiver_agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_handoffs
    ADD CONSTRAINT agent_handoffs_receiver_session_id_sessions_id_fk FOREIGN KEY (receiver_session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_identities
    ADD CONSTRAINT agent_identities_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_identities
    ADD CONSTRAINT agent_identities_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_identities
    ADD CONSTRAINT agent_identities_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_identities
    ADD CONSTRAINT agent_identities_revoked_by_users_id_fk FOREIGN KEY (revoked_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_pull_request_settings
    ADD CONSTRAINT agent_pull_request_settings_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_releases
    ADD CONSTRAINT agent_releases_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_releases
    ADD CONSTRAINT agent_releases_approved_by_users_id_fk FOREIGN KEY (approved_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_releases
    ADD CONSTRAINT agent_releases_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_releases
    ADD CONSTRAINT agent_releases_version_fk FOREIGN KEY (agent_id, version_id) REFERENCES public.agent_versions(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_changes
    ADD CONSTRAINT agent_team_changes_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_changes
    ADD CONSTRAINT agent_team_changes_from_team_fk FOREIGN KEY (workspace_id, from_team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_changes
    ADD CONSTRAINT agent_team_changes_to_team_fk FOREIGN KEY (workspace_id, to_team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_periods
    ADD CONSTRAINT agent_team_periods_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_team_periods
    ADD CONSTRAINT agent_team_periods_team_fk FOREIGN KEY (workspace_id, team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage
    ADD CONSTRAINT agent_usage_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage_targets
    ADD CONSTRAINT agent_usage_targets_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage_targets
    ADD CONSTRAINT agent_usage_targets_member_fk FOREIGN KEY (workspace_id, user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage_targets
    ADD CONSTRAINT agent_usage_targets_team_fk FOREIGN KEY (workspace_id, team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage_targets
    ADD CONSTRAINT agent_usage_targets_usage_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agent_usage(workspace_id, agent_id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_usage
    ADD CONSTRAINT agent_usage_updated_by_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_waits
    ADD CONSTRAINT agent_waits_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_waits
    ADD CONSTRAINT agent_waits_armed_turn_fk FOREIGN KEY (armed_turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_waits
    ADD CONSTRAINT agent_waits_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_waits
    ADD CONSTRAINT agent_waits_topic_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id);--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_server_tools
    ADD CONSTRAINT agent_workspace_mcp_server_tools_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_server_tools
    ADD CONSTRAINT agent_workspace_mcp_server_tools_server_fk FOREIGN KEY (workspace_id, server_id) REFERENCES public.workspace_mcp_servers(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_servers
    ADD CONSTRAINT agent_workspace_mcp_servers_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_servers_off
    ADD CONSTRAINT agent_workspace_mcp_servers_off_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_servers_off
    ADD CONSTRAINT agent_workspace_mcp_servers_off_server_fk FOREIGN KEY (workspace_id, server_id) REFERENCES public.workspace_mcp_servers(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agent_workspace_mcp_servers
    ADD CONSTRAINT agent_workspace_mcp_servers_server_fk FOREIGN KEY (workspace_id, server_id) REFERENCES public.workspace_mcp_servers(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_active_release_fk FOREIGN KEY (id, active_release_id) REFERENCES public.agent_releases(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_deleted_by_users_id_fk FOREIGN KEY (deleted_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_draft_version_fk FOREIGN KEY (id, draft_version_id) REFERENCES public.agent_versions(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_emergency_stopped_by_users_id_fk FOREIGN KEY (emergency_stopped_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_managing_team_fk FOREIGN KEY (workspace_id, managing_team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.api_connection_fields
    ADD CONSTRAINT api_connection_fields_connection_fk FOREIGN KEY (workspace_id, connection_id) REFERENCES public.api_connections(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.api_connection_hosts
    ADD CONSTRAINT api_connection_hosts_connection_fk FOREIGN KEY (workspace_id, connection_id) REFERENCES public.api_connections(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.api_connection_keys
    ADD CONSTRAINT api_connection_keys_connection_fk FOREIGN KEY (workspace_id, connection_id) REFERENCES public.api_connections(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.api_connections
    ADD CONSTRAINT api_connections_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.api_connections
    ADD CONSTRAINT api_connections_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_created_by_user_id_users_id_fk FOREIGN KEY (created_by_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoint_voids
    ADD CONSTRAINT approval_checkpoint_voids_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoint_voids
    ADD CONSTRAINT approval_checkpoint_voids_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoints
    ADD CONSTRAINT approval_checkpoints_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoints
    ADD CONSTRAINT approval_checkpoints_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_checkpoints
    ADD CONSTRAINT approval_checkpoints_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.approval_spends
    ADD CONSTRAINT approval_spends_request_id_pending_requests_request_id_fk FOREIGN KEY (request_id) REFERENCES public.pending_requests(request_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.approval_spends
    ADD CONSTRAINT approval_spends_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.attempts
    ADD CONSTRAINT attempts_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_accounts
    ADD CONSTRAINT budget_accounts_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_adjustments
    ADD CONSTRAINT budget_adjustments_account_id_budget_accounts_id_fk FOREIGN KEY (account_id) REFERENCES public.budget_accounts(id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_adjustments
    ADD CONSTRAINT budget_adjustments_call_id_budget_reservations_call_id_fk FOREIGN KEY (call_id) REFERENCES public.budget_reservations(call_id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_adjustments
    ADD CONSTRAINT budget_adjustments_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_limits
    ADD CONSTRAINT budget_limits_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_reservations
    ADD CONSTRAINT budget_reservations_account_id_budget_accounts_id_fk FOREIGN KEY (account_id) REFERENCES public.budget_accounts(id);--> statement-breakpoint
ALTER TABLE ONLY public.budget_reservations
    ADD CONSTRAINT budget_reservations_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.catalog_repositories
    ADD CONSTRAINT catalog_repositories_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.catalog_repositories
    ADD CONSTRAINT catalog_repositories_removed_by_users_id_fk FOREIGN KEY (removed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.catalog_repositories
    ADD CONSTRAINT catalog_repositories_updated_by_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.catalog_repository_github_apps
    ADD CONSTRAINT catalog_repository_github_apps_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.channel_contexts
    ADD CONSTRAINT channel_contexts_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_introductions
    ADD CONSTRAINT channel_introductions_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.channel_introductions
    ADD CONSTRAINT channel_introductions_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summaries
    ADD CONSTRAINT channel_summaries_channel_fk FOREIGN KEY (workspace_id, team_id, channel_id) REFERENCES public.channel_contexts(workspace_id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_line_sources
    ADD CONSTRAINT channel_summary_line_sources_line_id_channel_summary_lines_id_f FOREIGN KEY (line_id) REFERENCES public.channel_summary_lines(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_lines
    ADD CONSTRAINT channel_summary_lines_agent_fk FOREIGN KEY (workspace_id, written_by_agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_lines
    ADD CONSTRAINT channel_summary_lines_summary_fk FOREIGN KEY (workspace_id, team_id, channel_id) REFERENCES public.channel_summaries(workspace_id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.channel_summary_versions
    ADD CONSTRAINT channel_summary_versions_summary_fk FOREIGN KEY (workspace_id, team_id, channel_id) REFERENCES public.channel_summaries(workspace_id, team_id, channel_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_bundle_verdicts
    ADD CONSTRAINT checkpoint_bundle_verdicts_checkpoint_fk FOREIGN KEY (session_id, revision) REFERENCES public.checkpoints(session_id, revision) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_file_changes
    ADD CONSTRAINT checkpoint_file_changes_checkpoint_fk FOREIGN KEY (session_id, revision) REFERENCES public.checkpoints(session_id, revision) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_outputs
    ADD CONSTRAINT checkpoint_outputs_checkpoint_fk FOREIGN KEY (session_id, revision) REFERENCES public.checkpoints(session_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoint_restore_check
    ADD CONSTRAINT checkpoint_restore_check_checkpoint_fk FOREIGN KEY (session_id, revision) REFERENCES public.checkpoints(session_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoints
    ADD CONSTRAINT checkpoints_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.checkpoints
    ADD CONSTRAINT checkpoints_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.code_channels
    ADD CONSTRAINT code_channels_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.code_channels
    ADD CONSTRAINT code_channels_installation_id_slack_installations_id_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id);--> statement-breakpoint
ALTER TABLE ONLY public.code_channels
    ADD CONSTRAINT code_channels_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.code_channels
    ADD CONSTRAINT code_channels_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.control_intents
    ADD CONSTRAINT control_intents_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.control_intents
    ADD CONSTRAINT control_intents_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.control_intents
    ADD CONSTRAINT control_intents_target_turn_id_turns_id_fk FOREIGN KEY (target_turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_conversation_turn_fk FOREIGN KEY (conversation_turn_id) REFERENCES public.conversation_turns(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_release_fk FOREIGN KEY (agent_id, release_id) REFERENCES public.agent_releases(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_topic_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_calls
    ADD CONSTRAINT conversation_calls_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_engagements
    ADD CONSTRAINT conversation_engagements_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_engagements
    ADD CONSTRAINT conversation_engagements_conversation_turn_fk FOREIGN KEY (conversation_turn_id) REFERENCES public.conversation_turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_engagements
    ADD CONSTRAINT conversation_engagements_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_follow_ups
    ADD CONSTRAINT conversation_follow_ups_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_follow_ups
    ADD CONSTRAINT conversation_follow_ups_armed_turn_fk FOREIGN KEY (armed_turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_follow_ups
    ADD CONSTRAINT conversation_follow_ups_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_follow_ups
    ADD CONSTRAINT conversation_follow_ups_topic_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_follow_ups
    ADD CONSTRAINT conversation_follow_ups_woken_turn_fk FOREIGN KEY (woken_turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_conversation_turn_fk FOREIGN KEY (conversation_turn_id) REFERENCES public.conversation_turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_judgment_batch_id_judgment_batches_id_fk FOREIGN KEY (judgment_batch_id) REFERENCES public.judgment_batches(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_topic_id_conversation_topics_id_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_inputs
    ADD CONSTRAINT conversation_inputs_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_batch_fk FOREIGN KEY (judgment_batch_id) REFERENCES public.judgment_batches(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_input_fk FOREIGN KEY (input_id) REFERENCES public.conversation_inputs(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_release_fk FOREIGN KEY (agent_id, release_id) REFERENCES public.agent_releases(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_judgments
    ADD CONSTRAINT conversation_judgments_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_topics
    ADD CONSTRAINT conversation_topics_channel_fk FOREIGN KEY (conversation_id, channel_team_id, channel_channel_id) REFERENCES public.conversations(id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_topics
    ADD CONSTRAINT conversation_topics_conversation_fk FOREIGN KEY (workspace_id, agent_id, conversation_id, conversation_kind) REFERENCES public.conversations(workspace_id, agent_id, id, kind);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_channel_reads
    ADD CONSTRAINT conversation_turn_channel_reads_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_permits
    ADD CONSTRAINT conversation_turn_permits_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_queue
    ADD CONSTRAINT conversation_turn_queue_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_repository_reads
    ADD CONSTRAINT conversation_turn_repository_reads_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_sessions
    ADD CONSTRAINT conversation_turn_sessions_session_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turn_sessions
    ADD CONSTRAINT conversation_turn_sessions_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turns
    ADD CONSTRAINT conversation_turns_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turns
    ADD CONSTRAINT conversation_turns_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turns
    ADD CONSTRAINT conversation_turns_release_fk FOREIGN KEY (agent_id, release_id) REFERENCES public.agent_releases(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turns
    ADD CONSTRAINT conversation_turns_slack_installation_fk FOREIGN KEY (slack_installation_id) REFERENCES public.slack_installations(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversation_turns
    ADD CONSTRAINT conversation_turns_topic_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_channel_fk FOREIGN KEY (workspace_id, team_id, channel_id) REFERENCES public.channel_contexts(workspace_id, team_id, channel_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_person_fk FOREIGN KEY (workspace_id, person_user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_records_deleted_by_fk FOREIGN KEY (workspace_id, records_deleted_by_user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.credential_bindings
    ADD CONSTRAINT credential_bindings_bound_by_users_id_fk FOREIGN KEY (bound_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.credential_bindings
    ADD CONSTRAINT credential_bindings_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.deleted_sources
    ADD CONSTRAINT deleted_sources_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.edited_sources
    ADD CONSTRAINT edited_sources_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_accesses
    ADD CONSTRAINT egress_accesses_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_accesses
    ADD CONSTRAINT egress_accesses_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_accesses
    ADD CONSTRAINT egress_accesses_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_allow_request_agents
    ADD CONSTRAINT egress_allow_request_agents_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_allow_request_agents
    ADD CONSTRAINT egress_allow_request_agents_request_id_egress_allow_requests_id FOREIGN KEY (request_id) REFERENCES public.egress_allow_requests(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_allow_requests
    ADD CONSTRAINT egress_allow_requests_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundle_entries
    ADD CONSTRAINT egress_bundle_entries_bundle_fk FOREIGN KEY (workspace_id, bundle_id) REFERENCES public.egress_bundles(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundle_places
    ADD CONSTRAINT egress_bundle_places_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundle_places
    ADD CONSTRAINT egress_bundle_places_bundle_fk FOREIGN KEY (workspace_id, bundle_id) REFERENCES public.egress_bundles(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_bundles
    ADD CONSTRAINT egress_bundles_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.egress_denials
    ADD CONSTRAINT egress_denials_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_denials
    ADD CONSTRAINT egress_denials_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_denials
    ADD CONSTRAINT egress_denials_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_requests
    ADD CONSTRAINT egress_requests_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_requests
    ADD CONSTRAINT egress_requests_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.egress_requests
    ADD CONSTRAINT egress_requests_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.executions
    ADD CONSTRAINT executions_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_attachments
    ADD CONSTRAINT extension_attachments_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_attachments
    ADD CONSTRAINT extension_attachments_bundle_id_extension_bundles_id_fk FOREIGN KEY (bundle_id) REFERENCES public.extension_bundles(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_attachments
    ADD CONSTRAINT extension_attachments_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_attachments
    ADD CONSTRAINT extension_attachments_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_bundles
    ADD CONSTRAINT extension_bundles_archived_by_users_id_fk FOREIGN KEY (archived_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_bundles
    ADD CONSTRAINT extension_bundles_registered_by_users_id_fk FOREIGN KEY (registered_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_bundles
    ADD CONSTRAINT extension_bundles_reviewed_by_users_id_fk FOREIGN KEY (reviewed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.extension_bundles
    ADD CONSTRAINT extension_bundles_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_app_manifest_states
    ADD CONSTRAINT github_app_manifest_states_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_apps
    ADD CONSTRAINT github_apps_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_links
    ADD CONSTRAINT github_installation_links_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_links
    ADD CONSTRAINT github_installation_links_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_snapshots
    ADD CONSTRAINT github_installation_snapshots_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_states
    ADD CONSTRAINT github_installation_states_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.github_installation_states
    ADD CONSTRAINT github_installation_states_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_packages_settings
    ADD CONSTRAINT github_packages_settings_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_webhook_deliveries
    ADD CONSTRAINT github_webhook_deliveries_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.github_webhook_deliveries
    ADD CONSTRAINT github_webhook_deliveries_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_webhook_mismatches
    ADD CONSTRAINT github_webhook_mismatches_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.github_workflow_dispatches
    ADD CONSTRAINT github_workflow_dispatches_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_workflow_dispatches
    ADD CONSTRAINT github_workflow_dispatches_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.github_workspace_settings
    ADD CONSTRAINT github_workspace_settings_user_link_connection_id_github_apps_i FOREIGN KEY (user_link_connection_id) REFERENCES public.github_apps(id) ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE ONLY public.github_workspace_settings
    ADD CONSTRAINT github_workspace_settings_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.grants
    ADD CONSTRAINT grants_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.handoff_messages
    ADD CONSTRAINT handoff_messages_handoff_id_agent_handoffs_id_fk FOREIGN KEY (handoff_id) REFERENCES public.agent_handoffs(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.handoff_wakes
    ADD CONSTRAINT handoff_wakes_handoff_id_agent_handoffs_id_fk FOREIGN KEY (handoff_id) REFERENCES public.agent_handoffs(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.hidden_sessions
    ADD CONSTRAINT hidden_sessions_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.inbound_events
    ADD CONSTRAINT inbound_events_resend_fk FOREIGN KEY (resend_of) REFERENCES public.inbound_events(id);--> statement-breakpoint
ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_invited_by_users_id_fk FOREIGN KEY (invited_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_batches
    ADD CONSTRAINT judgment_batches_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_batches
    ADD CONSTRAINT judgment_batches_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.judgment_batches
    ADD CONSTRAINT judgment_batches_release_fk FOREIGN KEY (agent_id, release_id) REFERENCES public.agent_releases(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_buffer_overflows
    ADD CONSTRAINT judgment_buffer_overflows_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.judgment_channel_tallies
    ADD CONSTRAINT judgment_channel_tallies_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.launch_plans
    ADD CONSTRAINT launch_plans_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.linked_accounts
    ADD CONSTRAINT linked_accounts_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.linked_accounts
    ADD CONSTRAINT linked_accounts_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.login_methods
    ADD CONSTRAINT login_methods_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.login_providers
    ADD CONSTRAINT login_providers_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.login_settings
    ADD CONSTRAINT login_settings_emergency_admin_user_id_users_id_fk FOREIGN KEY (emergency_admin_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.look_around_channels
    ADD CONSTRAINT look_around_channels_run_fk FOREIGN KEY (run_id) REFERENCES public.routine_runs(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.look_around_marks
    ADD CONSTRAINT look_around_marks_repository_id_catalog_repositories_id_fk FOREIGN KEY (repository_id) REFERENCES public.catalog_repositories(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.look_around_marks
    ADD CONSTRAINT look_around_marks_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.lost_checkpoint_notices
    ADD CONSTRAINT lost_checkpoint_notices_closed_by_users_id_fk FOREIGN KEY (closed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.mcp_account_asks
    ADD CONSTRAINT mcp_account_asks_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.mcp_account_asks
    ADD CONSTRAINT mcp_account_asks_server_id_workspace_mcp_servers_id_fk FOREIGN KEY (server_id) REFERENCES public.workspace_mcp_servers(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.mcp_account_asks
    ADD CONSTRAINT mcp_account_asks_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.member_team_members
    ADD CONSTRAINT member_team_members_added_by_users_id_fk FOREIGN KEY (added_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.member_team_members
    ADD CONSTRAINT member_team_members_member_fk FOREIGN KEY (workspace_id, user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.member_team_members
    ADD CONSTRAINT member_team_members_team_fk FOREIGN KEY (workspace_id, team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.member_teams
    ADD CONSTRAINT member_teams_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.member_teams
    ADD CONSTRAINT member_teams_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_candidate_releases
    ADD CONSTRAINT memory_candidate_releases_document_id_memory_candidates_documen FOREIGN KEY (document_id) REFERENCES public.memory_candidates(document_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_candidate_releases
    ADD CONSTRAINT memory_candidate_releases_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_candidates
    ADD CONSTRAINT memory_candidates_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.memory_documents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_candidates
    ADD CONSTRAINT memory_candidates_releaser_user_id_users_id_fk FOREIGN KEY (releaser_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_derivations
    ADD CONSTRAINT memory_derivations_derives_from_fk FOREIGN KEY (workspace_id, derives_from_id) REFERENCES public.memory_documents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_derivations
    ADD CONSTRAINT memory_derivations_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.memory_documents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_current_revision_fk FOREIGN KEY (id, current_revision) REFERENCES public.memory_revisions(document_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_session_fk FOREIGN KEY (session_id, session_owner_id, workspace_id) REFERENCES public.sessions(id, owner_id, workspace_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_subject_user_id_users_id_fk FOREIGN KEY (subject_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_documents
    ADD CONSTRAINT memory_documents_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_dropped_paths
    ADD CONSTRAINT memory_dropped_paths_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_harvest_answers
    ADD CONSTRAINT memory_harvest_answers_session_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_harvest_refusals
    ADD CONSTRAINT memory_harvest_refusals_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_harvest_refusals
    ADD CONSTRAINT memory_harvest_refusals_session_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_index_lines
    ADD CONSTRAINT memory_index_lines_document_id_memory_documents_id_fk FOREIGN KEY (document_id) REFERENCES public.memory_documents(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_mounts
    ADD CONSTRAINT memory_mounts_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_promotions
    ADD CONSTRAINT memory_promotions_adopted_by_users_id_fk FOREIGN KEY (adopted_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_promotions
    ADD CONSTRAINT memory_promotions_released_by_users_id_fk FOREIGN KEY (released_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_promotions
    ADD CONSTRAINT memory_promotions_target_document_fk FOREIGN KEY (workspace_id, target_document_id) REFERENCES public.memory_documents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_promotions
    ADD CONSTRAINT memory_promotions_target_revision_fk FOREIGN KEY (target_document_id, target_revision) REFERENCES public.memory_revisions(document_id, revision) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_revisions
    ADD CONSTRAINT memory_revisions_author_user_id_users_id_fk FOREIGN KEY (author_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_revisions
    ADD CONSTRAINT memory_revisions_document_id_memory_documents_id_fk FOREIGN KEY (document_id) REFERENCES public.memory_documents(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_revisions
    ADD CONSTRAINT memory_revisions_erased_by_users_id_fk FOREIGN KEY (erased_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_revisions
    ADD CONSTRAINT memory_revisions_reverted_to_fk FOREIGN KEY (document_id, reverted_to) REFERENCES public.memory_revisions(document_id, revision);--> statement-breakpoint
ALTER TABLE ONLY public.memory_tombstones
    ADD CONSTRAINT memory_tombstones_deleted_by_users_id_fk FOREIGN KEY (deleted_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.memory_tombstones
    ADD CONSTRAINT memory_tombstones_document_fk FOREIGN KEY (workspace_id, document_id) REFERENCES public.memory_documents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.memory_workspace_settings
    ADD CONSTRAINT memory_workspace_settings_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.mention_thread_statuses
    ADD CONSTRAINT mention_thread_statuses_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.mention_thread_statuses
    ADD CONSTRAINT mention_thread_statuses_slack_installation_fk FOREIGN KEY (slack_installation_id) REFERENCES public.slack_installations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.no_approver_notices
    ADD CONSTRAINT no_approver_notices_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.password_resets
    ADD CONSTRAINT password_resets_issued_by_users_id_fk FOREIGN KEY (issued_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.password_resets
    ADD CONSTRAINT password_resets_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.password_resets
    ADD CONSTRAINT password_resets_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.pending_requests
    ADD CONSTRAINT pending_requests_answer_receipt_id_receipts_id_fk FOREIGN KEY (answer_receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.pending_requests
    ADD CONSTRAINT pending_requests_checkpoint_ref_approval_checkpoints_manifest_r FOREIGN KEY (checkpoint_ref) REFERENCES public.approval_checkpoints(manifest_ref);--> statement-breakpoint
ALTER TABLE ONLY public.pending_requests
    ADD CONSTRAINT pending_requests_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.pending_requests
    ADD CONSTRAINT pending_requests_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.permission_grants
    ADD CONSTRAINT permission_grants_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.permission_grants
    ADD CONSTRAINT permission_grants_request_id_pending_requests_request_id_fk FOREIGN KEY (request_id) REFERENCES public.pending_requests(request_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.permission_grants
    ADD CONSTRAINT permission_grants_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.permission_grants
    ADD CONSTRAINT permission_grants_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_connections
    ADD CONSTRAINT provider_connections_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_connections
    ADD CONSTRAINT provider_connections_disabled_by_users_id_fk FOREIGN KEY (disabled_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_usage
    ADD CONSTRAINT provider_usage_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.provider_usage
    ADD CONSTRAINT provider_usage_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.pull_requests
    ADD CONSTRAINT pull_requests_push_request_id_push_requests_id_fk FOREIGN KEY (push_request_id) REFERENCES public.push_requests(id);--> statement-breakpoint
ALTER TABLE ONLY public.pull_requests
    ADD CONSTRAINT pull_requests_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.pull_requests
    ADD CONSTRAINT pull_requests_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.push_follow_ups
    ADD CONSTRAINT push_follow_ups_push_request_id_push_requests_id_fk FOREIGN KEY (push_request_id) REFERENCES public.push_requests(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.push_follow_ups
    ADD CONSTRAINT push_follow_ups_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.push_intents
    ADD CONSTRAINT push_intents_push_request_id_push_requests_id_fk FOREIGN KEY (push_request_id) REFERENCES public.push_requests(id);--> statement-breakpoint
ALTER TABLE ONLY public.push_intents
    ADD CONSTRAINT push_intents_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.push_intents
    ADD CONSTRAINT push_intents_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.push_requests
    ADD CONSTRAINT push_requests_decision_receipt_id_receipts_id_fk FOREIGN KEY (decision_receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.push_requests
    ADD CONSTRAINT push_requests_push_receipt_id_receipts_id_fk FOREIGN KEY (push_receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.push_requests
    ADD CONSTRAINT push_requests_request_receipt_id_receipts_id_fk FOREIGN KEY (request_receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.push_requests
    ADD CONSTRAINT push_requests_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.queue_messages
    ADD CONSTRAINT queue_messages_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.queue_messages
    ADD CONSTRAINT queue_messages_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.repository_configs
    ADD CONSTRAINT repository_configs_repository_id_catalog_repositories_id_fk FOREIGN KEY (repository_id) REFERENCES public.catalog_repositories(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.repository_configs
    ADD CONSTRAINT repository_configs_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.repository_docker_notices
    ADD CONSTRAINT repository_docker_notices_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.repository_docker_notices
    ADD CONSTRAINT repository_docker_notices_repository_id_catalog_repositories_id FOREIGN KEY (repository_id) REFERENCES public.catalog_repositories(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.retired_catalog_mcp_notices
    ADD CONSTRAINT retired_catalog_mcp_notices_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_routine_fk FOREIGN KEY (routine_id) REFERENCES public.routines(id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_topic_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id);--> statement-breakpoint
ALTER TABLE ONLY public.routine_proposals
    ADD CONSTRAINT routine_proposals_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.routine_runs
    ADD CONSTRAINT routine_runs_routine_id_routines_id_fk FOREIGN KEY (routine_id) REFERENCES public.routines(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.routine_runs
    ADD CONSTRAINT routine_runs_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.routines
    ADD CONSTRAINT routines_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.routines
    ADD CONSTRAINT routines_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.routines
    ADD CONSTRAINT routines_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.secret_values
    ADD CONSTRAINT secret_values_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_achievements
    ADD CONSTRAINT session_achievements_judgment_id_achievement_judgments_id_fk FOREIGN KEY (judgment_id) REFERENCES public.achievement_judgments(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_achievements
    ADD CONSTRAINT session_achievements_reviewed_by_users_id_fk FOREIGN KEY (reviewed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_achievements
    ADD CONSTRAINT session_achievements_rule_id_achievement_rules_id_fk FOREIGN KEY (rule_id) REFERENCES public.achievement_rules(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_achievements
    ADD CONSTRAINT session_achievements_session_fk FOREIGN KEY (session_id, owner_id, workspace_id) REFERENCES public.sessions(id, owner_id, workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_achievements
    ADD CONSTRAINT session_achievements_type_id_achievement_types_id_fk FOREIGN KEY (type_id) REFERENCES public.achievement_types(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_cleanups
    ADD CONSTRAINT session_cleanups_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_commit_attributions
    ADD CONSTRAINT session_commit_attributions_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.session_ending_notices
    ADD CONSTRAINT session_ending_notices_receipt_id_session_endings_receipt_id_fk FOREIGN KEY (receipt_id) REFERENCES public.session_endings(receipt_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.session_endings
    ADD CONSTRAINT session_endings_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.session_event_archives
    ADD CONSTRAINT session_event_archives_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_release_fk FOREIGN KEY (agent_id, release_id) REFERENCES public.agent_releases(agent_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_links
    ADD CONSTRAINT session_links_surface_binding_id_surface_bindings_id_fk FOREIGN KEY (surface_binding_id) REFERENCES public.surface_bindings(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_opened_files
    ADD CONSTRAINT session_opened_files_post_fk FOREIGN KEY (workspace_id, team_id, channel_id, ts) REFERENCES public.slack_post_authors(workspace_id, team_id, channel_id, ts) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.session_opened_files
    ADD CONSTRAINT session_opened_files_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_outcomes
    ADD CONSTRAINT session_outcomes_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_outcomes
    ADD CONSTRAINT session_outcomes_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_progress_notes
    ADD CONSTRAINT session_progress_notes_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_pushes
    ADD CONSTRAINT session_pushes_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_attachments
    ADD CONSTRAINT session_repository_attachments_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_attachments
    ADD CONSTRAINT session_repository_attachments_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_commands
    ADD CONSTRAINT session_repository_commands_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_commands
    ADD CONSTRAINT session_repository_commands_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_repository_pins
    ADD CONSTRAINT session_repository_pins_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_sent_files
    ADD CONSTRAINT session_sent_files_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_share_targets
    ADD CONSTRAINT session_share_targets_added_by_users_id_fk FOREIGN KEY (added_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_share_targets
    ADD CONSTRAINT session_share_targets_member_fk FOREIGN KEY (workspace_id, user_id) REFERENCES public.memberships(workspace_id, user_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_share_targets
    ADD CONSTRAINT session_share_targets_share_fk FOREIGN KEY (workspace_id, session_id) REFERENCES public.session_shares(workspace_id, session_id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.session_share_targets
    ADD CONSTRAINT session_share_targets_team_fk FOREIGN KEY (workspace_id, team_id) REFERENCES public.member_teams(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.session_shares
    ADD CONSTRAINT session_shares_session_fk FOREIGN KEY (session_id, owner_id, workspace_id) REFERENCES public.sessions(id, owner_id, workspace_id);--> statement-breakpoint
ALTER TABLE ONLY public.session_shares
    ADD CONSTRAINT session_shares_updated_by_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_stops
    ADD CONSTRAINT session_stops_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.session_title_requests
    ADD CONSTRAINT session_title_requests_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_title_requests
    ADD CONSTRAINT session_title_requests_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.session_unread_files
    ADD CONSTRAINT session_unread_files_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_agent_release_id_agent_releases_id_fk FOREIGN KEY (agent_release_id) REFERENCES public.agent_releases(id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_created_by_api_key_id_api_keys_id_fk FOREIGN KEY (created_by_api_key_id) REFERENCES public.api_keys(id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_created_by_user_id_users_id_fk FOREIGN KEY (created_by_user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_parent_conversation_id_conversations_id_fk FOREIGN KEY (parent_conversation_id) REFERENCES public.conversations(id);--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_default_installs
    ADD CONSTRAINT skill_default_installs_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_auto_approve_consented_by_users_id_fk FOREIGN KEY (auto_approve_consented_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_auto_approve_requested_by_users_id_fk FOREIGN KEY (auto_approve_requested_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_repository_source_id_skill_repositories_id_fk FOREIGN KEY (repository_source_id) REFERENCES public.skill_repositories(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_git_sources
    ADD CONSTRAINT skill_git_sources_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repositories
    ADD CONSTRAINT skill_repositories_connection_id_github_apps_id_fk FOREIGN KEY (connection_id) REFERENCES public.github_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repositories
    ADD CONSTRAINT skill_repositories_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repositories
    ADD CONSTRAINT skill_repositories_removed_by_users_id_fk FOREIGN KEY (removed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repositories
    ADD CONSTRAINT skill_repositories_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repository_skills
    ADD CONSTRAINT skill_repository_skills_acknowledged_by_users_id_fk FOREIGN KEY (acknowledged_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repository_skills
    ADD CONSTRAINT skill_repository_skills_enabled_by_users_id_fk FOREIGN KEY (enabled_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.skill_repository_skills
    ADD CONSTRAINT skill_repository_skills_skill_repository_id_skill_repositories_ FOREIGN KEY (skill_repository_id) REFERENCES public.skill_repositories(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_app_cleanups
    ADD CONSTRAINT slack_app_cleanups_slack_app_id_slack_apps_id_fk FOREIGN KEY (slack_app_id) REFERENCES public.slack_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_app_cleanups
    ADD CONSTRAINT slack_app_cleanups_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_app_questions
    ADD CONSTRAINT slack_app_questions_slack_app_id_slack_apps_id_fk FOREIGN KEY (slack_app_id) REFERENCES public.slack_apps(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_apps
    ADD CONSTRAINT slack_apps_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_apps
    ADD CONSTRAINT slack_apps_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_channel_lifecycle
    ADD CONSTRAINT slack_channel_lifecycle_installation_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_channel_member_cache
    ADD CONSTRAINT slack_channel_member_cache_installation_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_config_tokens
    ADD CONSTRAINT slack_config_tokens_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_emoji_asks
    ADD CONSTRAINT slack_emoji_asks_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_emoji_asks
    ADD CONSTRAINT slack_emoji_asks_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_finish_tells
    ADD CONSTRAINT slack_finish_tells_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_finish_tells
    ADD CONSTRAINT slack_finish_tells_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_held_files
    ADD CONSTRAINT slack_held_files_post_fk FOREIGN KEY (workspace_id, team_id, channel_id, ts) REFERENCES public.slack_post_authors(workspace_id, team_id, channel_id, ts) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_inbound_events
    ADD CONSTRAINT slack_inbound_events_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_inbound_events
    ADD CONSTRAINT slack_inbound_events_slack_app_id_slack_apps_id_fk FOREIGN KEY (slack_app_id) REFERENCES public.slack_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_inbound_events
    ADD CONSTRAINT slack_inbound_events_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_install_states
    ADD CONSTRAINT slack_install_states_slack_app_id_slack_apps_id_fk FOREIGN KEY (slack_app_id) REFERENCES public.slack_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_install_states
    ADD CONSTRAINT slack_install_states_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_installations
    ADD CONSTRAINT slack_installations_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_member_notices
    ADD CONSTRAINT slack_member_notices_installation_id_slack_installations_id_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_member_notices
    ADD CONSTRAINT slack_member_notices_slack_app_id_slack_apps_id_fk FOREIGN KEY (slack_app_id) REFERENCES public.slack_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_member_notices
    ADD CONSTRAINT slack_member_notices_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_member_notices
    ADD CONSTRAINT slack_member_notices_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_held_for_input_fk FOREIGN KEY (held_for_input_id) REFERENCES public.conversation_inputs(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_input_fk FOREIGN KEY (input_id) REFERENCES public.conversation_inputs(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox_rate_blocks
    ADD CONSTRAINT slack_outbox_rate_blocks_installation_id_slack_installations_id FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_session_link_fk FOREIGN KEY (session_link_id) REFERENCES public.session_links(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_slack_app_id_slack_apps_id_fk FOREIGN KEY (slack_app_id) REFERENCES public.slack_apps(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_outbox
    ADD CONSTRAINT slack_outbox_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_people_kinds
    ADD CONSTRAINT slack_people_kinds_installation_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_people_reads
    ADD CONSTRAINT slack_people_reads_installation_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_post_authors
    ADD CONSTRAINT slack_post_authors_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_request_marks
    ADD CONSTRAINT slack_request_marks_agent_id_agents_id_fk FOREIGN KEY (agent_id) REFERENCES public.agents(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_request_marks
    ADD CONSTRAINT slack_request_marks_installation_id_slack_installations_id_fk FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_request_marks
    ADD CONSTRAINT slack_request_marks_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_thread_bot_turns
    ADD CONSTRAINT slack_thread_bot_turns_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_thread_status
    ADD CONSTRAINT slack_thread_status_session_link_id_session_links_id_fk FOREIGN KEY (session_link_id) REFERENCES public.session_links(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.slack_uninstall_purges
    ADD CONSTRAINT slack_uninstall_purges_installation_id_slack_installations_id_f FOREIGN KEY (installation_id) REFERENCES public.slack_installations(id);--> statement-breakpoint
ALTER TABLE ONLY public.slack_uninstall_purges
    ADD CONSTRAINT slack_uninstall_purges_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.surface_bindings
    ADD CONSTRAINT surface_bindings_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.surface_bindings
    ADD CONSTRAINT surface_bindings_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.surface_bindings
    ADD CONSTRAINT surface_bindings_emergency_stopped_by_users_id_fk FOREIGN KEY (emergency_stopped_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.surface_bindings
    ADD CONSTRAINT surface_bindings_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.surface_bindings
    ADD CONSTRAINT surface_bindings_listen_changed_by_users_id_fk FOREIGN KEY (listen_changed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposal_skips
    ADD CONSTRAINT task_proposal_skips_proposal_fk FOREIGN KEY (proposal_id) REFERENCES public.task_proposals(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.task_proposal_skips
    ADD CONSTRAINT task_proposal_skips_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposal_sources
    ADD CONSTRAINT task_proposal_sources_proposal_fk FOREIGN KEY (proposal_id) REFERENCES public.task_proposals(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_conversation_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_routine_run_fk FOREIGN KEY (routine_run_id) REFERENCES public.routine_runs(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_session_fk FOREIGN KEY (started_session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_topic_fk FOREIGN KEY (topic_id) REFERENCES public.conversation_topics(id);--> statement-breakpoint
ALTER TABLE ONLY public.task_proposals
    ADD CONSTRAINT task_proposals_turn_fk FOREIGN KEY (turn_id) REFERENCES public.conversation_turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.task_thread_mirrors
    ADD CONSTRAINT task_thread_mirrors_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.thread_personal_sessions
    ADD CONSTRAINT thread_personal_sessions_agent_fk FOREIGN KEY (workspace_id, agent_id) REFERENCES public.agents(workspace_id, id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.thread_personal_sessions
    ADD CONSTRAINT thread_personal_sessions_installation_fk FOREIGN KEY (workspace_id, installation_id) REFERENCES public.slack_installations(workspace_id, id);--> statement-breakpoint
ALTER TABLE ONLY public.thread_personal_sessions
    ADD CONSTRAINT thread_personal_sessions_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.turn_continuations
    ADD CONSTRAINT turn_continuations_parked_turn_id_turns_id_fk FOREIGN KEY (parked_turn_id) REFERENCES public.turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.turn_continuations
    ADD CONSTRAINT turn_continuations_turn_id_turns_id_fk FOREIGN KEY (turn_id) REFERENCES public.turns(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.turns
    ADD CONSTRAINT turns_actor_id_users_id_fk FOREIGN KEY (actor_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.turns
    ADD CONSTRAINT turns_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.unassigned_sessions
    ADD CONSTRAINT unassigned_sessions_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.user_photos
    ADD CONSTRAINT user_photos_login_method_id_login_methods_id_fk FOREIGN KEY (login_method_id) REFERENCES public.login_methods(id);--> statement-breakpoint
ALTER TABLE ONLY public.user_photos
    ADD CONSTRAINT user_photos_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.view_marks
    ADD CONSTRAINT view_marks_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.view_marks
    ADD CONSTRAINT view_marks_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.web_sessions
    ADD CONSTRAINT web_sessions_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.worker_credentials
    ADD CONSTRAINT worker_credentials_attempt_id_attempts_id_fk FOREIGN KEY (attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.worker_launches
    ADD CONSTRAINT worker_launches_claimed_attempt_id_attempts_id_fk FOREIGN KEY (claimed_attempt_id) REFERENCES public.attempts(id);--> statement-breakpoint
ALTER TABLE ONLY public.worker_launches
    ADD CONSTRAINT worker_launches_plan_id_launch_plans_id_fk FOREIGN KEY (plan_id) REFERENCES public.launch_plans(id);--> statement-breakpoint
ALTER TABLE ONLY public.worker_launches
    ADD CONSTRAINT worker_launches_session_id_sessions_id_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id);--> statement-breakpoint
ALTER TABLE ONLY public.workspace_mcp_connections
    ADD CONSTRAINT workspace_mcp_connections_server_id_workspace_mcp_servers_id_fk FOREIGN KEY (server_id) REFERENCES public.workspace_mcp_servers(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.workspace_mcp_servers
    ADD CONSTRAINT workspace_mcp_servers_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE ONLY public.workspace_permission_policies
    ADD CONSTRAINT workspace_permission_policies_changed_by_users_id_fk FOREIGN KEY (changed_by) REFERENCES public.users(id);--> statement-breakpoint
ALTER TABLE ONLY public.workspace_permission_policies
    ADD CONSTRAINT workspace_permission_policies_workspace_id_workspaces_id_fk FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);--> statement-breakpoint
ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_primary_owner_user_id_users_id_fk FOREIGN KEY (primary_owner_user_id) REFERENCES public.users(id);--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_export_backlog(p_table_name text, p_max_rows integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_export_confirm(p_bundle text, p_proof text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_export_key_matches(p_text text, p_proof text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_export_mark() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_export_start(p_table_name text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.authz_decision_repeats_audit_export_mark() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.authz_decisions_expire(integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.installation_database_network_files() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tool_call_audits_expire(integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION werft_private.audit_export_proof(p_purpose text, p_text text) FROM PUBLIC;--> statement-breakpoint
INSERT INTO public.checkpoint_output_totals (scope, kept_bytes) VALUES ('installation', 0);--> statement-breakpoint
INSERT INTO public.login_settings (id, password_login) VALUES (true, 'on');--> statement-breakpoint
INSERT INTO public.neutral_field_progress (id, filled_through, history_through) VALUES (1, 0, 0);--> statement-breakpoint
INSERT INTO public.settings_generation (id, generation) VALUES (1, 0);--> statement-breakpoint
INSERT INTO public.storage_usage (scope, bytes) VALUES ('installation', 0);--> statement-breakpoint
INSERT INTO public.tool_call_progress (id, applied_through) VALUES (1, 0);--> statement-breakpoint
SELECT pg_catalog.setval('public.setup_link_epoch', 1, true);--> statement-breakpoint
SET LOCAL check_function_bodies = true;
