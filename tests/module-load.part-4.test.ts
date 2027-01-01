import { expect, test } from "bun:test";
import { loadFailures } from "./module-load.ts";

test("every platform, db and contracts source file of an import cycle loads as the first module of a process (part 4 of 6)", async () => {
  const { checked, failures } = await loadFailures(3);
  expect(checked).toBeGreaterThan(0);
  expect(failures).toEqual([]);
}, 240_000);
