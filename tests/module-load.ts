import { join } from "node:path";

const root = join(import.meta.dir, "..");

// Modules in platform and db import each other in cycles, so which module a
// process loads first decides evaluation order. A top-level read of a binding
// from a module still evaluating throws only for some entry points, and the
// test suite's own load order can hide it. Each file is an entry point here.
const packages = ["packages/platform/src", "packages/db/src"];

/** The slice test files together cover every file once; see sourceFiles. */
export const SLICES = 3;

/**
 * Every source file takes one process to load, so the check is CPU-bound
 * (about 0.2 CPU-seconds each, 644 files). One test file did all of it and
 * took 84-120 s on a 4-vCPU runner, at its 120 s limit. Slices are separate
 * test files so the integration shards run them on separate runners.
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

async function loadFailure(file: string): Promise<string | null> {
  const child = Bun.spawn(
    [process.execPath, "-e", `await import("./${file}")`],
    {
      cwd: root,
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const [code, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  if (code === 0) return null;
  const reason = stderr.split("\n").find((line) => /error/i.test(line));
  return `${file}: ${reason ?? `exit ${code}`}`;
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
      for (let file = pending.pop(); file; file = pending.pop()) {
        const failure = await loadFailure(file);
        if (failure) failures.push(failure);
      }
    }),
  );
  return { checked, failures: failures.sort() };
}
