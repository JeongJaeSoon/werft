import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

// Whether Slack guests may use agents is closed in one place
// (docs/architecture/permissions.md). The code that reads it, or the stored
// setting it holds shut, is listed here, and only a test writes it.

const root = join(import.meta.dir, "..");
const PLACE = "packages/platform/src/access-control/guest-use.ts";
const DB = "packages/db/src/access-control/workspace-settings.ts";
const ROUTES = "apps/control-host/src/api/routes/access-control";

const sources = async () => {
  const roots = ["apps", "packages", "packages/adapters"].flatMap((group) =>
    readdirSync(join(root, group)).map((name) => join(root, group, name)),
  );
  const found = await Promise.all(
    roots.map((directory) =>
      typescriptFiles(directory, (name) => !/\.test\.tsx?$/.test(name)).catch(
        () => [],
      ),
    ),
  );
  return [...new Set(found.flat())]
    .map((file) => file.slice(root.length + 1))
    .filter(
      (path) =>
        path.includes("/src/") && !/\/(testing|test-support)\//.test(path),
    )
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
};

test("guest use is closed by one literal, and product code only reads it, at the setting, its route and the signed-in answer", async () => {
  const files = await sources();
  const using = files.filter(({ text }) => /\bguestUse\b/.test(text));
  expect(using.map(({ path }) => path).sort()).toEqual(
    [
      PLACE,
      "packages/platform/src/entry/access-control.ts",
      DB,
      `${ROUTES}/auth.ts`,
      `${ROUTES}/workspaces.ts`,
    ].sort(),
  );
  const place = using.find(({ path }) => path === PLACE)?.text ?? "";
  // No environment variable or setting opens it.
  expect(place.replace(/\/\*[\s\S]*?\*\//g, "").trim()).toBe(
    "export const guestUse = { open: false };",
  );
  for (const { path, text } of using) {
    if (path === PLACE) continue;
    const uses = text.match(/\bguestUse\b(?!,| \})[^\n]*/g) ?? [];
    for (const use of uses) {
      expect(use, path).toMatch(/^guestUse\.open(?!\s*=[^=])/);
    }
  }
});

test("the stored guest setting is read in one place, whose answer the closed literal decides", async () => {
  const named = (await sources())
    .filter(({ text }) => text.includes("slack_guest_enabled"))
    .map(({ path }) => path)
    .sort();
  expect(named).toEqual(
    [
      DB,
      `${ROUTES}/auth.ts`,
      `${ROUTES}/workspaces.ts`,
      "apps/control-host/src/api/definitions/access-control/workspaces.ts",
      "apps/control-host/src/api/definitions/shared.ts",
      "packages/client/src/schema.gen.ts",
      // These define the setting and say it has no row on a screen; they
      // read no stored value.
      "apps/web/src/menu/setting-places.ts",
      "packages/contracts/src/access-control/settings.ts",
      "packages/contracts/src/shared/setting-value.ts",
      "packages/contracts/src/access-control/workspaces.ts",
    ].sort(),
  );
});
