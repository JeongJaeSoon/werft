import { expect, test } from "bun:test";
import { unrestoredInputLine } from "./unrestored-input.ts";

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
