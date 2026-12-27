import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type JournalEntry,
  MIGRATIONS_FOLDER,
  readJournal,
} from "../migration-journal.ts";

/** Adds a migration to a copy of the migrations folder and returns its name. */
export function addMigration(
  folder: string,
  name: string,
  sql: string,
  time = "20990101000000",
): string {
  const tag = `${time}_${name}`;
  writeFileSync(join(folder, `${tag}.sql`), sql);
  return tag;
}

/**
 * A copy of the migrations folder that holds only the migrations `keep`
 * accepts. The caller removes it.
 */
export function migrationsWhere(
  keep: (entry: JournalEntry) => boolean,
): string {
  const folder = mkdtempSync(join(tmpdir(), "migrations-where-"));
  cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
  for (const entry of readJournal(folder)) {
    if (!keep(entry)) rmSync(join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

/**
 * A copy of the migrations folder that ends at `lastTag` (or just before it,
 * with `exclusive`). The caller removes it.
 */
export function migrationsThrough(
  lastTag: string,
  options: { exclusive?: boolean } = {},
): string {
  const last = readJournal(MIGRATIONS_FOLDER).find(
    ({ tag }) => tag === lastTag,
  );
  if (!last) throw new Error(`no migration ${lastTag}`);
  return migrationsWhere(({ idx }) =>
    options.exclusive === true ? idx < last.idx : idx <= last.idx,
  );
}
