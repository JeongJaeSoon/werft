import {
  MIGRATIONS_FOLDER,
  type Migration,
  readMigrations,
} from "./migration-journal.ts";

export type MigrationEntry = Omit<Migration, "sql">;

/** Every packaged migration, in the order an empty database runs them. */
export function expectedMigrations(): MigrationEntry[] {
  return readMigrations(MIGRATIONS_FOLDER).map(({ tag, when, hash }) => ({
    tag,
    when,
    hash,
  }));
}

/** The newest packaged migration: the schema version this build expects. */
export function expectedMigrationHead(): MigrationEntry {
  const last = expectedMigrations().at(-1);
  if (!last) {
    throw new Error("No migration is packaged");
  }
  return last;
}

// Every applied migration by time; raises 42P01 on a database that has no
// journal table at all.
export const APPLIED_MIGRATIONS_SQL =
  'SELECT hash, created_at::text AS "when" FROM "drizzle"."__drizzle_migrations" ORDER BY created_at';
