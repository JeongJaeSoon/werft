import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fakeServerFiles } from "./fake-servers.baseline.ts";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

/** Test files outside packages/testkit that call `Bun.serve(`. */
async function testFilesServing(): Promise<string[]> {
  const found: string[] = [];
  for (const top of ["apps", "packages", "scripts", "tests"]) {
    const files = await typescriptFiles(join(root, top), (name) =>
      /\.test\.tsx?$/.test(name),
    );
    for (const file of files) {
      const path = relative(root, file).split(sep).join("/");
      // This file names the call it looks for.
      if (path.startsWith("packages/testkit/") || file === import.meta.path)
        continue;
      if ((await readFile(file, "utf8")).includes("Bun.serve("))
        found.push(path);
    }
  }
  return found.sort();
}

test("no test file outside testkit starts a new Bun.serve fake", async () => {
  const listed = new Set(fakeServerFiles);
  const now = await testFilesServing();
  expect(
    now.filter((path) => !listed.has(path)),
    "put the HTTP fake in packages/testkit/src/fakes/ and import it",
  ).toEqual([]);
  expect(
    fakeServerFiles.filter((path) => !now.includes(path)),
    "delete these entries from tests/fake-servers.baseline.ts",
  ).toEqual([]);
});
