ALTER TABLE "extension_attachments" ADD COLUMN "pinned_before_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "extension_bundles" ADD COLUMN "gate" jsonb;--> statement-breakpoint
ALTER TABLE "extension_bundles" ADD COLUMN "gate_auto_approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Every GitHub version approved with no person behind it so far is one a gate
-- approved alone. Marked, it may stay the current version; a host from before
-- this release that approves another that way fails the check below.
UPDATE "extension_bundles" SET "gate_auto_approved" = true
WHERE "git" IS NOT NULL AND "review" = 'approved' AND "reviewed_by" IS NULL;--> statement-breakpoint
-- A registered repository's skill pinned to such a version keeps that pin in
-- use. Only the pins there are now: one written later, or this one replaced,
-- carries no mark.
UPDATE "extension_attachments" AS a SET "pinned_before_approval" = true
FROM "extension_bundles" AS b, "skill_git_sources" AS s
WHERE a."bundle_id" = b."id"
  AND NOT a."follows"
  AND a."mode" <> 'forbidden'
  AND b."gate_auto_approved"
  AND s."workspace_id" = b."workspace_id"
  AND s."name" = b."name"
  AND s."repository_source_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "extension_bundles" ADD CONSTRAINT "extension_bundles_git_approval_check" CHECK ("extension_bundles"."review" <> 'approved' OR "extension_bundles"."git" IS NULL OR "extension_bundles"."reviewed_by" IS NOT NULL OR "extension_bundles"."gate_auto_approved");