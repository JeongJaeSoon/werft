-- A mark comes down only for the export: audit_export_confirm now asks for a
-- proof made with the installation's export key, which the reconciler reads
-- from a file and the migrate step puts here. The key is in a schema of its
-- own that the role the apps connect as has no USAGE on, not in public, whose
-- tables and functions the role step grants whole. No row changes.
CREATE SCHEMA "werft_private";
--> statement-breakpoint
REVOKE ALL ON SCHEMA "werft_private" FROM PUBLIC;--> statement-breakpoint
CREATE TABLE "werft_private"."audit_export_key" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "audit_export_key_single_row_check" CHECK ("id")
);
--> statement-breakpoint
CREATE TABLE "audit_export_status" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"state" text NOT NULL,
	"state_since" timestamp with time zone NOT NULL,
	"locked" boolean,
	"checked_at" timestamp with time zone NOT NULL,
	"uploaded_at" timestamp with time zone,
	CONSTRAINT "audit_export_status_single_row_check" CHECK ("audit_export_status"."id")
);
--> statement-breakpoint
-- The proof of a text for one purpose: sha256(key ':' purpose ':'
-- sha256(text)), in hex. The text is hashed first, so what follows the key is
-- of one length. Null while no key was put here.
CREATE FUNCTION "werft_private"."audit_export_proof"("p_purpose" text, "p_text" text) RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT encode(sha256(convert_to(
    k."value" || ':' || p_purpose || ':' || encode(sha256(convert_to(p_text, 'UTF8')), 'hex'),
    'UTF8')), 'hex')
  FROM "werft_private"."audit_export_key" k
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "werft_private"."audit_export_proof"(text, text) FROM PUBLIC;--> statement-breakpoint
-- Whether a proof made over any text was made with this database's key: what
-- the export asks before it uploads.
CREATE FUNCTION "audit_export_key_matches"("p_text" text, "p_proof" text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce("werft_private"."audit_export_proof"('match', p_text) = p_proof, false)
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "audit_export_key_matches"(text, text) FROM PUBLIC;--> statement-breakpoint
DROP FUNCTION "audit_export_confirm"(text, text, text, text, uuid, timestamp with time zone, timestamp with time zone, jsonb);--> statement-breakpoint
-- The one way a mark comes down while its row stays, as 0572 made it: with
-- the row of audit_export_bundles that names the object holding it, in one
-- statement, and only the marks still at the version the bundle holds. The
-- bundle comes as the text the proof was made over, so the proof covers all
-- of it. SQLSTATE WX001 when the proof is not this database's.
CREATE FUNCTION "audit_export_confirm"("p_bundle" text, "p_proof" text) RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE EXECUTE ON FUNCTION "audit_export_confirm"(text, text) FROM PUBLIC;
