-- migrate:no-transaction
-- The last values user variables left behind: the copies sessions took at
-- accept. The reconciler used to strip them; an installation that skipped the
-- releases that did may still hold some. Names and versions stay.
--
-- The tables, the column, its index, functions and trigger are gone from
-- schema.ts but stay in the database: the release before this one names the
-- column in its statements, and still runs while this is applied.
--
-- One session a transaction, so no row lock outlasts its own write, and a run
-- cut short keeps what it did: the next finds only the sessions left. The
-- WHERE repeats the predicate of sessions_env_start_values_idx (0271).
DO $$
DECLARE
	held uuid;
BEGIN
	FOR held IN
		SELECT "id" FROM "sessions"
		WHERE "env_start" IS NOT NULL
			AND "env_start" IS DISTINCT FROM env_start_without_values("env_start")
	LOOP
		UPDATE "sessions"
		SET "env_start" = env_start_without_values("env_start")
		WHERE "id" = held;
		COMMIT;
	END LOOP;
END
$$;
