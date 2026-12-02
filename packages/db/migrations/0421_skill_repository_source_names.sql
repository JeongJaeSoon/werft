-- Every repository takes a source name, as registering one does: its name,
-- or <owner>-<name> when an earlier repository of the workspace holds that.
-- Earlier first, by (created_at, id). Past both, the id's start, and a count
-- after it while another holds that, keeps it unique, which registering
-- refuses instead.
ALTER TABLE "skill_repositories" ADD COLUMN "source_name" text;--> statement-breakpoint
DO $$
DECLARE
  r record;
  candidate text;
  picked text;
  suffix text;
  n integer;
BEGIN
  FOR r IN
    SELECT "id", "workspace_id", "repository" FROM "skill_repositories"
    ORDER BY "created_at", "id"
  LOOP
    picked := NULL;
    FOREACH candidate IN ARRAY ARRAY[
      left(btrim(regexp_replace(lower(split_part(r."repository", '/', 2)), '[._-]+', '-', 'g'), '-'), 63),
      left(btrim(regexp_replace(lower(replace(r."repository", '/', '-')), '[._-]+', '-', 'g'), '-'), 63)
    ] LOOP
      IF picked IS NULL
        AND candidate ~ '^[a-z0-9][a-z0-9-]{0,62}$'
        AND NOT EXISTS (
          SELECT 1 FROM "skill_repositories"
          WHERE "workspace_id" = r."workspace_id" AND "source_name" = candidate
        )
      THEN
        picked := candidate;
      END IF;
    END LOOP;
    n := 0;
    WHILE picked IS NULL LOOP
      suffix := '-' || left(r."id"::text, 8) || CASE WHEN n = 0 THEN '' ELSE '-' || n END;
      candidate := rtrim(left(btrim(regexp_replace(lower(replace(r."repository", '/', '-')), '[._-]+', '-', 'g'), '-'), 63 - length(suffix)), '-')
        || suffix;
      IF NOT EXISTS (
        SELECT 1 FROM "skill_repositories"
        WHERE "workspace_id" = r."workspace_id" AND "source_name" = candidate
      ) THEN
        picked := candidate;
      END IF;
      n := n + 1;
    END LOOP;
    UPDATE "skill_repositories" SET "source_name" = picked WHERE "id" = r."id";
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "skill_repositories" ALTER COLUMN "source_name" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_repositories_workspace_source_name_uniq" ON "skill_repositories" USING btree ("workspace_id","source_name");--> statement-breakpoint
ALTER TABLE "skill_repositories" ADD CONSTRAINT "skill_repositories_source_name_check" CHECK ("skill_repositories"."source_name" ~ '^[a-z0-9][a-z0-9-]{0,62}$');--> statement-breakpoint
ALTER TABLE "extension_attachments" DROP CONSTRAINT "extension_attachments_name_check";--> statement-breakpoint
ALTER TABLE "extension_bundles" DROP CONSTRAINT "extension_bundles_name_check";--> statement-breakpoint
ALTER TABLE "skill_git_sources" DROP CONSTRAINT "skill_git_sources_name_check";--> statement-breakpoint
-- A registered repository's skill is renamed <source>:<name>, with its
-- versions and its pins, in the order a running host's switch takes them:
-- the source row, then its versions, then the pins. A pin a session took
-- keeps the name it took, with its bundle id and digest. Old versions keep
-- the plugin name they stored, which their next check reads them under.
UPDATE "skill_git_sources" AS s SET "name" = r."source_name" || ':' || s."name", "updated_at" = now()
FROM "skill_repositories" AS r
WHERE r."id" = s."repository_source_id";--> statement-breakpoint
UPDATE "extension_bundles" AS b SET "name" = s."name"
FROM "skill_git_sources" AS s, "skill_repositories" AS r
WHERE r."id" = s."repository_source_id"
  AND s."workspace_id" = b."workspace_id"
  AND s."name" = r."source_name" || ':' || b."name";--> statement-breakpoint
UPDATE "extension_attachments" AS a SET "name" = s."name"
FROM "skill_git_sources" AS s, "skill_repositories" AS r
WHERE r."id" = s."repository_source_id"
  AND s."workspace_id" = a."workspace_id"
  AND s."name" = r."source_name" || ':' || a."name";--> statement-breakpoint
-- Its next check reads the directory again and stages a version under the new
-- plugin name, for a manager to approve.
UPDATE "skill_repository_skills" AS k SET "passed_tree_sha" = NULL
FROM "skill_git_sources" AS s
WHERE s."repository_source_id" = k."skill_repository_id"
  AND s."path" = k."path";--> statement-breakpoint
ALTER TABLE "extension_attachments" ADD CONSTRAINT "extension_attachments_name_check" CHECK ("extension_attachments"."name" ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$');--> statement-breakpoint
ALTER TABLE "extension_bundles" ADD CONSTRAINT "extension_bundles_name_check" CHECK ("extension_bundles"."name" ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$');--> statement-breakpoint
ALTER TABLE "skill_git_sources" ADD CONSTRAINT "skill_git_sources_repository_name_check" CHECK (("skill_git_sources"."repository_source_id" IS NULL) = (strpos("skill_git_sources"."name", ':') = 0));--> statement-breakpoint
ALTER TABLE "skill_git_sources" ADD CONSTRAINT "skill_git_sources_name_check" CHECK ("skill_git_sources"."name" ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$');
