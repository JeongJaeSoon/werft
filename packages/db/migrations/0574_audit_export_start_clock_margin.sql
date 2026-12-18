-- audit_export_start as 0572 made it, but for how far the backlog reads.
-- Some audited rows are dated by the app's clock (tool_call_audits.at), not
-- the database's, and one written just before the start by an app whose
-- clock runs ahead is dated past the moment the table started: its trigger
-- saw no start, so only the backlog could mark it, and the backlog stopped
-- short of it. The backlog now reads app_clock_margin further. A row written
-- after the start that it reaches is marked already and keeps its mark; one
-- whose mark came down in between goes out again at a larger version, which
-- a reader takes as the row as it is now.
CREATE OR REPLACE FUNCTION "audit_export_start"("p_table_name" text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '200ms' AS $$
DECLARE
  app_clock_margin CONSTANT interval := interval '5 minutes';
BEGIN
  IF p_table_name IS NULL OR p_table_name NOT IN ('receipts', 'authz_decisions', 'tool_call_audits', 'egress_denials', 'egress_accesses') THEN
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
$$;
