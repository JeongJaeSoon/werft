import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * PostgreSQL's functions that read the database server's own files are
 * called from one place: the function a migration makes for the two procfs
 * files that list the server's addresses. No app code names one, in a
 * statement or anywhere else, so nothing a request carries can reach a path
 * on the server; an app that needs those addresses calls that function.
 *
 * Read: every file git tracks or would track, but tests, fixtures and
 * prose (they may name the functions to say so, as this file does).
 */
const READERS = ["pg_read_file", "pg_read_binary_file", "pg_ls_dir"] as const;
const THE_MIGRATION =
  /^packages\/db\/migrations\/\d{4}_installation_database_network_files\.sql$/;

const root = join(import.meta.dir, "..");

function isRead(path: string): boolean {
  return (
    !/(^|\/)(tests?|__tests__|__fixtures__|testing|testkit|changelog\.d)\//.test(
      path,
    ) &&
    !/\.(test|integration\.test|e2e|conformance)\.[cm]?[jt]sx?$/.test(path) &&
    !/\.(md|mdx)$/.test(path)
  );
}

function listed(): string[] {
  const run = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root },
  );
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().split("\0").filter(Boolean);
}

const count = (text: string, word: string) => text.split(word).length - 1;

test("a function that reads the database server's files is named in the one migration that wraps it, and nowhere in app code", () => {
  const paths = listed();
  // The control: the list is the repository, not an empty answer.
  expect(paths).toContain("apps/control-host/src/api/server.ts");
  expect(paths.length).toBeGreaterThan(1000);
  const naming: string[] = [];
  for (const path of paths.filter(isRead)) {
    let text: string;
    try {
      text = readFileSync(join(root, path), "latin1");
    } catch {
      // Listed and gone from the tree: a deletion not yet staged.
      continue;
    }
    if (READERS.some((reader) => text.includes(reader))) naming.push(path);
  }
  expect(naming.filter((path) => !THE_MIGRATION.test(path))).toEqual([]);
  expect(naming.filter((path) => THE_MIGRATION.test(path))).toHaveLength(1);
  const migration = readFileSync(join(root, naming[0] as string), "utf8");
  expect(READERS.map((reader) => count(migration, reader))).toEqual([2, 0, 0]);
  // Both are constants written out in a plain SQL body: no statement is
  // built from text, and the function takes nothing to build one from.
  expect(migration).toContain(
    'CREATE OR REPLACE FUNCTION "installation_database_network_files"() RETURNS TABLE',
  );
  expect(migration).toContain("LANGUAGE sql");
  expect(migration).toContain("SECURITY DEFINER");
  expect(migration).toContain("SET search_path = pg_catalog, pg_temp");
  expect(migration).toContain(
    "pg_catalog.pg_read_file('/proc/net/fib_trie', 0, 1048576)",
  );
  expect(migration).toContain(
    "pg_catalog.pg_read_file('/proc/net/if_inet6', 0, 1048576, true)",
  );
  expect(migration).toContain(
    'REVOKE EXECUTE ON FUNCTION "installation_database_network_files"() FROM PUBLIC;',
  );
  expect(migration).not.toMatch(/plpgsql|\bformat\s*\(|\bEXECUTE\s+(?!ON\b)/i);
}, 60_000);
