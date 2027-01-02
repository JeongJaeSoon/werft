-- A repository with a credential of its own keeps GitHub's number of it beside
-- the console App's row of the same repository, so a number is unique among the
-- console App's rows alone.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_repositories_app_github_id_key" ON "catalog_repositories" USING btree ("github_repository_id") WHERE "catalog_repositories"."removed_at" IS NULL AND "catalog_repositories"."auth_kind" = 'github_app';--> statement-breakpoint
DROP INDEX "catalog_repositories_github_id_key";
