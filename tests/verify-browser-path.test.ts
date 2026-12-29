import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  EGO_LITE,
  egoServerName,
  pickBrowserPath,
  // @ts-expect-error plain .mjs in scripts/verify
} from "../scripts/verify/browser-path.mjs";

test("each launch names an ego lite service of its own", async () => {
  const names = [egoServerName(), egoServerName()];
  expect(new Set(names).size).toBe(2);
  // What ego lite accepts.
  for (const name of names)
    expect(name).toMatch(/^--ego-server-name=[\w.-]{1,64}$/);
  for (const file of [
    "scripts/ui-pack-smoke.ts",
    "scripts/verify/browser.mjs",
    "scripts/verify/design-compare.mjs",
    "scripts/verify/page-shot.mjs",
    "tests/test-ops-runtime/first-owner.scene.ts",
    "tests/verify-design-compare.test.ts",
    "tests/web-e2e/harness.ts",
  ]) {
    const text = await Bun.file(join(import.meta.dir, "..", file)).text();
    expect({ file, named: text.includes("egoServerName()") }).toEqual({
      file,
      named: true,
    });
  }
});

describe("pickBrowserPath", () => {
  test("a path that was given wins, installed or not", () => {
    expect(pickBrowserPath("/opt/browser/bin/chromium", () => true)).toBe(
      "/opt/browser/bin/chromium",
    );
    expect(pickBrowserPath("/opt/browser/bin/chromium", () => false)).toBe(
      "/opt/browser/bin/chromium",
    );
  });

  test("with none given, ego lite when it is installed", () => {
    expect(
      pickBrowserPath(undefined, (path: string) => path === EGO_LITE),
    ).toBe("/Applications/ego lite.app/Contents/MacOS/ego lite");
  });

  test("with none given and no ego lite, undefined: Playwright's chromium", () => {
    expect(pickBrowserPath(undefined, () => false)).toBeUndefined();
    expect(pickBrowserPath("", () => false)).toBeUndefined();
  });
});

describe("the browser scripts name no Chrome", () => {
  const scripts = [
    "scripts/verify/browser-path.mjs",
    "scripts/verify/browser.mjs",
    "scripts/verify/page-shot.mjs",
    "scripts/ui-pack-smoke.ts",
  ];

  test.each(scripts)(
    "%s has no Chrome channel or Chrome path",
    async (file) => {
      const text = await Bun.file(join(import.meta.dir, "..", file)).text();
      expect(text).not.toMatch(/channel\s*:\s*["'`]chrome/);
      expect(text).not.toMatch(/Google Chrome|google-chrome|chrome\.exe/i);
    },
  );
});
