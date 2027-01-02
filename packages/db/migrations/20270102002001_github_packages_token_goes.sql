-- A GitHub Packages token is registered as a secret now, and nothing reads the
-- one kept for that feature alone: its value does not stay behind. The row that
-- told of it (github_packages_settings) goes two releases on.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
DELETE FROM "secret_values" WHERE "purpose" = 'github_packages_token';
