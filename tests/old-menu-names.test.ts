import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OLD_ISOLATION_NAMES,
  OLD_MENU_NAMES,
} from "../apps/web/src/test-support/old-menu-names.ts";

const root = join(import.meta.dir, "..");
const DEFINITIONS = "apps/web/src/test-support/old-menu-names.ts";
const DEFERRED_LINE = "packages/ui/src/__fixtures__/app-nav-examples.tsx:156";

// Outside the catalogs (i18n.test.ts reads those) the same names sit in
// operator logs, CLI usage, API texts, Slack notices, the status tool,
// scripts, docs and comments. The words that are plain nouns are not read
// here; the names and paths are. apps/docs keeps its own page titles ("Model
// connections", the Integrations group) and is not read; tests and snapshots
// quote old texts, and so does the file that defines the names. The catalog
// files are read for their comments. .claude holds the verify skill an agent
// follows to check the console, so an old path there sends it to a page that
// is gone. A pull request that changes only docs or .claude still runs this
// file, since docs-checks runs all of tests/.
test("no source outside the catalogs names a settings menu by its old name", () => {
  const tracked = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "apps",
      "packages",
      "scripts",
      "deploy",
      "docs",
      ".claude",
    ],
    { cwd: root },
  )
    .stdout.toString()
    .split("\n")
    .filter(
      (path) =>
        /\.(ts|tsx|sh|md|json|ya?ml)$/.test(path) &&
        path !== DEFINITIONS &&
        !path.startsWith("apps/docs/") &&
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
  // The one line that still says "작업 중" until the open PRs that rewrite the
  // ui gallery merge. Asserting it is the only hit turns this red as soon as
  // it is fixed, so the entry cannot go stale.
  expect(stale).toEqual([DEFERRED_LINE]);
}, 60_000);

// The two places the test above leaves out: apps/docs and the session messages.
test("neither the docs site nor the session messages say security level", () => {
  const tracked = Bun.spawnSync(
    ["git", "ls-files", "apps/docs/content", "packages/react/src/messages"],
    { cwd: root },
  )
    .stdout.toString()
    .split("\n")
    .filter((path) => /\.(mdx|ts)$/.test(path) && !path.includes(".test."));
  expect(tracked).toContain("packages/react/src/messages/sessions.ts");
  expect(tracked).toContain(
    "apps/docs/content/docs/run-server/self-hosting/kubernetes.mdx",
  );
  const stale = tracked.filter((path) => {
    const text = readFileSync(join(root, path), "utf8");
    return Object.values(OLD_ISOLATION_NAMES).some((old) => old.test(text));
  });
  expect(stale).toEqual([]);
});
