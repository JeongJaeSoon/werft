/**
 * The baselines in tests/architecture.baseline.ts, the UI allowlists
 * (tests/raw-ui-values-allowlist.ts, tests/screen-gaps-allowlist.ts,
 * tests/web-ui-allowlist.ts) and the API's old routes (apps/control-host/src/api/old-routes.ts) only shrink.
 * The tests compare the code with the file, so a PR that adds a violation
 * together with its entry passes them; this compares every list's size with
 * the PR's base (an allowlist per file) and fails when one grows.
 * A PR that must grow one (it corrects what a rule now sees) carries the
 * `baseline-grows` label, and the run log says so.
 *
 * A list the base had must stay readable: a checkout where its file is gone
 * or moved, or its export renamed, fails whatever the label says, since that
 * is how a list would grow unseen. A list the base lacks is skipped.
 *
 * The base is what baseOf picks: on a pull request, the main GitHub merged
 * the head onto, and otherwise BASE_SHA or the merge base with origin/main.
 *
 * A lineCap entry may sit above its file's size: a PR that shrinks a file
 * leaves the entry alone, so PRs that touch the same long file do not all
 * edit the baseline. Here a capped file is held to the smaller of its cap and
 * its line count on the base, so it never grows back into that room unless
 * the label allows it. A file the PR renamed is held to its old path's lines
 * on the base, so a rename cannot be used to grow into that room. A file new
 * to the base (a rename git did not pair, a delete and a create, or a split)
 * may hold only the lines the PR freed: for each entry on the base, what its
 * file now lacks of the smaller of its cap and its lines on the base. So it
 * cannot inherit an entry's room above the base, nor lines still in place.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const growLabel = "baseline-grows";

/** Each file, with the exports of it that are baselines. */
export const baselines = [
  { file: "tests/architecture.baseline.ts", exports: ["baseline"] },
  {
    file: "tests/raw-ui-values-allowlist.ts",
    exports: ["rawUiValuesAllowlist"],
  },
  { file: "tests/screen-gaps-allowlist.ts", exports: ["screenGapsAllowlist"] },
  { file: "tests/web-ui-allowlist.ts", exports: ["webUiAllowlist"] },
  { file: "tests/fake-servers.baseline.ts", exports: ["fakeServerFiles"] },
  { file: "tests/table-writes.baseline.ts", exports: ["tableWritesBaseline"] },
  { file: "tests/typecheck.baseline.ts", exports: ["testTypeErrors"] },
  { file: "apps/control-host/src/api/old-routes.ts", exports: ["OLD_ROUTES"] },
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

/** Lines of a text, the way `wc -l` counts them. */
export function lineCount(text: string): number {
  return text.split("\n").length - 1;
}

/**
 * The capped files with more lines `now` than the smaller of their cap and
 * their lines on `base`. A file `base` lacks is held to its cap alone, or,
 * given `room`, to the part of `room` the files before it left over.
 */
export function linesGrown(
  caps: Sizes,
  base: Sizes,
  now: Sizes,
  room?: number,
): string[] {
  let left = room;
  return Object.keys(caps)
    .sort()
    .flatMap((file) => {
      const cap = caps[file] ?? 0;
      const count = now[file];
      let held = cap;
      if (file in base) held = Math.min(cap, base[file] ?? 0);
      else if (left !== undefined) {
        held = Math.min(cap, left);
        left -= Math.min(held, count ?? 0);
      }
      if (count === undefined || count <= held) return [];
      const note =
        !(file in base) && room !== undefined
          ? ` (new to the base: the capped files freed ${room} lines)`
          : "";
      return [`baseline.lineCap.${file}: ${held} -> ${count}${note}`];
    });
}

/**
 * The lines the checkout freed from the entries `was` had on `base`: for
 * each, the smaller of its cap and its lines there, less its lines now (0
 * once the file is gone), never below 0. An entry whose file was renamed to
 * a path still capped is not counted: that path is held to it already.
 */
export function inheritable(
  repo: string,
  base: string,
  was: Sizes,
  now: Sizes,
  renames: Record<string, string>,
): number {
  const moved = new Set(
    Object.keys(now).flatMap((file) => renames[file] ?? []),
  );
  return Object.keys(was)
    .filter((file) => !moved.has(file))
    .reduce((sum, file) => {
      const path = join(repo, file);
      const left = existsSync(path) ? lineCount(readFileSync(path, "utf8")) : 0;
      const held = Math.min(
        was[file] ?? 0,
        lineCount(baseText(repo, base, file)),
      );
      return sum + Math.max(0, held - left);
    }, 0);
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

/**
 * The commit the baselines are compared with. With HEAD_SHA (a pull request
 * run) the checkout must be GitHub's two-parent merge of that head, and the
 * base is its first parent: the main this run tests against, which the
 * event's base.sha is not once main moved after the PR was opened. Otherwise
 * BASE_SHA, or the merge base of HEAD and origin/main.
 */
export function baseOf(
  repo: string,
  env: Record<string, string | undefined>,
): string {
  if (env.HEAD_SHA) {
    const parent = (n: number) =>
      run(["git", "rev-parse", "--verify", "-q", `HEAD^${n}`], repo).out.trim();
    if (parent(2) !== env.HEAD_SHA || parent(3) !== "")
      throw new Error(
        `the checkout is not GitHub's merge of ${env.HEAD_SHA}: HEAD^2 is ${parent(2) || "missing"}`,
      );
    return parent(1);
  }
  return (
    env.BASE_SHA ||
    run(["git", "merge-base", "origin/main", "HEAD"], repo).out.trim()
  );
}

/** Each path the checkout renamed from `base`, mapped to the path it had there. */
export function renamedFrom(
  repo: string,
  base: string,
): Record<string, string> {
  const diff = run(["git", "diff", "-M", "-z", "--name-status", base], repo);
  if (diff.code !== 0) throw new Error(`git diff against ${base}: ${diff.err}`);
  const parts = diff.out.split("\0");
  const renames: Record<string, string> = {};
  for (let i = 0; i < parts.length - 1; ) {
    if (parts[i]?.startsWith("R")) {
      renames[parts[i + 2] ?? ""] = parts[i + 1] ?? "";
      i += 3;
    } else i += 2;
  }
  return renames;
}

/** A file's text at `base`; "" where the file did not exist there. */
function baseText(repo: string, base: string, file: string): string {
  if (run(["git", "cat-file", "-e", `${base}^{commit}`], repo).code !== 0)
    throw new Error(`${base} is not in this clone`);
  const shown = run(["git", "show", `${base}:${file}`], repo);
  return shown.code === 0 ? shown.out : "";
}

/**
 * The sizes of the lists `file` exports from `dir`, and which of `names` it
 * exports at all. A file `dir` lacks exports none.
 */
async function sizesIn(dir: string, file: string, names: readonly string[]) {
  const path = join(dir, file);
  const sizes: Sizes = {};
  if (!existsSync(path)) return { sizes, found: [] as string[] };
  const module = (await import(path)) as Record<string, unknown>;
  for (const name of names) sizesOf(name, module[name], sizes);
  return {
    sizes,
    found: names.filter((name) => module[name] !== undefined),
  };
}

async function main() {
  const repo = run(
    ["git", "rev-parse", "--show-toplevel"],
    process.cwd(),
  ).out.trim();
  const base = baseOf(repo, Bun.env);
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error(`no base commit: "${base}"`);
  console.log(`Comparing baseline sizes with ${base}.`);
  const was: Sizes = {};
  const now: Sizes = {};
  let capsWere: Sizes = {};
  const lost: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "baseline-ratchet-"));
  try {
    // Bun's resolver caches what a directory holds at its first import, so
    // every base file is written before any is imported.
    const present = baselines.filter(({ file }) => {
      const text = baseText(repo, base, file);
      if (text) {
        mkdirSync(join(dir, dirname(file)), { recursive: true });
        writeFileSync(join(dir, file), text);
      }
      return text !== "";
    });
    const had = new Map<string, string[]>();
    for (const { file, exports } of present) {
      const read = await sizesIn(dir, file, exports);
      Object.assign(was, read.sizes);
      had.set(file, read.found);
    }
    const basePath = join(dir, "tests/architecture.baseline.ts");
    if (existsSync(basePath))
      capsWere =
        (
          (await import(basePath)) as {
            baseline?: { lineCap?: Sizes };
          }
        ).baseline?.lineCap ?? {};
    // A list the base had but the checkout cannot read (the file moved or
    // gone, the export renamed) is no list that stayed small: it fails.
    for (const { file, exports } of baselines) {
      const read = await sizesIn(repo, file, exports);
      Object.assign(now, read.sizes);
      for (const name of had.get(file) ?? [])
        if (!read.found.includes(name))
          lost.push(
            `${file} no longer exports ${name}, a list on the base ${base}. Moving or renaming a list hides its growth: drop it from baselines in this script when it is retired.`,
          );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (lost.length > 0) {
    for (const line of lost) console.log(`::error::${line}`);
    process.exit(1);
  }
  for (const name of Object.keys(now).sort())
    console.log(`${name}: ${was[name] ?? 0} -> ${now[name]}`);
  const { baseline } = (await import(
    join(repo, "tests", "architecture.baseline.ts")
  )) as { baseline: { lineCap: Sizes } };
  const linesWere: Sizes = {};
  const linesNow: Sizes = {};
  const renames = renamedFrom(repo, base);
  for (const file of Object.keys(baseline.lineCap)) {
    const old = renames[file];
    const text =
      baseText(repo, base, file) || (old ? baseText(repo, base, old) : "");
    if (text) linesWere[file] = lineCount(text);
    // A file that is gone is the architecture test's to report.
    const path = join(repo, file);
    if (existsSync(path))
      linesNow[file] = lineCount(readFileSync(path, "utf8"));
  }
  const pr = Bun.env.PR_NUMBER;
  const read =
    pr && Bun.env.GH_REPO
      ? run(
          [
            "gh",
            "api",
            "--paginate",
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
  const room = inheritable(repo, base, capsWere, baseline.lineCap, renames);
  const { code, lines } = verdict(
    [
      ...grown(was, now),
      ...linesGrown(baseline.lineCap, linesWere, linesNow, room),
    ],
    labels,
  );
  for (const line of lines) console.log(line);
  process.exit(code);
}

if (import.meta.main)
  await main().catch((error: unknown) => {
    console.log(`::error::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
