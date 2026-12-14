-- What a repository's git host was judged as: private for one the operator's
-- private allowlist names, carried once at start, or null, which each grant
-- judges under the public rules for a proxy that keeps to the marks and the
-- proxy's own lists decide for any other. Expand only: an image from before
-- neither reads nor writes the column, and a row it inserts holds null. The
-- CHECK reads a column just added, null on every row. Both statements lock the
-- table while added; writes to it would queue behind a wait on another
-- session's lock, so the wait ends, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "catalog_repositories" ADD COLUMN "network" text;--> statement-breakpoint
ALTER TABLE "catalog_repositories" ADD CONSTRAINT "catalog_repositories_network_check" CHECK ("catalog_repositories"."network" IN ('public', 'private'));--> statement-breakpoint
RESET lock_timeout;