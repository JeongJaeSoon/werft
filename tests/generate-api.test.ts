import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { directImports } from "../scripts/changed.ts";
import {
  GENERATED,
  generatedFrom,
  inputFiles,
} from "../scripts/generate-api.ts";

const root = realpathSync(join(import.meta.dir, ".."));

describe("the files made from the API's definitions", () => {
  test("are made again for a change to any file their scripts load", () => {
    const loaded = new Set<string>();
    const queue = Object.values(GENERATED);
    for (let file = queue.pop(); file; file = queue.pop()) {
      if (loaded.has(file) || /^(\.\.|node:)|node_modules/.test(file)) continue;
      loaded.add(file);
      if (file.endsWith(".ts")) queue.push(...directImports(root, file));
    }
    expect(loaded.size).toBeGreaterThan(200);
    const inputs = new Set(inputFiles(root));
    expect([...loaded].filter((file) => !inputs.has(file))).toEqual([]);
  });

  test("count as changed with a definition, and not with its test", () => {
    const made = Object.keys(GENERATED);
    const definitions = "apps/control-host/src/api/definitions";
    expect(generatedFrom([`${definitions}/app.ts`])).toEqual(made);
    expect(generatedFrom(["packages/contracts/src/api/event.ts"])).toEqual(
      made,
    );
    expect(generatedFrom([`${definitions}/index.test.ts`])).toEqual([]);
    expect(generatedFrom(["apps/web/src/main.tsx"])).toEqual([]);
  });

  test("count as changed in the CI plan for the same files", () => {
    const plan = readFileSync(join(root, ".github/scripts/ci-plan.sh"), "utf8");
    const [is] = /^is_api_source_path\(\) \{\n[\s\S]*?^\}$/m.exec(plan) ?? [];
    // bun.lock plans every job.
    const inputs = inputFiles(root).filter((file) => file !== "bun.lock");
    const { stdout } = Bun.spawnSync(
      [
        "bash",
        "-c",
        `${is}\nwhile IFS= read -r p; do is_api_source_path "$p" || echo "$p"; done`,
      ],
      { stdin: new TextEncoder().encode(`${inputs.join("\n")}\n`) },
    );
    expect(stdout.toString()).toBe("");
    for (const file of Object.keys(GENERATED)) expect(plan).toContain(file);
  });

  test("are not in the repository", () => {
    const { stdout } = Bun.spawnSync(
      ["git", "ls-files", ...Object.keys(GENERATED)],
      { cwd: root },
    );
    expect(stdout.toString()).toBe("");
  });
});
