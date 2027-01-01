// Runs every typecheck of the repository, a few at a time. Twenty-nine tsc
// processes at once need more than a 16 GB runner has and the kernel kills the
// largest one. CI (the CI variable) runs one per CPU, which fits its runner.
// Elsewhere they run one after another (LOCAL_JOBS): a tsc takes up to 5 GB,
// and several agents that share a machine each start their own. `--jobs`
// overrides either.
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { generateApi } from "./generate-api.ts";

export type Target = {
  name: string;
  cwd: string;
  command: string[];
  env?: Record<string, string | undefined>;
};

// Largest single-process memory first, so the long ones never start last.
export const HEAVIEST_FIRST = [
  "tests",
  "apps/control-host",
  "root",
  "packages/db",
  "apps/web",
];

export const LOCAL_JOBS = 1;

export function defaultJobs(env = process.env) {
  return env.CI && env.CI !== "false" ? availableParallelism() : LOCAL_JOBS;
}

const repoRoot = join(import.meta.dir, "..");

type Manifest = {
  name?: string;
  workspaces?: string[];
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

export type Workspace = {
  dir: string;
  name: string;
  deps: string[];
  scripts: Record<string, string>;
};

export function workspaces(root = repoRoot): Workspace[] {
  const folders = new Set<string>();
  for (const pattern of readJson(join(root, "package.json")).workspaces ?? [])
    for (const file of new Bun.Glob(`${pattern}/package.json`).scanSync(root))
      folders.add(file.slice(0, -"/package.json".length));
  return [...folders].sort().map((dir) => {
    const manifest = readJson(join(root, dir, "package.json"));
    return {
      dir,
      name: manifest.name ?? dir,
      deps: Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
      }),
      scripts: manifest.scripts ?? {},
    };
  });
}

export function typecheckTargets(root = repoRoot): Target[] {
  const found: Target[] = workspaces(root)
    .filter((workspace) => workspace.scripts.typecheck)
    .map(({ dir }) => ({
      name: dir,
      cwd: join(root, dir),
      command: ["bun", "run", "typecheck"],
    }));
  found.push(
    { name: "root", cwd: root, command: ["node_modules/.bin/tsc", "-p", "."] },
    {
      name: "tests",
      cwd: root,
      command: ["node_modules/.bin/tsc", "-p", "tests/tsconfig.json"],
    },
  );
  const missing = HEAVIEST_FIRST.filter(
    (name) => !found.some((target) => target.name === name),
  );
  if (missing.length > 0)
    throw new Error(`HEAVIEST_FIRST names no target: ${missing.join(", ")}`);
  const rank = (target: Target) => {
    const at = HEAVIEST_FIRST.indexOf(target.name);
    return at === -1 ? HEAVIEST_FIRST.length : at;
  };
  return found.sort((a, b) => rank(a) - rank(b));
}

// `--shard 2/3` takes every third target from the second one, so CI's jobs
// cover the list between them and no job gets all of the heaviest. Undefined
// for a value that names no shard.
export function shardOf(targets: Target[], shard: string | undefined) {
  if (shard === undefined) return targets;
  const [, at, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard) ?? [];
  if (!at || !of || +at > +of) return undefined;
  return targets.filter((_, index) => index % +of === +at - 1);
}

export type Result = {
  name: string;
  exitCode: number | null;
  seconds: number;
  output: string;
};

export async function run(target: Target): Promise<Result> {
  const started = performance.now();
  const seconds = () => (performance.now() - started) / 1000;
  try {
    const child = Bun.spawn(target.command, {
      cwd: target.cwd,
      // apps/control-host needs more than the 4 GB node stops at by default.
      env: target.env ?? {
        ...process.env,
        NODE_OPTIONS: "--max-old-space-size=5120",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return {
      name: target.name,
      exitCode,
      seconds: seconds(),
      output: out + err,
    };
  } catch (error) {
    // A command that cannot start is a failed target, not a crashed pool.
    return {
      name: target.name,
      exitCode: null,
      seconds: seconds(),
      output: String(error),
    };
  }
}

// Runs the targets `jobs` at a time, prints each failure after the rest have
// finished, and returns the process exit code: 0 only when every target passed.
export async function runAll(
  targets: Target[],
  jobs: number,
  io: Pick<Console, "log" | "error"> = console,
) {
  const queue = [...targets];
  const started = performance.now();
  const failed: Result[] = [];
  const worker = async () => {
    for (let target = queue.shift(); target; target = queue.shift()) {
      const result = await run(target);
      if (result.exitCode === 0)
        io.log(`ok ${result.name} ${result.seconds.toFixed(1)}s`);
      else failed.push(result);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  for (const result of failed) {
    io.error(
      `\nFAILED ${result.name} (exit ${result.exitCode ?? "none"}, ${result.seconds.toFixed(1)}s)\n${result.output}`,
    );
  }
  const total = ((performance.now() - started) / 1000).toFixed(1);
  io.log(
    `${failed.length === 0 ? "all passed" : `${failed.length} failed: ${failed.map((r) => r.name).join(", ")}`} in ${total}s`,
  );
  return failed.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { jobs: { type: "string" }, shard: { type: "string" } },
    strict: true,
  });
  const jobs = values.jobs === undefined ? defaultJobs() : +values.jobs;
  if (!Number.isInteger(jobs) || jobs < 1) {
    console.error("--jobs needs a positive integer");
    process.exit(2);
  }
  const targets = shardOf(typecheckTargets(), values.shard);
  if (!targets) {
    console.error("--shard needs <n>/<of>, with n from 1 to of");
    process.exit(2);
  }
  generateApi();
  console.log(`${targets.length} typecheck targets, ${jobs} at a time`);
  process.exit(await runAll(targets, jobs));
}
