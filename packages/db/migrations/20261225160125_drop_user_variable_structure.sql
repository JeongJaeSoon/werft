-- migrate:no-transaction
-- What user variables left in the database, retired in v0.6.13 and emptied by
-- 0658 and 0714: two tables and their sequence, the sessions column with its
-- index, two functions and a trigger. v0.6.17 was the last release to name
-- any of them.
-- contract: env_variables last used by v0.6.17
-- contract: env_variable_grants last used by v0.6.17
-- contract: sessions.env_start last used by v0.6.17
--
-- No statement says CASCADE: whatever else came to depend on one of these
-- fails the migration instead of going with it. Each may run again.
--
-- A drop waits for every lock holder of its table, and writers of "sessions",
-- "agents" and "workspaces" would queue behind it, so the wait ends and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP TRIGGER IF EXISTS "sessions_clear_env_values_trg" ON "sessions";--> statement-breakpoint
DROP FUNCTION IF EXISTS "sessions_clear_env_values"();--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "sessions_env_start_values_idx";--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN IF EXISTS "env_start";--> statement-breakpoint
DROP FUNCTION IF EXISTS "env_start_without_values"(jsonb);--> statement-breakpoint
DROP TABLE IF EXISTS "env_variable_grants";--> statement-breakpoint
DROP TABLE IF EXISTS "env_variables";--> statement-breakpoint
DROP SEQUENCE IF EXISTS "env_variable_versions_seq";--> statement-breakpoint
-- The tool calls summed per API key, which v0.6.15 was the last release to
-- write or read. The sums of the installation ('') and of each person
-- ('user:...') stay. One key's scope a transaction, so no row lock outlasts
-- its own delete, and a run cut short keeps what it did.
DO $$
DECLARE
	unread text;
BEGIN
	FOR unread IN
		SELECT DISTINCT "scope_key" FROM "tool_call_days"
		WHERE starts_with("scope_key", 'api_key:')
	LOOP
		DELETE FROM "tool_call_days" WHERE "scope_key" = unread;
		COMMIT;
	END LOOP;
END
$$;--> statement-breakpoint
RESET lock_timeout;
