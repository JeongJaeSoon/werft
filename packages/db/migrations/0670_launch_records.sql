-- migrate:no-transaction
-- A launch plan that was used becomes the record of that launch: what the
-- reservation and then the worker's claim handed it, each column filled once.
-- From here the plans are audit rows too, so the audit export marks them. The
-- new columns are nullable with no default, so no row is rewritten, and an
-- image before this one never reads them. A wait on another session's lock
-- ends, and the migration is run again: every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "generation" integer;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "image" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "runtime_class_name" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "disk" text;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "extensions" jsonb;--> statement-breakpoint
ALTER TABLE "launch_plans" ADD COLUMN IF NOT EXISTS "launched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "launch_plans" DROP CONSTRAINT IF EXISTS "launch_plans_disk_check", ADD CONSTRAINT "launch_plans_disk_check" CHECK ("launch_plans"."disk" IS NULL OR "launch_plans"."disk" IN ('restored', 'fresh', 'none')) NOT VALID;--> statement-breakpoint
ALTER TABLE "launch_plans" VALIDATE CONSTRAINT "launch_plans_disk_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "launch_plans_session_launched_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "launch_plans_session_launched_idx" ON "launch_plans" USING btree ("session_id","generation") WHERE "launch_plans"."launched_at" IS NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "launch_plans_fill_once"() RETURNS trigger LANGUAGE plpgsql AS $$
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
-- audit_export_start as 0574 made it, with launch_plans among the tables.
CREATE OR REPLACE FUNCTION "audit_export_start"("p_table_name" text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '200ms' AS $$
DECLARE
  app_clock_margin CONSTANT interval := interval '5 minutes';
BEGIN
  IF p_table_name IS NULL OR p_table_name NOT IN ('receipts', 'authz_decisions', 'tool_call_audits', 'egress_denials', 'egress_accesses', 'launch_plans') THEN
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
-- audit_export_backlog as 0572 made it, with launch_plans among the tables.
-- Its rows are dated by created_at and name their workspace themselves.
CREATE OR REPLACE FUNCTION "audit_export_backlog"("p_table_name" text, "p_max_rows" integer) RETURNS TABLE("marked" integer, "done" boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  progress record;
  dated text;
  workspace text;
  page_read integer;
  page_marked integer;
  page_last uuid;
BEGIN
  IF p_table_name IS NULL OR p_table_name NOT IN ('receipts', 'authz_decisions', 'tool_call_audits', 'egress_denials', 'egress_accesses', 'launch_plans') THEN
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
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "launch_plans_audit_export_mark" AFTER INSERT OR UPDATE OR DELETE ON "launch_plans" FOR EACH ROW EXECUTE FUNCTION "audit_export_mark"();--> statement-breakpoint
RESET lock_timeout;
