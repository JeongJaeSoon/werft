import { join } from "node:path";
import { reach } from "../.github/scripts/reach.ts";

const root = join(import.meta.dir, "..");

// Modules in platform and db import each other in cycles, so which module a
// process loads first decides evaluation order. A top-level read of a binding
// from a module still evaluating throws only for some entry points, and the
// test suite's own load order can hide it. Each file is an entry point here.
// The same process also lists what it loaded, which CI's file graph must hold:
// a module Bun loads that the graph misses is a change whose tests CI would
// not pick.
const packages = [
  "packages/platform/src",
  "packages/db/src",
  "packages/contracts/src",
];

/** The slice test files together cover every file once; see sourceFiles. */
export const SLICES = 5;

/**
 * Every source file takes one process to load, so the check is CPU-bound
 * and grows with the files. A slice of three took 87-120 s on a 4-vCPU
 * runner, at its 120 s limit: add a slice, with its test file, when one gets
 * near it again. Slices are separate test files so that shards may run them
 * on separate runners.
 */
async function sourceFiles(slice: number): Promise<string[]> {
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
    )
    .sort()
    .filter((_, index) => index % SLICES === slice);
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
export function loadVerdict(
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

export async function loadFailures(slice: number): Promise<{
  checked: number;
  failures: string[];
}> {
  const pending = await sourceFiles(slice);
  const checked = pending.length;
  const failures: string[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let file = pending.pop(); file; file = pending.pop())
        failures.push(...(await loadFailure(file)));
    }),
  );
  return { checked, failures: failures.sort() };
}
