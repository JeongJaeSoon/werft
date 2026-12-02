import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";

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

/**
 * A copy of the migrations folder whose journal ends at `lastTag` (or just
 * before it, with `exclusive`). The caller removes it.
 */
export function migrationsThrough(
  lastTag: string,
  options: { exclusive?: boolean } = {},
): string {
  const folder = mkdtempSync(join(tmpdir(), "migrations-through-"));
  cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = join(folder, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { tag: string }[];
  };
  const at = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (at === -1) throw new Error(`no migration ${lastTag}`);
  journal.entries = journal.entries.slice(
    0,
    options.exclusive === true ? at : at + 1,
  );
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
}
