-- Skills registered on their own from a GitHub path are gone; a skill from
-- GitHub now comes only from a registered skill repository.
-- Their attachments go, at every scope and mode. Their versions are archived,
-- rows and objects kept: a session that pinned one goes on with it, while
-- nothing attaches it again. Their source rows go last, and a host from
-- before that registers one by path fails on NOT NULL. Receipts stay.
DELETE FROM "extension_attachments" a
USING "skill_git_sources" s
WHERE s."repository_source_id" IS NULL
  AND a."workspace_id" = s."workspace_id"
  AND a."name" = s."name";--> statement-breakpoint
UPDATE "extension_bundles" b
SET "current" = false,
  "archived_at" = coalesce(b."archived_at", now()),
  "archived_by" = coalesce(b."archived_by", s."created_by")
FROM "skill_git_sources" s
WHERE s."repository_source_id" IS NULL
  AND b."workspace_id" = s."workspace_id"
  AND b."name" = s."name";--> statement-breakpoint
DELETE FROM "skill_git_sources" WHERE "repository_source_id" IS NULL;--> statement-breakpoint
ALTER TABLE "skill_git_sources" ALTER COLUMN "repository_source_id" SET NOT NULL;
