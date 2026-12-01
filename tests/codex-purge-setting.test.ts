import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The setting under which the release and activation event triggers let a
 * Codex row be deleted is set in one place: the purge pass. It is named in
 * the migration that reads it and in the pass's one constant, and nowhere
 * else in app code, so no other write path can turn the deletes on.
 *
 * Read: every file git tracks or would track, but tests, fixtures and prose.
 */
const SETTING = "werft.codex_purge";
const CONSTANT = "CODEX_PURGE_SETTING";
const THE_MIGRATION =
  /^packages\/db\/migrations\/\d{4}_codex_purge_deletes\.sql$/;
const THE_PASS = "packages/db/src/sessions/codex-purge.ts";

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

test("the Codex purge setting is named in its migration and the pass's one constant, and nowhere else in app code", () => {
  const paths = listed();
  // The control: the list is the repository, not an empty answer.
  expect(paths).toContain(THE_PASS);
  expect(paths.length).toBeGreaterThan(1000);
  const naming: string[] = [];
  const usingConstant: string[] = [];
  for (const path of paths.filter(isRead)) {
    let text: string;
    try {
      text = readFileSync(join(root, path), "latin1");
    } catch {
      // Listed and gone from the tree: a deletion not yet staged.
      continue;
    }
    if (text.includes(SETTING)) naming.push(path);
    if (text.includes(CONSTANT)) usingConstant.push(path);
  }
  expect(
    naming.filter((path) => path !== THE_PASS && !THE_MIGRATION.test(path)),
  ).toEqual([]);
  expect(naming.filter((path) => THE_MIGRATION.test(path))).toHaveLength(1);
  expect(usingConstant).toEqual([THE_PASS]);
  const pass = readFileSync(join(root, THE_PASS), "utf8");
  expect(count(pass, SETTING)).toBe(1);
  expect(pass).toContain(`export const ${CONSTANT} = "${SETTING}";`);
  // Set for the pass's own transaction only, never for the session.
  expect(count(pass, "set_config(")).toBe(1);
  expect(pass).toContain(`set_config(\${${CONSTANT}}, 'on', true)`);
  expect(pass).not.toMatch(/\bSET\s+(SESSION\s+)?werft\./i);
}, 60_000);
