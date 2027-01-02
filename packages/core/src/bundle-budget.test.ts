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
// is built here, on the same Bun, with its own locked dependencies and by its
// own release script, so the difference is what the console downloads more of
// for the change itself and no Bun version moves it. What those
// changes add up to is held to TOTAL_BYTES (bundle-total.ts): at release, and
// here for a change that grows the entry. One that does not grow it passes
// over a main that is already past the total.
const PR_GROWTH_BYTES = 512;

type Sizes = Record<string, number>;

/** The entries that grew by more than `limit` bytes over `base`. */
const grewBeyond = (now: Sizes, base: Sizes, limit: number) =>
  Object.entries(now)
    .filter(([entry, bytes]) => bytes - (base[entry] ?? 0) > limit)
    .map(([entry]) => entry);

/** What to say of each entry this change grew and left above its total. */
const grewPastTotal = (now: Sizes, base: Sizes, total: Sizes = TOTAL_BYTES) =>
  overTotal(now, total)
    .map((entry) => ({
      entry,
      bytes: now[entry] ?? 0,
      grew: (now[entry] ?? 0) - (base[entry] ?? 0),
    }))
    .filter(({ grew }) => grew > 0)
    .map(
      ({ entry, bytes, grew }) =>
        `${entry} is ${bytes} bytes gzip, over its release total of ${total[entry] ?? 0}; this change grew it by ${grew}`,
    );

const repoRoot = join(import.meta.dir, "..", "..", "..");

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

const exportedEntries = Object.keys(packageJson.exports).sort();
const roomy = Object.fromEntries(
  exportedEntries.map((entry) => [entry, 1_000_000_000]),
);

/**
 * The release script of the checkout at `tree`, run as the release gate runs
 * it but with totals handed in: far above any size, or one entry's down to a
 * single byte. In its own process, so no other suite's Bun.build meets it.
 */
async function releaseScriptRun(totals: Record<string, number>, tree: string) {
  const result = await run(
    [
      process.execPath,
      join(tree, ".github", "scripts", "bundle-size.ts"),
      JSON.stringify(totals),
    ],
    tree,
  );
  const sizes: Sizes = Object.fromEntries(
    [...result.out.matchAll(/^bundle total (\S+): (\d+) bytes/gm)].map(
      ([, entry, bytes]) => [entry ?? "", Number(bytes)],
    ),
  );
  return { ...result, sizes };
}

let roomyRun: ReturnType<typeof releaseScriptRun> | undefined;
const measured = () => {
  roomyRun ??= releaseScriptRun(roomy, repoRoot);
  return roomyRun;
};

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
    // It exits 1 there for an entry this change removes, which has no total
    // here, so the sizes it printed are what counts.
    const { sizes, err } = await releaseScriptRun(roomy, tree);
    if (Object.keys(sizes).length === 0) throw new Error(`base ${sha}: ${err}`);
    console.log(`bundle growth base ${sha}: ${JSON.stringify(sizes)}`);
    return sizes;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let base: Promise<Sizes | undefined> | undefined;
const checkedEntries: string[] = [];

for (const entry of exportedEntries) {
  test(`${entry} grows at most ${PR_GROWTH_BYTES} bytes gzip over main`, async () => {
    checkedEntries.push(entry);
    const bytes = (await measured()).sizes[entry];
    if (bytes === undefined) throw new Error((await measured()).err);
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

  test(`${entry} does not grow past its release total`, async () => {
    const bytes = (await measured()).sizes[entry];
    if (bytes === undefined) throw new Error((await measured()).err);
    base ??= measureBase();
    const sizes = await base;
    // The test above says so where there is no main to compare with.
    if (sizes === undefined) return;
    expect(grewPastTotal({ [entry]: bytes }, sizes)).toEqual([]);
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

for (const [what, was, is, said] of [
  [
    "a change that grows an entry past its release total fails",
    5_100,
    5_121,
    [
      ". is 5121 bytes gzip, over its release total of 5120; this change grew it by 21",
    ],
  ],
  [
    "a change that grows an entry already past its release total fails",
    5_153,
    5_154,
    [
      ". is 5154 bytes gzip, over its release total of 5120; this change grew it by 1",
    ],
  ],
  [
    "a change that grows an entry up to its release total passes",
    5_100,
    5_120,
    [],
  ],
  [
    "a change that leaves an entry's size alone passes over a main past the total",
    5_153,
    5_153,
    [],
  ],
  [
    "a change that shrinks an entry passes though it stays past the total",
    5_153,
    5_130,
    [],
  ],
] as const) {
  test(what, () => {
    expect(grewPastTotal({ ".": is }, { ".": was }, { ".": 5_120 })).toEqual([
      ...said,
    ]);
  });
}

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

test("the release script exits 0 when every entry is within its total", async () => {
  const result = await measured();
  expect(result.err).not.toContain("::error::");
  expect(result.code).toBe(0);
}, 600_000);

test("the release script exits 1 and names every entry that is over its total", async () => {
  const result = await releaseScriptRun(
    Object.fromEntries(exportedEntries.map((entry) => [entry, 1])),
    repoRoot,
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
  expect(checkedEntries.sort()).toEqual(exportedEntries);
  expect(Object.keys((await measured()).sizes).sort()).toEqual(exportedEntries);
}, 600_000);
