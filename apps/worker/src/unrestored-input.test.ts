import { expect, test } from "bun:test";
import { unrestoredInputLine } from "./unrestored-input.ts";

test("with no name to show, says only how many files", () => {
  expect(unrestoredInputLine({ count: 3, paths: [] })).toBe(
    "This session's workspace was restored from its last checkpoint, which does not keep the paths .gitignore leaves out. These are not on disk now and may need to be made again (for example by installing dependencies or building again): 3 files with a name that cannot be shown.",
  );
  expect(unrestoredInputLine({ count: 1, paths: [] })).toEndWith(
    ": 1 file with a name that cannot be shown.",
  );
});

test("names the paths, then how many more there were, on one line", () => {
  const line = unrestoredInputLine({
    count: 3,
    paths: ["dist/", "node_modules/"],
  });
  expect(line).toEndWith(": dist/, node_modules/ and 1 more.");
  expect(line).not.toContain("\n");
  expect(unrestoredInputLine({ count: 1, paths: [".env"] })).toEndWith(
    ": .env.",
  );
});
