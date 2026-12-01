-- extension_bundles before extension_attachments, the order a running host's
-- attach takes them in, so an upgrade beside one waits instead of deadlocking.
ALTER TABLE "extension_bundles" ADD COLUMN "gate" jsonb;--> statement-breakpoint
ALTER TABLE "extension_bundles" ADD COLUMN "gate_auto_approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- No GitHub version has a gate's record yet, so none is one a manager approved
-- over it. A registered repository's current version is marked and stays
-- current; one not current never becomes current again with no person behind
-- it: a host from before this release that tries fails the check below. A
-- GitHub path skill keeps its rules, so every version approved with no person
-- is marked there, current or not.
UPDATE "extension_bundles" AS b SET "gate_auto_approved" = true
WHERE b."git" IS NOT NULL AND b."review" = 'approved'
  AND (b."current" OR (b."reviewed_by" IS NULL AND NOT EXISTS (
    SELECT 1 FROM "skill_git_sources" AS s
    WHERE s."workspace_id" = b."workspace_id"
      AND s."name" = b."name"
      AND s."repository_source_id" IS NOT NULL
  )));--> statement-breakpoint
ALTER TABLE "extension_attachments" ADD COLUMN "pinned_before_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- A registered repository's skill pinned to an approved version keeps that pin
-- in use. Only the pins there are now: one written later, or this one
-- replaced, carries no mark.
UPDATE "extension_attachments" AS a SET "pinned_before_approval" = true
FROM "extension_bundles" AS b, "skill_git_sources" AS s
WHERE a."bundle_id" = b."id"
  AND NOT a."follows"
  AND a."mode" <> 'forbidden'
  AND b."review" = 'approved'
  AND b."git" IS NOT NULL
  AND s."workspace_id" = b."workspace_id"
  AND s."name" = b."name"
  AND s."repository_source_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "extension_bundles" ADD CONSTRAINT "extension_bundles_git_approval_check" CHECK (NOT "extension_bundles"."current" OR "extension_bundles"."git" IS NULL OR "extension_bundles"."reviewed_by" IS NOT NULL OR "extension_bundles"."gate_auto_approved");