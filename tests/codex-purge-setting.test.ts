import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Migration 0415 lets a Codex release or activation event be deleted only
 * under one transaction setting. The pass that set it is gone, so no app
 * code may name the setting: it is named in that migration and nowhere
 * else, and no write path can turn the deletes on.
 *
 * Read: every file git tracks or would track, but tests, fixtures and prose.
 */
const SETTING = "werft.codex_purge";
const THE_MIGRATION =
  /^packages\/db\/migrations\/\d{4}_codex_purge_deletes\.sql$/;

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

test("the Codex purge setting is named in its migration and nowhere in app code", () => {
  const paths = listed();
  // The control: the list is the repository, not an empty answer.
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
    if (text.includes(SETTING)) naming.push(path);
  }
  expect(naming.filter((path) => !THE_MIGRATION.test(path))).toEqual([]);
  expect(naming.filter((path) => THE_MIGRATION.test(path))).toHaveLength(1);
}, 60_000);
