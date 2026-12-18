import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  EGO_LITE,
  pickBrowserPath,
  // @ts-expect-error plain .mjs in scripts/verify
} from "../scripts/verify/browser-path.mjs";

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
