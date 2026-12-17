-- migrate:no-transaction
-- Each statement commits on its own and may run again. In one transaction
-- the five CREATE TRIGGERs would hold their locks on receipts,
-- authz_decisions, tool_call_audits, egress_denials and egress_accesses
-- together, and live writes take those tables in both orders, so they could
-- deadlock with it. Here no statement contends for more than one live table,
-- and a wait on another session's lock ends rather than queue that table's
-- writers behind it; the migration is then run again.
--
-- Every audit row is to be copied to the bucket once an owner turns the
-- export on. From then a row is marked in the transaction that writes it, so
-- a row that commits late is not passed over, and marked again with a larger
-- version each time it changes. Until then the triggers write nothing.
-- Nothing here uploads: the marks wait for the export.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "public"."audit_export_version_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_export_backfills" (
	"table_name" text PRIMARY KEY NOT NULL,
	"through_at" timestamp with time zone NOT NULL,
	"after_id" uuid,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_export_bundles" (
	"object_key" text PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"sha256" text NOT NULL,
	"table_name" text NOT NULL,
	"workspace_id" uuid,
	"row_count" integer NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_export_bundles_rows_check" CHECK ("audit_export_bundles"."row_count" > 0 AND "audit_export_bundles"."first_at" <= "audit_export_bundles"."last_at")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_export_marks" (
	"table_name" text NOT NULL,
	"row_id" uuid NOT NULL,
	"workspace_id" uuid,
	"version" bigint NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_export_marks_table_name_row_id_pk" PRIMARY KEY("table_name","row_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_export_start" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "audit_export_start_single_row_check" CHECK ("audit_export_start"."id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_export_bundles_table_idx" ON "audit_export_bundles" USING btree ("table_name","workspace_id","first_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_export_marks_oldest_idx" ON "audit_export_marks" USING btree ("table_name","marked_at");--> statement-breakpoint
-- The mark of the row a trigger fired for, once the export has started; before
-- that, nothing, so an installation that never turns it on writes no more
-- than it did. SECURITY DEFINER: the mark is written by the owner's right, as
-- the role the apps connect as may not change or delete one. search_path is
-- pinned and every object is named with its schema, so nothing in a caller's
-- schema is read in its place. A row's workspace is its own column, but for
-- a receipt, whose owner_id holds it as text (left null when that is no uuid,
-- rather than fail the write), and for an egress denial, which has it from
-- its session. A deleted row takes its mark with it: a mark without a row
-- would be counted as waiting for good.
CREATE OR REPLACE FUNCTION "audit_export_mark"() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "audit_export_mark"() FROM PUBLIC;--> statement-breakpoint
-- Starts the export for one audited table, and for the installation with the
-- first. The table's rows its trigger did not mark, as it saw no start, are
-- left to the backlog, which reads them up to through_at. The SHARE lock
-- waits for every write of the table under way, and holds new ones back until
-- this commits, so each of those rows has committed by through_at and every
-- row written after is marked. The caller starts all five tables in one
-- transaction, in one fixed order, so a start cut off part way leaves none
-- started. Writers queue behind the lock, so its wait is short; one that runs
-- out rolls the whole start back, and it is made again from the first table.
-- Live writes take these tables in other orders too. The wait is kept well
-- under deadlock_timeout (1s by default), so in a cycle with such a write the
-- start gives up before the write's own deadlock check runs, whichever of the
-- two began waiting first, and the write goes on. A table already started is
-- left as it is. SECURITY
-- DEFINER: the role the apps connect as may not lock an audit table, nor
-- write the start.
CREATE OR REPLACE FUNCTION "audit_export_start"("p_table_name" text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '200ms' AS $$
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
    VALUES (p_table_name, clock_timestamp())
    ON CONFLICT ("table_name") DO NOTHING;
END
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "audit_export_start"(text) FROM PUBLIC;--> statement-breakpoint
-- Marks the next rows of a table from before its start, in id order from
-- where the last call stopped, with the workspace its trigger gives, and
-- moves the table's progress on. The rows of a call that finds another at
-- work, or the table not started, are left. SECURITY DEFINER: the role the
-- apps connect as may not write the progress, as a row moved past by hand
-- would never be exported.
CREATE OR REPLACE FUNCTION "audit_export_backlog"("p_table_name" text, "p_max_rows" integer) RETURNS TABLE("marked" integer, "done" boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  progress record;
  dated text;
  workspace text;
  page_read integer;
  page_marked integer;
  page_last uuid;
BEGIN
  IF p_table_name IS NULL OR p_table_name NOT IN ('receipts', 'authz_decisions', 'tool_call_audits', 'egress_denials', 'egress_accesses') THEN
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
REVOKE EXECUTE ON FUNCTION "audit_export_backlog"(text, integer) FROM PUBLIC;--> statement-breakpoint
-- The one way a mark comes down while its row stays: with the row of
-- audit_export_bundles that names the object holding it. Both are written by
-- one statement, so no mark goes without that record, and only the marks
-- still at the version the bundle holds go: a row that changed since keeps
-- its mark and is exported again. The number of marks taken down; null, with
-- nothing changed, when the object is already recorded. SECURITY DEFINER,
-- for the same reason as above. PUBLIC may not run it: only its owner, the
-- role migrations run as, and whoever that role grants it to.
CREATE OR REPLACE FUNCTION "audit_export_confirm"("p_object_key" text, "p_version_id" text, "p_sha256" text, "p_table_name" text, "p_workspace_id" uuid, "p_first_at" timestamp with time zone, "p_last_at" timestamp with time zone, "p_rows" jsonb) RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH bundle AS (
    INSERT INTO "public"."audit_export_bundles" ("object_key", "version_id", "sha256", "table_name", "workspace_id", "row_count", "first_at", "last_at")
    VALUES (p_object_key, p_version_id, p_sha256, p_table_name, p_workspace_id, jsonb_array_length(p_rows), p_first_at, p_last_at)
    ON CONFLICT ("object_key") DO NOTHING
    RETURNING "table_name"
  ), cleared AS (
    DELETE FROM "public"."audit_export_marks" m
    USING bundle b, jsonb_to_recordset(p_rows) AS r("id" uuid, "version" bigint)
    WHERE m."table_name" = b."table_name" AND m."row_id" = r."id" AND m."version" = r."version"
    RETURNING 1
  )
  SELECT CASE WHEN EXISTS (SELECT 1 FROM bundle) THEN (SELECT count(*)::int FROM cleared) END
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "audit_export_confirm"(text, text, text, text, uuid, timestamp with time zone, timestamp with time zone, jsonb) FROM PUBLIC;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "receipts_audit_export_mark" AFTER INSERT OR UPDATE OR DELETE ON "receipts" FOR EACH ROW EXECUTE FUNCTION "audit_export_mark"();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "authz_decisions_audit_export_mark" AFTER INSERT OR UPDATE OR DELETE ON "authz_decisions" FOR EACH ROW EXECUTE FUNCTION "audit_export_mark"();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "tool_call_audits_audit_export_mark" AFTER INSERT OR UPDATE OR DELETE ON "tool_call_audits" FOR EACH ROW EXECUTE FUNCTION "audit_export_mark"();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "egress_denials_audit_export_mark" AFTER INSERT OR UPDATE OR DELETE ON "egress_denials" FOR EACH ROW EXECUTE FUNCTION "audit_export_mark"();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "egress_accesses_audit_export_mark" AFTER INSERT OR UPDATE OR DELETE ON "egress_accesses" FOR EACH ROW EXECUTE FUNCTION "audit_export_mark"();--> statement-breakpoint
RESET lock_timeout;
