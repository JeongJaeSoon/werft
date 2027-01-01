import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { valueSpecs } from "../.github/scripts/reach.ts";
import {
  filesInCycles,
  loadFailures,
  loadSpecs,
  loadVerdict,
  PARTS,
  source,
  sourceFiles,
} from "./module-load.ts";

test("every platform, db and contracts source file of an import cycle loads as the first module of a process (part 1 of 6)", async () => {
  const { checked, failures } = await loadFailures(0);
  expect(checked).toBeGreaterThan(0);
  expect(failures).toEqual([]);
}, 240_000);

test("every part of the entry files has its test file", () => {
  const missing = Array.from({ length: PARTS - 1 }, (_, index) =>
    join(import.meta.dir, `module-load.part-${index + 2}.test.ts`),
  ).filter((path) => !existsSync(path));
  expect(missing).toEqual([]);
});

test("the file graph follows every import Bun loads with a platform, db or contracts source file", async () => {
  const missed = (await sourceFiles()).flatMap((file) => {
    const followed = new Set(valueSpecs(file, source(file)));
    return loadSpecs(file)
      .filter((spec) => !followed.has(spec))
      .map((spec) => `${file}: ${spec}`);
  });
  expect(missed).toEqual([]);
});

// The guards above pass when they find nothing, so they also have to see a
// cycle, and to fail on a process that loaded what the file graph does not
// hold.
test("a file is in a cycle when it imports itself through others", () => {
  const graph: Record<string, string[]> = {
    entry: ["a", "leaf"],
    a: ["b", "leaf"],
    b: ["c"],
    c: ["a", "other"],
    leaf: [],
    other: ["leaf", "pair"],
    pair: ["other"],
  };
  expect(
    filesInCycles(Object.keys(graph), (file) => graph[file] ?? []).sort(),
  ).toEqual(["a", "b", "c", "other", "pair"]);
});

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
