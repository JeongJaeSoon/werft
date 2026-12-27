/**
 * The worker protocol baseline: the protocol of the oldest worker in the
 * support window, which the contract test holds the current tree to.
 *
 *   bun scripts/worker-protocol-baseline.ts                 this checkout, release null
 *   bun scripts/worker-protocol-baseline.ts --ref v1.2.3    that tag, from a temporary worktree
 *   bun scripts/worker-protocol-baseline.ts --ref v1.2.3 --check
 *                                                           exit 1 unless the committed file is exactly that
 *   ... --check --changed-since HEAD^1                      for a pull request: a stale file is only a
 *                                                           notice unless HEAD's protocol differs from
 *                                                           that revision's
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
import { deleteStale } from "./lib/worker-protocol-accepted.ts";
import {
  type ContractsModule,
  compatibilityProblems,
  describeProtocol,
  type Protocol,
  sameProtocol,
} from "./lib/worker-protocol-compat.ts";

const BASELINE_PATH = "tests/fixtures/worker-protocol-baseline.json";
export const BASELINE_FILE = join(import.meta.dir, "..", BASELINE_PATH);
const REPO = join(import.meta.dir, "..");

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
  responses?: "output",
): Promise<Protocol> {
  const contracts = (await import(
    join(root, "packages/contracts/src/index.ts")
  )) as Partial<ContractsModule>;
  if (!contracts.WORKER_PROTOCOL_ROUTES || !contracts.apiErrorResponseSchema) {
    throw new Error(
      `${release ?? root} has no WORKER_PROTOCOL_ROUTES table; a baseline needs a tree from after the table was introduced`,
    );
  }
  const z = await import(
    Bun.resolveSync("zod", join(root, "packages/contracts"))
  );
  const commit = run("git", ["rev-parse", "HEAD"], root);
  return describeProtocol(
    contracts as ContractsModule,
    z,
    { release, commit },
    responses,
  );
}

/** `revision`'s protocol, read from a temporary worktree with its own dependencies. */
async function describeRevision(
  revision: string,
  release: string | null,
): Promise<Protocol> {
  const tree = mkdtempSync(join(tmpdir(), "worker-protocol-baseline-"));
  try {
    run(
      "git",
      ["worktree", "add", "--detach", tree, `${revision}^{commit}`],
      REPO,
    );
    run("bun", ["install", "--frozen-lockfile"], tree);
    return await describeTree(tree, release);
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: REPO });
    rmSync(tree, { recursive: true, force: true });
  }
}

export function serialize(protocol: Protocol): string {
  return `${JSON.stringify(protocol, null, 2)}\n`;
}

/**
 * Whether HEAD speaks another protocol than `base`. A side that cannot be
 * described counts as another protocol.
 */
export async function changesProtocol(
  base: string,
  describe = (revision: string) => describeRevision(revision, null),
): Promise<boolean> {
  try {
    const before = await describe(base);
    const after = await describe("HEAD");
    return !sameProtocol({ ...before, commit: "" }, { ...after, commit: "" });
  } catch (error) {
    console.error(error);
    return true;
  }
}

/**
 * The exit code of --check. A stale baseline fails, except where `changes`
 * tells that a pull request leaves the protocol as it was.
 */
export async function checkBaseline(
  committed: Protocol,
  released: Protocol,
  ref: string,
  changes?: () => Promise<boolean>,
): Promise<number> {
  if (sameProtocol(committed, released)) {
    console.log(`baseline matches ${ref}`);
    return 0;
  }
  const message = `${BASELINE_PATH} is not the worker protocol of ${ref}. Refresh it in a pull request: bun scripts/worker-protocol-baseline.ts --ref ${ref}`;
  if (changes === undefined || (await changes())) {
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
  let protocol: Protocol;
  if (values.ref === undefined) {
    protocol = await describeTree(REPO, null);
  } else {
    if (!/^v\d+\.\d+\.\d+$/.test(values.ref)) {
      throw new Error(
        `--ref takes a release tag like v1.2.3, not ${values.ref}`,
      );
    }
    protocol = await describeRevision(values.ref, values.ref);
  }
  if (values.check) {
    const committed = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
    const base = values["changed-since"];
    process.exit(
      await checkBaseline(
        committed,
        protocol,
        values.ref as string,
        base === undefined ? undefined : () => changesProtocol(base),
      ),
    );
  }
  writeFileSync(BASELINE_FILE, serialize(protocol));
  console.log(
    `wrote ${BASELINE_FILE} (${protocol.release ?? "unreleased"} ${protocol.commit})`,
  );
  const stale = deleteStale(
    compatibilityProblems(protocol, await describeTree(REPO, null, "output")),
  );
  if (stale.length > 0) {
    console.log(`deleted accepted differences: ${stale.join(", ")}`);
  }
}

if (import.meta.main) {
  await main();
}
