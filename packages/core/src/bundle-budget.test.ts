import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };
import { overTotal, TOTAL_BYTES } from "./bundle-total.ts";

// Minified and gzipped, as a browser downloads each entry on its own. The
// schemas and forms entries each carry zod and the contracts modules their
// imports reach: the contracts are marked side-effect free, so a bundler
// drops the modules nothing imports.
//
// An entry may grow PR_GROWTH_BYTES over the main this change lands on. Main
// is built here, on the same Bun and with its own locked dependencies, so the
// difference is the change itself and no Bun version moves it. What those
// changes add up to is held at release, to TOTAL_BYTES (bundle-total.ts).
const PR_GROWTH_BYTES = 512;

type Sizes = Record<string, number>;

/** The entries that grew by more than `limit` bytes over `base`. */
const grewBeyond = (now: Sizes, base: Sizes, limit: number) =>
  Object.entries(now)
    .filter(([entry, bytes]) => bytes - (base[entry] ?? 0) > limit)
    .map(([entry]) => entry);

const repoRoot = join(import.meta.dir, "..", "..", "..");
const coreDir = join(import.meta.dir, "..");

async function run(command: string[], cwd: string) {
  const proc = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out: out.trim(), err: err.trim(), code };
}

const git = (...args: string[]) => run(["git", ...args], repoRoot);

async function gzipBytes(dir: string, file: string): Promise<number> {
  // In its own process: after another suite's Bun.build in the same run
  // (openapi.test.ts), Bun 1.3.14 fails this one with EISDIR.
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      join(dir, file),
      "--target=browser",
      "--minify",
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const code = await new Response(build.stdout).text();
  expect(await build.exited).toBe(0);
  return Bun.gzipSync(code).length;
}

/** The commit this change lands on, or undefined where there is no main. */
async function baseCommit(): Promise<string | undefined> {
  if (process.env.GITHUB_ACTIONS === "true") {
    // A pull request run checks out the merge of the head onto main, cut to
    // one commit; its first parent is that main. A push run's is the commit
    // before it.
    const head = (await git("rev-parse", "HEAD")).out;
    if ((await git("rev-parse", "--is-shallow-repository")).out === "true") {
      const deepen = await git(
        "fetch",
        "--no-tags",
        "--depth=2",
        "origin",
        head,
      );
      if (deepen.code !== 0) {
        throw new Error(`cannot read the parent of ${head}: ${deepen.err}`);
      }
    }
    const parent = await git("rev-parse", "--verify", "HEAD^1");
    if (parent.code !== 0) {
      throw new Error(`cannot read the parent of ${head}: ${parent.err}`);
    }
    return parent.out;
  }
  const base = await git("merge-base", "HEAD", "origin/main");
  return base.code === 0 ? base.out : undefined;
}

async function measureBase(): Promise<Sizes | undefined> {
  const sha = await baseCommit();
  if (sha === undefined) return undefined;
  const dir = await mkdtemp(join(tmpdir(), "bundle-base-"));
  try {
    const tree = join(dir, "tree");
    await mkdir(tree);
    const tar = join(dir, "base.tar");
    const steps: [string[], string][] = [
      [["git", "archive", "--format=tar", `--output=${tar}`, sha], repoRoot],
      [["tar", "-xf", tar, "-C", tree], dir],
      [
        [
          "sh",
          join(repoRoot, "scripts", "bun-install.sh"),
          "--frozen-lockfile",
        ],
        tree,
      ],
    ];
    for (const [command, cwd] of steps) {
      const step = await run(command, cwd);
      if (step.code !== 0) throw new Error(`base ${sha}: ${step.err}`);
    }
    const baseCore = join(tree, "packages", "core");
    const { exports } = (await Bun.file(
      join(baseCore, "package.json"),
    ).json()) as {
      exports: Record<string, string>;
    };
    const sizes: Sizes = {};
    for (const [entry, file] of Object.entries(exports)) {
      sizes[entry] = await gzipBytes(baseCore, file);
    }
    console.log(`bundle growth base ${sha}: ${JSON.stringify(sizes)}`);
    return sizes;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let base: Promise<Sizes | undefined> | undefined;
const checkedEntries: string[] = [];

for (const [entry, file] of Object.entries(packageJson.exports)) {
  test(`${entry} grows at most ${PR_GROWTH_BYTES} bytes gzip over main`, async () => {
    checkedEntries.push(entry);
    const bytes = await gzipBytes(coreDir, file);
    base ??= measureBase();
    const sizes = await base;
    if (sizes === undefined) {
      console.warn(
        `!!! bundle growth ${entry} NOT CHECKED: no origin/main here to compare with (${bytes} bytes gzip)`,
      );
      return;
    }
    const before = sizes[entry] ?? 0;
    console.log(
      `bundle growth ${entry}: ${bytes - before > 0 ? "+" : ""}${bytes - before} bytes gzip (${before} -> ${bytes}, limit +${PR_GROWTH_BYTES})`,
    );
    expect(
      grewBeyond({ [entry]: bytes }, { [entry]: before }, PR_GROWTH_BYTES),
    ).toEqual([]);
  }, 600_000);
}

const before: Sizes = { "./schemas": 107_000, "./forms": 104_000 };
const grown = (schemas: number, forms = 0): Sizes => ({
  "./schemas": (before["./schemas"] ?? 0) + schemas,
  "./forms": (before["./forms"] ?? 0) + forms,
});

for (const [change, verdict] of [
  [-4096, "passes"],
  [-1, "passes"],
  [0, "passes"],
  [512, "passes"],
  [513, "fails"],
] as const) {
  test(`${change > 0 ? "+" : ""}${change} bytes against a limit of ${PR_GROWTH_BYTES} ${verdict}`, () => {
    expect(grewBeyond(grown(change), before, PR_GROWTH_BYTES)).toEqual(
      verdict === "passes" ? [] : ["./schemas"],
    );
  });
}

test("one entry over its limit fails and names only that entry", () => {
  expect(grewBeyond(grown(10, 513), before, PR_GROWTH_BYTES)).toEqual([
    "./forms",
  ]);
});

test("an entry with nothing to compare with counts from zero", () => {
  expect(grewBeyond({ "./new": 513 }, {}, PR_GROWTH_BYTES)).toEqual(["./new"]);
});

test("pull requests that each stay within the limit add up past the release total", () => {
  const entry = "./schemas";
  let main: Sizes = { [entry]: (TOTAL_BYTES[entry] ?? 0) - PR_GROWTH_BYTES };
  const verdicts: string[][] = [];
  for (let pr = 0; pr < 3; pr++) {
    const merged = { [entry]: (main[entry] ?? 0) + PR_GROWTH_BYTES };
    verdicts.push(grewBeyond(merged, main, PR_GROWTH_BYTES));
    main = merged;
  }
  expect(verdicts).toEqual([[], [], []]);
  expect(overTotal(main)).toEqual([entry]);
});

test("an entry at its release total passes and one byte over fails", () => {
  const at = { "./schemas": TOTAL_BYTES["./schemas"] ?? 0 };
  expect(overTotal(at)).toEqual([]);
  expect(overTotal({ "./schemas": at["./schemas"] + 1 })).toEqual([
    "./schemas",
  ]);
});

test("an entry with no release total counts from zero", () => {
  expect(overTotal({ "./new": 1 })).toEqual(["./new"]);
});

// The release script, run as the release gate runs it but with totals handed
// in: far above any size, or one entry's down to a single byte.
const releaseScript = join(repoRoot, ".github", "scripts", "bundle-size.ts");
const { exports: exportMap } = (await Bun.file(
  join(coreDir, "package.json"),
).json()) as { exports: Record<string, string> };
const exportedEntries = Object.keys(exportMap).sort();
const roomy = Object.fromEntries(
  exportedEntries.map((entry) => [entry, 1_000_000_000]),
);

async function releaseScriptRun(totals: Record<string, number>) {
  const result = await run(
    [process.execPath, releaseScript, JSON.stringify(totals)],
    repoRoot,
  );
  const measured = [...result.out.matchAll(/^bundle total (\S+):/gm)]
    .map((match) => match[1] ?? "")
    .sort();
  return { ...result, measured };
}

let roomyRun: ReturnType<typeof releaseScriptRun> | undefined;

test("the release script exits 0 when every entry is within its total", async () => {
  roomyRun ??= releaseScriptRun(roomy);
  const result = await roomyRun;
  expect(result.err).not.toContain("::error::");
  expect(result.code).toBe(0);
}, 600_000);

test("the release script exits 1 and names every entry that is over its total", async () => {
  const result = await releaseScriptRun(
    Object.fromEntries(exportedEntries.map((entry) => [entry, 1])),
  );
  const error = result.err
    .split("\n")
    .find((line) =>
      line.startsWith("::error::core bundle over its release total: "),
    );
  const named = [...(error ?? "").matchAll(/(\S+) \d+ > 1(?:,|$)/g)]
    .map((match) => match[1])
    .sort();
  expect(named).toEqual(exportedEntries);
  expect(result.code).toBe(1);
}, 600_000);

test("the pull request check and the release script measure every export entry of core", async () => {
  roomyRun ??= releaseScriptRun(roomy);
  expect(checkedEntries.sort()).toEqual(exportedEntries);
  expect((await roomyRun).measured).toEqual(exportedEntries);
}, 600_000);
