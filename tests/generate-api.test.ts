import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { directImports } from "../scripts/changed.ts";
import {
  GENERATED,
  generatedFrom,
  inputFiles,
} from "../scripts/generate-api.ts";

const root = realpathSync(join(import.meta.dir, ".."));

type Step = { run?: string; uses?: string };

const SCRIPT =
  /(?<![\w./-])(?:\.\/)?((?:\.github|scripts|apps|packages|tests)\/[\w./-]+\.(?:sh|ts|mjs))\b/g;
const INSTALL = /\bbun install\b|bun-install\.sh/;
// These name the files and open none of them.
const NAMES_ONLY = new Set([
  ".github/scripts/ci-plan.sh",
  "scripts/generate-api.ts",
]);

/** What runs in these steps, and every repository script it reaches. */
function textsOf(steps: readonly Step[]): Map<string, string> {
  const texts = new Map<string, string>(
    steps.map(({ run = "" }, at) => [`step ${at + 1}`, run]),
  );
  for (const [from, text] of texts) {
    const code = text.replace(/^\s*(?:#|\/\/|\*|\/\*).*$/gm, "");
    texts.set(from, code);
    // A script names others in its data too, so only its imports count. One
    // by package name needs the install.
    const reached = /\.(?:ts|mjs)$/.test(from)
      ? [...code.matchAll(/\bfrom "(\.[^"]+)"/g)].map(([, path = ""]) =>
          join(dirname(from), path),
        )
      : [...code.matchAll(SCRIPT)].map(([, file = ""]) => file);
    for (const file of reached)
      if (
        !texts.has(file) &&
        !NAMES_ONLY.has(file) &&
        existsSync(join(root, file))
      )
        texts.set(file, readFileSync(join(root, file), "utf8"));
  }
  return texts;
}

/** The jobs' steps that run before an install, if the job has one. */
function beforeInstall(steps: readonly Step[]): Step[] {
  const flat = steps.flatMap((step) =>
    step.uses?.startsWith("./")
      ? ((
          Bun.YAML.parse(
            readFileSync(join(root, step.uses, "action.yml"), "utf8"),
          ) as { runs: { steps?: Step[] } }
        ).runs.steps ?? [])
      : [step],
  );
  const at = flat.findIndex(({ run }) => run && INSTALL.test(run));
  return at < 0 ? flat : flat.slice(0, at);
}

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

  // An install writes them, so until then a job has none.
  test("are read by no workflow job before its install", () => {
    const found: string[] = [];
    let jobs = 0;
    for (const file of new Bun.Glob(".github/workflows/*.yml").scanSync({
      cwd: root,
      dot: true,
    })) {
      const workflow = Bun.YAML.parse(
        readFileSync(join(root, file), "utf8"),
      ) as { jobs: Record<string, { steps?: Step[] }> };
      for (const [job, { steps = [] }] of Object.entries(workflow.jobs)) {
        jobs += 1;
        for (const [from, text] of textsOf(beforeInstall(steps)))
          if (Object.keys(GENERATED).some((made) => text.includes(made)))
            found.push(`${file} ${job}: ${from}`);
      }
    }
    expect(jobs).toBeGreaterThan(30);
    expect(found).toEqual([]);
  });

  test("are not in the repository", () => {
    const { stdout } = Bun.spawnSync(
      ["git", "ls-files", ...Object.keys(GENERATED)],
      { cwd: root },
    );
    expect(stdout.toString()).toBe("");
  });
});
