import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

// What owners write for auto mode is for auto mode alone. Every file that
// reads the stored rules or takes the service that changes them is listed
// here, so neither the secret check of a push, an address, a budget nor an
// agent's tool comes to read or write them unseen.

const root = join(import.meta.dir, "..");

// Says what becomes of who wrote a rule once they leave: words in a list, which
// read nothing. Named any other way, there too, the table counts as read.
const PERSON_COLUMNS = "packages/db/src/access-control/person-columns.ts";
const WRITER_COLUMN = '\n  auto_mode_allow_rules: { updated_by: "record" },\n';

const textOf = (file: string) => {
  const text = readFileSync(file, "utf8");
  return file === join(root, PERSON_COLUMNS)
    ? text.replace(WRITER_COLUMN, "\n")
    : text;
};

const filesNaming = async (names: RegExp, roots: readonly string[]) => {
  const files = await Promise.all(
    roots.map((directory) =>
      typescriptFiles(
        join(root, directory),
        (name) => !/\.test\.tsx?$/.test(name),
      ),
    ),
  );
  return files
    .flat()
    .filter((file) => !/\/(testing|test-support)\//.test(file))
    .filter((file) => names.test(textOf(file)))
    .map((file) => file.slice(root.length + 1))
    .sort();
};

test("[보안] the stored allow rules are read for the worker that tells auto mode, and for their screens, by no one else", async () => {
  expect(
    await filesNaming(
      /\b(autoModeAllowRules|auto_mode_allow_rules|autoModeAllowRulesFor|sessionAutoModeAllowRules)\b/,
      ["packages/db/src", "packages/platform/src", "apps/control-host/src"],
    ),
  ).toEqual([
    "apps/control-host/src/api/gateway-wiring.ts",
    "packages/db/src/agents/auto-mode-allow-rules.ts",
    "packages/db/src/agents/index.ts",
    "packages/db/src/agents/schema-auto-mode-allow-rules.ts",
    "packages/db/src/migration-safety.ts",
    "packages/db/src/sessions/session-allow-rules.ts",
  ]);
});

test("[보안] the list of columns that name a person holds the rules' writer alone, and can read nothing", () => {
  const text = readFileSync(join(root, PERSON_COLUMNS), "utf8");
  expect(text.split(WRITER_COLUMN)).toHaveLength(2);
  expect(text).not.toMatch(/\bimport\b|\brequire\b|=>|\bfunction\b|`.*\$\{/);
});

test("[보안] only the signed-in routes take what changes the allow rules, and no agent's tool", async () => {
  expect(
    await filesNaming(
      /\b(createAutoModeAllowRuleService|AutoModeAllowRuleService|createPostgresAutoModeAllowRuleStore)\b/,
      ["packages/db/src", "packages/platform/src", "apps/control-host/src"],
    ),
  ).toEqual([
    "apps/control-host/src/api/agent-setting-routes.ts",
    "apps/control-host/src/api/routes/agents/auto-mode-allow-rules.ts",
    "packages/db/src/agents/auto-mode-allow-rules.ts",
    "packages/db/src/agents/exports.ts",
    "packages/platform/src/agents/auto-mode-allow-rules.ts",
  ]);
});
