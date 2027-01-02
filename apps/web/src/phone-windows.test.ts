import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

/*
 * packages/ui's README says how a window opens on a phone. The two parts that
 * draw one keep that rule, and tests/web-e2e/phone.web.ts opens windows and
 * measures where they stand.
 */

const ROOT = new URL("../../..", import.meta.url).pathname;
const SOURCES = ["apps/web/src", "packages/react/src", "packages/ui/src"];

/** The two parts that draw a window; nothing else may. */
const PARTS = [
  "packages/ui/src/primitives/dialog.tsx",
  "packages/ui/src/primitives/sheet.tsx",
];

const files = new Map<string, string>();
for (const source of SOURCES)
  for (const path of new Glob(`${source}/**/*.{ts,tsx}`).scanSync(ROOT))
    if (!/\.test\.tsx?$|__fixtures__|test-support/.test(path))
      files.set(path, await Bun.file(`${ROOT}${path}`).text());

describe("the console's windows on a phone", () => {
  test("only the two shared parts draw one", () => {
    const own = [...files].flatMap(([path, text]) =>
      !PARTS.includes(path) &&
      /@radix-ui\/react-(?:alert-)?dialog"|<dialog\b|aria-modal=/.test(text)
        ? [path]
        : [],
    );
    expect(own).toEqual([]);
  });
});
