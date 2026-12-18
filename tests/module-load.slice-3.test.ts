import { expect, test } from "bun:test";
import { loadFailures } from "./module-load.ts";

test("every platform, db and contracts source file of slice 3 loads as the first module of a process", async () => {
  const { checked, failures } = await loadFailures(2);
  expect(checked).toBeGreaterThan(0);
  expect(failures).toEqual([]);
}, 120_000);
