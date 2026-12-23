/**
 * The worker protocol baseline: the protocol of the oldest worker in the
 * support window, which the contract test holds the current tree to.
 *
 *   bun scripts/worker-protocol-baseline.ts                 this checkout, release null
 *   bun scripts/worker-protocol-baseline.ts --ref v1.2.3    that tag, from a temporary worktree
 *   bun scripts/worker-protocol-baseline.ts --ref v1.2.3 --check
 *                                                           exit 1 unless the committed file is exactly that
 *   ... --check --changed-since HEAD^1                      for a pull request: a stale file is only a
 *                                                           notice unless its changes reach the protocol
 *
 * --ref installs the tag's own dependencies and reads its own zod, so the
 * schemas are the ones its worker image was built with.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type ContractsModule,
  describeProtocol,
  type Protocol,
  sameProtocol,
} from "./lib/worker-protocol-compat.ts";

const BASELINE_PATH = "tests/fixtures/worker-protocol-baseline.json";
export const BASELINE_FILE = join(import.meta.dir, "..", BASELINE_PATH);
/** The package a protocol is read from. */
const CONTRACTS = "packages/contracts";

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
}

async function describeTree(
  root: string,
  release: string | null,
): Promise<Protocol> {
  const contracts = (await import(
    join(root, CONTRACTS, "src/index.ts")
  )) as Partial<ContractsModule>;
  if (!contracts.WORKER_PROTOCOL_ROUTES || !contracts.apiErrorResponseSchema) {
    throw new Error(
      `${release ?? root} has no WORKER_PROTOCOL_ROUTES table; a baseline needs a tree from after the table was introduced`,
    );
  }
  const z = await import(Bun.resolveSync("zod", join(root, CONTRACTS)));
  const commit = run("git", ["rev-parse", "HEAD"], root);
  return describeProtocol(contracts as ContractsModule, z, {
    release,
    commit,
  });
}

export function serialize(protocol: Protocol): string {
  return `${JSON.stringify(protocol, null, 2)}\n`;
}

/**
 * Whether the changes since `since` reach what a protocol is read from. Changes
 * that cannot be listed count as reaching it.
 */
function reachesProtocol(repo: string, since: string): boolean {
  const diff = spawnSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", since, "HEAD"],
    { cwd: repo, encoding: "utf8" },
  );
  return (
    diff.status !== 0 ||
    diff.stdout
      .split("\0")
      .some(
        (path) =>
          path === BASELINE_PATH ||
          (path.startsWith(`${CONTRACTS}/`) && !path.endsWith(".test.ts")),
      )
  );
}

/**
 * The exit code of --check. A stale baseline fails, except where `since` names a
 * pull request's base and its changes stay away from the protocol.
 */
export function checkBaseline(
  committed: Protocol,
  released: Protocol,
  ref: string,
  since?: string,
  repo = join(import.meta.dir, ".."),
): number {
  if (sameProtocol(committed, released)) {
    console.log(`baseline matches ${ref}`);
    return 0;
  }
  const message = `${BASELINE_PATH} is not the worker protocol of ${ref}. Refresh it in a pull request: bun scripts/worker-protocol-baseline.ts --ref ${ref}`;
  if (since === undefined || reachesProtocol(repo, since)) {
    console.error(message);
    return 1;
  }
  console.log(`::notice::${message}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
  }
  return 0;
}

async function main() {
  const { values } = parseArgs({
    options: {
      ref: { type: "string" },
      check: { type: "boolean" },
      "changed-since": { type: "string" },
    },
  });
  if (values.check && values.ref === undefined) {
    // This checkout's baseline names HEAD, which a committed file never is.
    throw new Error("--check compares against a release: pass --ref vX.Y.Z");
  }
  const repo = join(import.meta.dir, "..");
  let protocol: Protocol;
  if (values.ref === undefined) {
    protocol = await describeTree(repo, null);
  } else {
    const ref = values.ref;
    if (!/^v\d+\.\d+\.\d+$/.test(ref)) {
      throw new Error(`--ref takes a release tag like v1.2.3, not ${ref}`);
    }
    const tree = mkdtempSync(join(tmpdir(), "worker-protocol-baseline-"));
    try {
      run(
        "git",
        ["worktree", "add", "--detach", tree, `${ref}^{commit}`],
        repo,
      );
      run("bun", ["install", "--frozen-lockfile"], tree);
      protocol = await describeTree(tree, ref);
    } finally {
      spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: repo });
      rmSync(tree, { recursive: true, force: true });
    }
  }
  if (values.check) {
    const committed = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
    process.exit(
      checkBaseline(
        committed,
        protocol,
        values.ref as string,
        values["changed-since"],
      ),
    );
  }
  writeFileSync(BASELINE_FILE, serialize(protocol));
  console.log(
    `wrote ${BASELINE_FILE} (${protocol.release ?? "unreleased"} ${protocol.commit})`,
  );
}

if (import.meta.main) {
  await main();
}
