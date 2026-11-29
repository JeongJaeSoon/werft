/**
 * The baselines in tests/architecture.baseline.ts and
 * tests/table-owners.baseline.ts only shrink. The tests compare the code with
 * the file, so a PR that adds a violation together with its entry passes them;
 * this compares every list's size with the PR's base and fails when one grows.
 * A PR that must grow one (it corrects what a rule now sees) carries the
 * `baseline-grows` label, and the run log says so.
 *
 * The base is BASE_SHA (a pull request's base, the first parent of the merge
 * CI tests) or, run by hand, the merge base of HEAD and origin/main. A shallow
 * checkout lacks that commit: the base files then come from the GitHub
 * contents API (GH_REPO, GH_TOKEN), so no history is fetched.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export const growLabel = "baseline-grows";

/** Each file, with the exports of it that are baselines. */
export const baselines = [
  { file: "tests/architecture.baseline.ts", exports: ["baseline"] },
  { file: "tests/table-owners.baseline.ts", exports: ["tableTouchBaseline"] },
] as const;

export type Sizes = Record<string, number>;

/**
 * Each list's size under its dotted name: the entries of a list, the counts
 * of a record of counts summed.
 */
export function sizesOf(name: string, value: unknown, into: Sizes = {}): Sizes {
  if (Array.isArray(value)) into[name] = value.length;
  else if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.every(([, count]) => typeof count === "number"))
      into[name] = entries.reduce((sum, [, count]) => sum + Number(count), 0);
    else
      for (const [key, inner] of entries)
        sizesOf(`${name}.${key}`, inner, into);
  }
  return into;
}

/** The lists that grew from `base` to `now`; a list new in `now` grew from 0. */
export function grown(base: Sizes, now: Sizes): string[] {
  return Object.keys(now)
    .sort()
    .filter((name) => (now[name] ?? 0) > (base[name] ?? 0))
    .map((name) => `${name}: ${base[name] ?? 0} -> ${now[name]}`);
}

/** The run's lines and exit code for what grew and the PR's labels. */
export function verdict(
  growth: readonly string[],
  labels: readonly string[],
): { code: number; lines: string[] } {
  if (growth.length === 0) return { code: 0, lines: ["No baseline grew."] };
  if (labels.includes(growLabel))
    return {
      code: 0,
      lines: growth.map(
        (line) =>
          `::warning::${line}. Allowed by the ${growLabel} label on this pull request.`,
      ),
    };
  return {
    code: 1,
    lines: growth.map(
      (line) =>
        `::error::${line}. A baseline never grows: fix the code. A PR that corrects a baseline carries the ${growLabel} label and says why in its body.`,
    ),
  };
}

function run(command: string[], cwd: string) {
  const result = Bun.spawnSync(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

/** A file's text at `base`; "" where the file did not exist there. */
function baseText(repo: string, base: string, file: string): string {
  if (run(["git", "cat-file", "-e", `${base}^{commit}`], repo).code === 0) {
    const shown = run(["git", "show", `${base}:${file}`], repo);
    return shown.code === 0 ? shown.out : "";
  }
  const repoName = Bun.env.GH_REPO;
  if (!repoName)
    throw new Error(`${base} is not in this clone and GH_REPO is unset`);
  const fetched = run(
    [
      "gh",
      "api",
      "-H",
      "Accept: application/vnd.github.raw",
      `repos/${repoName}/contents/${file}?ref=${base}`,
    ],
    repo,
  );
  if (fetched.code === 0) return fetched.out;
  if (`${fetched.out}${fetched.err}`.includes("HTTP 404")) return "";
  throw new Error(`could not read ${file} at ${base}: ${fetched.err}`);
}

async function sizesIn(dir: string, file: string, names: readonly string[]) {
  const module = (await import(join(dir, basename(file)))) as Record<
    string,
    unknown
  >;
  const sizes: Sizes = {};
  for (const name of names) sizesOf(name, module[name], sizes);
  return sizes;
}

async function main() {
  const repo = run(
    ["git", "rev-parse", "--show-toplevel"],
    process.cwd(),
  ).out.trim();
  const base =
    Bun.env.BASE_SHA ||
    run(["git", "merge-base", "origin/main", "HEAD"], repo).out.trim();
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error(`no base commit: "${base}"`);
  console.log(`Comparing baseline sizes with ${base}.`);
  const was: Sizes = {};
  const now: Sizes = {};
  const dir = mkdtempSync(join(tmpdir(), "baseline-ratchet-"));
  try {
    // Bun's resolver caches what a directory holds at its first import, so
    // every base file is written before any is imported.
    const present = baselines.filter(({ file }) => {
      const text = baseText(repo, base, file);
      if (text) writeFileSync(join(dir, basename(file)), text);
      return text !== "";
    });
    for (const { file, exports } of present)
      Object.assign(was, await sizesIn(dir, file, exports));
    for (const { file, exports } of baselines)
      Object.assign(now, await sizesIn(join(repo, "tests"), file, exports));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const name of Object.keys(now).sort())
    console.log(`${name}: ${was[name] ?? 0} -> ${now[name]}`);
  const pr = Bun.env.PR_NUMBER;
  const read =
    pr && Bun.env.GH_REPO
      ? run(
          [
            "gh",
            "api",
            `repos/${Bun.env.GH_REPO}/issues/${pr}/labels`,
            "--jq",
            ".[].name",
          ],
          repo,
        )
      : undefined;
  if (read && read.code !== 0)
    console.log(`::warning::could not read the labels of #${pr}: ${read.err}`);
  const labels = read?.code === 0 ? read.out.split("\n") : [];
  const { code, lines } = verdict(grown(was, now), labels);
  for (const line of lines) console.log(line);
  process.exit(code);
}

if (import.meta.main) await main();
