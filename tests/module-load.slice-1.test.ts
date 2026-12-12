import { expect, test } from "bun:test";
import { loadFailures, loadVerdict } from "./module-load.ts";

test("every platform, db and contracts source file of slice 1 loads as the first module of a process", async () => {
  const { checked, failures } = await loadFailures(0);
  expect(checked).toBeGreaterThan(0);
  expect(failures).toEqual([]);
}, 120_000);

// The guard above passes when it finds nothing, so it also has to fail on a
// process that loaded what the file graph does not hold.
test("the load guard fails a module the file graph misses and an entry the process did not list", () => {
  const entry = "packages/platform/src/a.ts";
  const same = "packages/platform/src/b.ts";
  const other = "packages/db/src/c.ts";
  expect(loadVerdict(entry, [entry, same], new Set([entry, same]))).toEqual([]);
  // In another package than the entry, so a check of its own package alone
  // would not see it.
  expect(
    loadVerdict(entry, [entry, same, other], new Set([entry, same])),
  ).toEqual([
    `${entry}: loads ${other}, which its file graph (.github/scripts/reach.ts) misses`,
  ]);
  expect(loadVerdict(entry, [same], new Set([entry, same]))).toEqual([
    `${entry}: not among the modules its process lists as loaded`,
  ]);
});
