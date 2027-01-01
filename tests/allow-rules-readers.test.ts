import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

// What owners write for auto mode is for auto mode alone. Every file that
// reads the stored rules or takes the service that changes them is listed
// here, so neither the secret check of a push, an address, a budget nor an
// agent's tool comes to read or write them unseen.

const root = join(import.meta.dir, "..");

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
    .filter((file) => names.test(readFileSync(file, "utf8")))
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
    "packages/db/src/index.ts",
    "packages/platform/src/agents/auto-mode-allow-rules.ts",
  ]);
});
