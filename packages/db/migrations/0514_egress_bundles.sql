-- Allowed addresses move into bundles: a named list of entries, opened where
-- it is placed (the whole workspace, or one agent). The old table stays for
-- this release, read by an older image only, so going back to one opens
-- nothing the new tables closed: a row an older image takes away is taken
-- from every bundle of its workspace by the trigger below. The rows move as
-- they are: an allow of every method and path, in the bundle named "default"
-- for the whole workspace or "agent:<agent id>" for one agent, each keeping
-- its id. The foreign keys lock workspaces and agents while added, and the
-- trigger locks the old table; writes to those would queue behind a wait on
-- another session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "egress_bundle_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"bundle_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text DEFAULT 'allow' NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"methods" text[],
	"path_patterns" text[] DEFAULT '{}' NOT NULL,
	"network" text,
	"source" text DEFAULT 'console' NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "egress_bundle_entries_key" UNIQUE NULLS NOT DISTINCT("bundle_id","kind","host","port","methods","path_patterns"),
	CONSTRAINT "egress_bundle_entries_value_check" CHECK ((("egress_bundle_entries"."kind" = 'allow' AND "egress_bundle_entries"."network" IS NOT NULL AND "egress_bundle_entries"."network" IN ('public', 'private')) OR ("egress_bundle_entries"."kind" = 'block' AND "egress_bundle_entries"."network" IS NULL)) AND "egress_bundle_entries"."port" BETWEEN 1 AND 65535 AND "egress_bundle_entries"."source" IN ('console', 'env_import') AND "egress_bundle_entries"."host" <> '' AND "egress_bundle_entries"."host" = lower("egress_bundle_entries"."host") AND "egress_bundle_entries"."host" !~ '[*/ ]' AND ("egress_bundle_entries"."methods" IS NULL OR (cardinality("egress_bundle_entries"."methods") > 0 AND "egress_bundle_entries"."methods" <@ ARRAY['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']::text[])) AND (cardinality("egress_bundle_entries"."path_patterns") = 0 OR '' <> ALL("egress_bundle_entries"."path_patterns")))
);
--> statement-breakpoint
CREATE TABLE "egress_bundle_places" (
	"bundle_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid,
	CONSTRAINT "egress_bundle_places_key" UNIQUE NULLS NOT DISTINCT("bundle_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "egress_bundles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"note" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "egress_bundles_name_key" UNIQUE("workspace_id","name"),
	CONSTRAINT "egress_bundles_workspace_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "egress_bundles_name_check" CHECK ("egress_bundles"."name" <> '')
);
--> statement-breakpoint
ALTER TABLE "egress_bundle_entries" ADD CONSTRAINT "egress_bundle_entries_bundle_fk" FOREIGN KEY ("workspace_id","bundle_id") REFERENCES "public"."egress_bundles"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_bundle_places" ADD CONSTRAINT "egress_bundle_places_bundle_fk" FOREIGN KEY ("workspace_id","bundle_id") REFERENCES "public"."egress_bundles"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_bundle_places" ADD CONSTRAINT "egress_bundle_places_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_bundles" ADD CONSTRAINT "egress_bundles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "egress_bundle_entries_address_idx" ON "egress_bundle_entries" USING btree ("workspace_id","host","port");--> statement-breakpoint
CREATE INDEX "egress_bundle_places_agent_idx" ON "egress_bundle_places" USING btree ("workspace_id","agent_id");--> statement-breakpoint
-- A row taken from the old table takes its host:port's allows, narrowed or
-- not, out of every bundle of the workspace, whichever place the row had:
-- the old table cannot say which bundle an entry came from. Blocks stay.
-- Nothing writes back. This release's own removal names itself first in the
-- transaction and has taken its one entry already, so another bundle's
-- entry for the address stays.
CREATE FUNCTION "egress_destination_removed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('werft.egress_delete_source', true) = 'bundle_api' THEN
    RETURN NULL;
  END IF;
  DELETE FROM "egress_bundle_entries"
  WHERE "workspace_id" = OLD."workspace_id"
    AND "host" = OLD."host"
    AND "port" = OLD."port"
    AND "kind" = 'allow';
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Before the copy: creating it waits for every write to the old table now
-- running, and a later one waits for this migration to commit.
CREATE TRIGGER "workspace_egress_destinations_removed" AFTER DELETE ON "workspace_egress_destinations" FOR EACH ROW EXECUTE FUNCTION "egress_destination_removed"();--> statement-breakpoint
INSERT INTO "egress_bundles" ("id", "workspace_id", "name")
SELECT gen_random_uuid(), s."workspace_id",
  CASE WHEN s."agent_id" IS NULL THEN 'default' ELSE 'agent:' || s."agent_id"::text END
FROM (SELECT DISTINCT "workspace_id", "agent_id" FROM "workspace_egress_destinations") AS s;--> statement-breakpoint
INSERT INTO "egress_bundle_places" ("bundle_id", "workspace_id", "agent_id")
SELECT b."id", s."workspace_id", s."agent_id"
FROM (SELECT DISTINCT "workspace_id", "agent_id" FROM "workspace_egress_destinations") AS s
JOIN "egress_bundles" b ON b."workspace_id" = s."workspace_id"
  AND b."name" = CASE WHEN s."agent_id" IS NULL THEN 'default' ELSE 'agent:' || s."agent_id"::text END;--> statement-breakpoint
INSERT INTO "egress_bundle_entries" ("id", "bundle_id", "workspace_id", "kind", "host", "port", "methods", "path_patterns", "network", "source", "created_by_user_id", "created_at")
SELECT d."id", b."id", d."workspace_id", 'allow', d."host", d."port", NULL, '{}', d."network", d."source", d."created_by_user_id", d."created_at"
FROM "workspace_egress_destinations" d
JOIN "egress_bundles" b ON b."workspace_id" = d."workspace_id"
  AND b."name" = CASE WHEN d."agent_id" IS NULL THEN 'default' ELSE 'agent:' || d."agent_id"::text END;--> statement-breakpoint
RESET lock_timeout;
