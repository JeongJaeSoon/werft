-- The one way an app deletes an audit row: the rows of a table that are past
-- their workspace's audit retention, oldest first, at most as many as the
-- argument, returned by id. The role a Compose installation's apps connect
-- as holds no DELETE on these tables once these functions exist, so a
-- statement that reaches the database through an app cannot remove the
-- record of what it did.
--
-- SECURITY DEFINER: the rows are deleted by the owner's right, not the
-- caller's. The only argument is the batch size: no table, no time. The
-- floor of 30 days and the default of 90 are written here, where a caller
-- cannot lower them (AUDIT_RETENTION_MIN_DAYS and AUDIT_RETENTION_DEFAULT_DAYS
-- in the contracts package must say the same; a test holds them together).
-- A workspace setting below the floor keeps 30 days. search_path is pinned
-- and every table is named with its schema, so nothing in a caller's schema
-- is read in its place. STRICT: a null batch size deletes nothing rather
-- than everything. PUBLIC may not run them: only their owner, the role
-- migrations run as, and whoever that role grants them to.
--
-- An image from before never calls them and deletes the rows itself, which
-- the apps' role may still do until these exist. Each statement may run
-- again.
CREATE OR REPLACE FUNCTION "authz_decisions_expire"(integer) RETURNS SETOF uuid LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM "public"."authz_decisions" WHERE "id" IN (
    SELECT d."id" FROM "public"."authz_decisions" d
    LEFT JOIN "public"."workspaces" w ON w."id" = d."workspace_id"
    WHERE d."at" < statement_timestamp() - make_interval(days => 30)
      AND d."at" < statement_timestamp() - make_interval(days => greatest(
        30,
        coalesce(
          CASE WHEN jsonb_typeof(w."settings" -> 'audit_retention_days') = 'number'
            THEN floor((w."settings" ->> 'audit_retention_days')::numeric)::int END,
          90
        )
      ))
    ORDER BY d."at"
    LIMIT $1
    FOR UPDATE OF d SKIP LOCKED
  ) RETURNING "id"
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "authz_decisions_expire"(integer) FROM PUBLIC;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "tool_call_audits_expire"(integer) RETURNS SETOF uuid LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM "public"."tool_call_audits" WHERE "id" IN (
    SELECT d."id" FROM "public"."tool_call_audits" d
    LEFT JOIN "public"."workspaces" w ON w."id" = d."workspace_id"
    WHERE d."at" < statement_timestamp() - make_interval(days => 30)
      AND d."at" < statement_timestamp() - make_interval(days => greatest(
        30,
        coalesce(
          CASE WHEN jsonb_typeof(w."settings" -> 'audit_retention_days') = 'number'
            THEN floor((w."settings" ->> 'audit_retention_days')::numeric)::int END,
          90
        )
      ))
    ORDER BY d."at"
    LIMIT $1
    FOR UPDATE OF d SKIP LOCKED
  ) RETURNING "id"
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "tool_call_audits_expire"(integer) FROM PUBLIC;
