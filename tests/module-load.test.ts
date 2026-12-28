import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { reach, valueSpecs } from "../.github/scripts/reach.ts";

const root = join(import.meta.dir, "..");

// Modules in platform and db import each other in cycles, so which module a
// process loads first decides evaluation order. A top-level read of a binding
// from a module still evaluating throws only for some entry points, and the
// test suite's own load order can hide it. Each file of a cycle is an entry
// point here. A file in none has every module it reads evaluated before it,
// whichever is loaded first, and enters a cycle by one of the files below.
// The same process also lists what it loaded, which CI's file graph must hold:
// a module Bun loads that the graph misses is a change whose tests CI would
// not pick.
const packages = [
  "packages/platform/src",
  "packages/db/src",
  "packages/contracts/src",
];

async function sourceFiles(): Promise<string[]> {
  const listed = await new Response(
    Bun.spawn(["git", "ls-files", ...packages], { cwd: root }).stdout,
  ).text();
  return listed
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !/\.test\.tsx?$|\.d\.ts$/.test(file) &&
        !file.includes("/testing/"),
    );
}

const source = (file: string) => readFileSync(join(root, file), "utf8");
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
};

/** The specifiers Bun loads with the file, as its own parser reads them. */
function loadSpecs(file: string): string[] {
  return transpilers[file.endsWith(".tsx") ? "tsx" : "ts"]
    .scanImports(source(file))
    .flatMap(({ kind, path }) => (kind === "import-statement" ? [path] : []));
}

/** The repository's TypeScript files the file imports. */
function importsOf(file: string): string[] {
  return loadSpecs(file).flatMap((spec) => {
    const path = Bun.resolveSync(spec, dirname(join(root, file)));
    return path.startsWith(`${root}/`) &&
      !path.includes("/node_modules/") &&
      /\.tsx?$/.test(path)
      ? [path.slice(root.length + 1)]
      : [];
  });
}

/** The files that import themselves through others (Tarjan's algorithm). */
function filesInCycles(
  files: string[],
  importsOf: (file: string) => string[],
): string[] {
  const order = new Map<string, number>();
  const open: string[] = [];
  const found: string[] = [];
  const visit = (file: string) => {
    order.set(file, order.size);
    let low = order.size - 1;
    open.push(file);
    for (const next of importsOf(file)) {
      if (!order.has(next)) low = Math.min(low, visit(next));
      else if (open.includes(next))
        low = Math.min(low, order.get(next) as number);
    }
    if (low === order.get(file)) {
      const cycle = open.splice(open.indexOf(file));
      if (cycle.length > 1) found.push(...cycle);
    }
    return low;
  };
  for (const file of files) if (!order.has(file)) visit(file);
  return found;
}

async function loadFailure(file: string): Promise<string[]> {
  // Bun lists the ES modules a process loaded in require.cache.
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `await import("./${file}"); console.log(JSON.stringify(Object.keys(require.cache)));`,
    ],
    {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) {
    const reason = stderr.split("\n").find((line) => /error/i.test(line));
    return [`${file}: ${reason ?? `exit ${code}`}`];
  }
  const loaded = (
    JSON.parse(stdout.trim().split("\n").at(-1) ?? "[]") as string[]
  )
    .filter(
      (path) => path.startsWith(`${root}/`) && !path.includes("/node_modules/"),
    )
    .map((path) => path.slice(root.length + 1));
  return loadVerdict(
    file,
    loaded,
    new Set(reach([file], { precision: "file" })),
  );
}

/** The failure lines for one entry file, given what its process loaded. */
function loadVerdict(
  file: string,
  loaded: string[],
  reached: Set<string>,
): string[] {
  if (!loaded.includes(file))
    return [`${file}: not among the modules its process lists as loaded`];
  return loaded
    .filter((path) => !reached.has(path))
    .map(
      (path) =>
        `${file}: loads ${path}, which its file graph (.github/scripts/reach.ts) misses`,
    );
}

test("every platform, db and contracts source file of an import cycle loads as the first module of a process", async () => {
  const files = await sourceFiles();
  const cyclic = filesInCycles(files, importsOf).filter((file) =>
    files.includes(file),
  );
  expect(cyclic.length).toBeGreaterThan(0);
  const failures: string[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let file = cyclic.pop(); file; file = cyclic.pop())
        failures.push(...(await loadFailure(file)));
    }),
  );
  expect(failures.sort()).toEqual([]);
}, 240_000);

test("the file graph follows every import Bun loads with a platform, db or contracts source file", async () => {
  const missed = (await sourceFiles()).flatMap((file) => {
    const followed = new Set(valueSpecs(file, source(file)));
    return loadSpecs(file)
      .filter((spec) => !followed.has(spec))
      .map((spec) => `${file}: ${spec}`);
  });
  expect(missed).toEqual([]);
});

// The guards above pass when they find nothing, so they also have to see a
// cycle, and to fail on a process that loaded what the file graph does not
// hold.
test("a file is in a cycle when it imports itself through others", () => {
  const graph: Record<string, string[]> = {
    entry: ["a", "leaf"],
    a: ["b", "leaf"],
    b: ["c"],
    c: ["a", "other"],
    leaf: [],
    other: ["leaf", "pair"],
    pair: ["other"],
  };
  expect(
    filesInCycles(Object.keys(graph), (file) => graph[file] ?? []).sort(),
  ).toEqual(["a", "b", "c", "other", "pair"]);
});

test("the load guard fails a module the file graph misses and an entry the process did not list", () => {
  const entry = "packages/platform/src/a.ts";
  const same = "packages/platform/src/b.ts";
  const other = "packages/db/src/c.ts";
  expect(loadVerdict(entry, [entry, same], new Set([entry, same]))).toEqual([]);
  // In another package than the entry, so a check of its own package alone
  // would not see it.
  expect(
    loadVerdict(entry, [entry, same, other], new Set([entry, same])),
  ).toEqual([
    `${entry}: loads ${other}, which its file graph (.github/scripts/reach.ts) misses`,
  ]);
  expect(loadVerdict(entry, [same], new Set([entry, same]))).toEqual([
    `${entry}: not among the modules its process lists as loaded`,
  ]);
});
