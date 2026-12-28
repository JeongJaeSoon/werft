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
const BASELINE = "packages/db/migrations/20261226193415_baseline.sql";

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
  expect(naming).toEqual([BASELINE]);
  const statements = readFileSync(join(root, BASELINE), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim());
  const reading = statements.filter((statement) =>
    READERS.some((reader) => statement.includes(reader)),
  );
  expect(reading).toHaveLength(1);
  const made = reading[0] as string;
  expect(READERS.map((reader) => count(made, reader))).toEqual([2, 0, 0]);
  // Both are constants written out in a plain SQL body: no statement is
  // built from text, and the function takes nothing to build one from.
  expect(made).toStartWith(
    "CREATE FUNCTION public.installation_database_network_files() RETURNS TABLE",
  );
  expect(made).toContain("LANGUAGE sql SECURITY DEFINER");
  expect(made).toContain("SET search_path TO 'pg_catalog', 'pg_temp'");
  expect(made).toContain(
    "pg_catalog.pg_read_file('/proc/net/fib_trie', 0, 1048576)",
  );
  expect(made).toContain(
    "pg_catalog.pg_read_file('/proc/net/if_inet6', 0, 1048576, true)",
  );
  expect(made).not.toMatch(/plpgsql|\bformat\s*\(|\bEXECUTE\b/i);
  expect(
    statements.filter((statement) =>
      statement.includes("installation_database_network_files"),
    ),
  ).toEqual([
    made,
    "REVOKE ALL ON FUNCTION public.installation_database_network_files() FROM PUBLIC;",
  ]);
}, 60_000);
