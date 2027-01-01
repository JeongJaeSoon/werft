import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// An owner makes roles, and a role has its permissions itself. The groups a
// role or a person could have before are gone from the screens, the API and the
// guides; the words come back only where a line below says why.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const WORDS =
  /권한\s*그룹|역할과 그룹|permission[ -]?groups?\b|roles and groups|権限グループ|ロールとグループ/i;

/** File → why it still says it. */
const ALLOWED: Record<string, string> = {
  "CHANGELOG.md": "what a release before did",
  "changelog.d/94S-4026.md": "says what became of them",
  "docs/architecture/permissions.md": "says what became of them",
  // A release moves the notes under upgrade.d into these.
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx":
    "what the upgrade does with them",
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.en.mdx":
    "what the upgrade does with them",
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.ja.mdx":
    "what the upgrade does with them",
  "apps/docs/content/upgrade.d/94S-4026/upgrade-compose.mdx":
    "what the upgrade does with them",
  "apps/docs/content/upgrade.d/94S-4026/upgrade-compose.en.mdx":
    "what the upgrade does with them",
  "apps/docs/content/upgrade.d/94S-4026/upgrade-compose.ja.mdx":
    "what the upgrade does with them",
};

const files = () =>
  execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "*.md",
      "*.mdx",
      "apps/web/src/*.ts",
      "apps/web/src/*.tsx",
      "packages/contracts/src/*.ts",
      "packages/client/src/*.ts",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .concat("docs/openapi.json") // Git does not hold it.
    .filter((path) => path && !/\.test\.tsx?$/.test(path));

describe("a role has its permissions itself", () => {
  test("no screen, guide or API description names a group of permissions, but where it is listed", () => {
    const found = files().filter((path) => WORDS.test(read(path)));
    expect(found.filter((path) => !(path in ALLOWED))).toEqual([]);
  });

  test("the API's permission routes and the screens' words have no group", () => {
    const { paths, components } = JSON.parse(read("docs/openapi.json")) as {
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };
    const routes = Object.entries(paths).filter(([path]) =>
      /^\/v1\/(?:workspace|members\/\{[^}]+\})\/permissions/.test(path),
    );
    expect(routes.map(([path]) => path).sort()).toEqual([
      "/v1/members/{user_id}/permissions",
      "/v1/workspace/permissions",
      "/v1/workspace/permissions/export",
      "/v1/workspace/permissions/preview",
    ]);
    const schemas = Object.entries(components.schemas).filter(([name]) =>
      name.includes("Permission"),
    );
    expect(schemas.length).toBeGreaterThan(0);
    for (const [name, shape] of [...routes, ...schemas])
      expect([name, JSON.stringify(shape).match(/group/i)]).toEqual([
        name,
        null,
      ]);
    expect(read("apps/web/src/i18n/permissions.ts")).not.toMatch(
      /group|그룹|グループ/i,
    );
  });

  test("each way the words were written is seen", () => {
    for (const said of [
      "권한 그룹을 만든다",
      "**역할과 그룹**에서",
      "create a permission group and",
      "In **Roles and groups**,",
      "権限グループを作り",
      "**ロールとグループ** で",
    ])
      expect([said, WORDS.test(said)]).toEqual([said, true]);
  });
});
