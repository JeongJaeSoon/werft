-- Audit rows stay in the database past their workspace's retention: the
-- retention is how far back the console shows them, not when they go. The two
-- functions that deleted them now delete nothing and return no row. They stay
-- by name for one release, since the control-host of the release before still
-- calls them while an upgrade replaces it, and are dropped in a later one.
-- Their owner, settings and grants stay as they were. The comment is the mark
-- the apps' role step reads (app-role.ts): once it is there, no release that
-- deletes egress refusals itself is migrated, and the role's DELETE on them
-- is taken back. Each statement may run again.
CREATE OR REPLACE FUNCTION "authz_decisions_expire"(integer) RETURNS SETOF uuid LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT NULL::uuid WHERE false
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "tool_call_audits_expire"(integer) RETURNS SETOF uuid LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT NULL::uuid WHERE false
$$;--> statement-breakpoint
COMMENT ON FUNCTION "authz_decisions_expire"(integer) IS 'audit rows kept: deletes nothing';--> statement-breakpoint
COMMENT ON FUNCTION "tool_call_audits_expire"(integer) IS 'audit rows kept: deletes nothing';
