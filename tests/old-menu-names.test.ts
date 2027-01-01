import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OLD_ISOLATION_NAMES,
  OLD_MENU_NAMES,
} from "../apps/web/src/test-support/old-menu-names.ts";

const root = join(import.meta.dir, "..");
// Their sections belong to released versions and name the menus of that time.
const RELEASED_UPGRADE_PAGES =
  /^apps\/docs\/content\/docs\/run-server\/self-hosting\/upgrade-(compose|kubernetes)(\.en|\.ja)?\.mdx$/;
const DEFINITIONS = [
  "apps/web/src/test-support/old-menu-names.ts",
  // What the menu search still finds a renamed screen by.
  "apps/web/src/menu/screens.ts",
];
// The only lines that may match. The test expects exactly these, so an entry
// whose line changes or moves has to be updated or removed.
const ALLOWED_LINES = [
  // Still says "작업 중" until the open pull requests that rewrite the ui
  // gallery merge.
  "packages/ui/src/__fixtures__/app-nav-examples.tsx:126",
];

// Outside the catalogs (i18n.test.ts reads those) the same names sit in
// operator logs, CLI usage, API texts, Slack notices, the status tool,
// scripts, docs, changelog fragments and comments. The words that are plain
// nouns are not read here; the names and paths are. From apps/docs only the
// published pages in content/ are read. Tests and snapshots quote old texts,
// and so do the files that define the names. The catalog files are read for
// their comments. .claude holds the verify skill an agent follows to check the
// console, so an old path there sends it to a page that is gone. Files not yet
// committed are read too, so a new changelog fragment is checked before it is
// pushed. A pull request that changes only docs, changelog fragments or .claude
// still runs this file, since docs-checks runs all of tests/.
test("no source outside the catalogs names a settings menu by its old name", () => {
  const tracked = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "apps",
      "packages",
      "scripts",
      "deploy",
      "docs",
      ".claude",
      "changelog.d",
    ],
    { cwd: root },
  )
    .stdout.toString()
    .split("\n")
    .concat("docs/openapi.json") // Git does not hold it.
    .filter(
      (path) =>
        /\.(ts|tsx|sh|md|mdx|json|ya?ml)$/.test(path) &&
        !DEFINITIONS.includes(path) &&
        !RELEASED_UPGRADE_PAGES.test(path) &&
        (!path.startsWith("apps/docs/") ||
          path.startsWith("apps/docs/content/")) &&
        !path.startsWith("packages/react/src/messages/") &&
        !/(\.test\.|__snapshots__|\.snap$|snapshot\.json$)/.test(path),
    );
  for (const path of [
    "docs/quickstart.md",
    "docs/openapi.json",
    "scripts/local.sh",
    "deploy/helm/werft/values.yaml",
    "packages/platform/src/surface/model-cut-notice.ts",
    "apps/control-host/src/api/slack-settings.ts",
    "apps/web/src/routes/workspace-github.tsx",
    "apps/web/src/i18n/runtime-packages.ts",
    ".claude/skills/verify-werft/features/web-settings.md",
    "apps/docs/content/docs/integrations/slack-use.mdx",
    "apps/docs/content/docs/integrations/slack-use.en.mdx",
    "apps/docs/content/docs/integrations/slack-use.ja.mdx",
    "changelog.d/README.md",
  ]) {
    expect(tracked).toContain(path);
  }
  const names = Object.values(OLD_MENU_NAMES).flat();
  const stale = tracked.flatMap((path) =>
    readFileSync(join(root, path), "utf8")
      .split("\n")
      .flatMap((line, at) =>
        names.some((old) => old.test(line)) ? [`${path}:${at + 1}`] : [],
      ),
  );
  expect(stale.sort()).toEqual(ALLOWED_LINES);
}, 60_000);

// The one place the test above leaves out: the session messages.
test("the session messages do not say security level", () => {
  const tracked = Bun.spawnSync(
    ["git", "ls-files", "packages/react/src/messages"],
    { cwd: root },
  )
    .stdout.toString()
    .split("\n")
    .filter((path) => path.endsWith(".ts") && !path.includes(".test."));
  expect(tracked).toContain("packages/react/src/messages/sessions.ts");
  const stale = tracked.filter((path) => {
    const text = readFileSync(join(root, path), "utf8");
    return Object.values(OLD_ISOLATION_NAMES).some((old) => old.test(text));
  });
  expect(stale).toEqual([]);
});
