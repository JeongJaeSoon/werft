import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type JournalEntry,
  MIGRATIONS_FOLDER,
  readJournal,
  stampOf,
} from "../migration-journal.ts";

/**
 * The last migration before the one that dropped the profiles and the rows
 * that named them (0270). A test of an earlier migration's backfill reads
 * the rows it counted here: 0270 empties the session tables after it.
 */
export const BEFORE_PROFILE_REMOVAL = "0269_session_caller_limit";

/**
 * The migration that dropped `agent_engine_settings` and
 * `workspace_engine_settings`. A test that reads them back migrates to just
 * before it.
 */
export const ENGINE_SETTINGS_DROP = "0357_drop_engine_settings";

/**
 * The migration that dropped `mcp_servers` and `agent_mcp_settings`. A test
 * of an earlier one that reads them back migrates to just before it.
 */
export const CATALOG_MCP_DROP = "0427_drop_catalog_mcp";

/**
 * The migration that empties every binding's stored per_step and drops the
 * column's default. A test of an earlier one that reads them migrates to just
 * before it.
 */
export const BINDING_REPORT_MODE_DEFAULT = "0395_binding_report_mode_default";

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
 * A copy of `source` that holds only the migrations `keep` accepts. The
 * caller removes it.
 */
export function migrationsWhere(
  keep: (entry: JournalEntry) => boolean,
  source = MIGRATIONS_FOLDER,
): string {
  const folder = mkdtempSync(join(tmpdir(), "migrations-where-"));
  cpSync(source, folder, { recursive: true });
  const kept = new Set<JournalEntry>();
  for (const entry of readJournal(folder)) {
    if (keep(entry)) kept.add(entry);
    else rmSync(join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(
    join(folder, "meta/_journal.json"),
    JSON.stringify({
      entries: [...kept].filter(({ tag }) => stampOf(tag) === undefined),
    }),
  );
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
