// The pre-push hook: typechecks the packages a push changes and runs the tests
// `bun run test:changed` picks for its files. A failure stops the push. CI
// checks the same again and the rest: the packages that depend on the changed
// ones, and every other test (docs/ci/checks.md).
//
// The checks read the files in the checkout, so a ref that is not checked out
// is pushed without them, and an uncommitted change can affect the result.
//
// The git setting `hooks.beforeHeavyChecks`, when set, is a shell command to
// run once before the checks, for example to wait for a turn on a shared
// machine. If it fails, the push stops. It does not run when there is nothing
// to check. Like every git setting it is the user's own: no file in the
// repository can set it.
import { join } from "node:path";
import { git, planFor, pushTargets, testRun } from "../changed.ts";
import { generateApi } from "../generate-api.ts";
import {
  type Result,
  run,
  type Target,
  typecheckTargets,
  workspaces,
} from "../typecheck.ts";

const root = join(import.meta.dir, "../..");

// Prose and pictures, which neither the typecheck nor a test imports.
const NOT_CODE = /\.(mdx?|png|jpe?g|gif|svg|webp)$/;

/**
 * The code files a push changes, from the lines git gives the hook:
 * `<local ref> <local sha> <remote ref> <remote sha>`.
 *
 * A file counts when it differs from both main and the remote branch, so main's
 * own changes are left out after a merge, and so is what an earlier push sent.
 * `unchecked` names the refs with such files that are not checked out.
 */
export function pushedFiles(
  lines: string[],
  run: (...args: string[]) => string[],
) {
  const files = new Set<string>();
  const unchecked: string[] = [];
  const [head] = run("rev-parse", "HEAD");
  const diff = (...range: string[]) =>
    run("diff", "--name-only", "--no-renames", ...range);

  for (const line of lines) {
    const [ref = "", sha = "", , remote = ""] = line.split(" ");
    if (/^0+$/.test(sha)) continue; // The push deletes the branch.
    let changed = diff(`origin/main...${sha}`).filter(
      (file) => !NOT_CODE.test(file),
    );
    try {
      const sinceLastPush = new Set(diff(remote, sha));
      changed = changed.filter((file) => sinceLastPush.has(file));
    } catch {
      // A new branch, or a remote commit that was never fetched: check the
      // whole branch.
    }
    if (changed.length === 0) continue;
    if (sha === head) for (const file of changed) files.add(file);
    else unchecked.push(ref);
  }
  return { files: [...files], unchecked };
}

/** Runs the targets one after another and says so when they all passed. */
async function runGroup(name: string, targets: Target[]) {
  const failed: Result[] = [];
  let seconds = 0;
  for (const target of targets) {
    const result = await run(target);
    seconds += result.seconds;
    if (result.exitCode !== 0) failed.push(result);
  }
  if (targets.length > 0 && failed.length === 0)
    console.log(`  ok  ${name}  ${seconds.toFixed(0)}s`);
  return failed;
}

/** The command that runs a target again from the root of the repository. */
function rerun({ name, cwd, command }: Target) {
  const line = command.join(" ");
  return cwd === root ? line : `(cd ${name} && ${line})`;
}

async function main() {
  const lines = (await Bun.stdin.text()).split("\n").filter(Boolean);
  let pushed: ReturnType<typeof pushedFiles>;
  try {
    pushed = pushedFiles(lines, git);
  } catch (error) {
    console.error(
      `pre-push: not pushed, cannot compare with origin/main (run \`git fetch origin main\`): ${error}`,
    );
    return 1;
  }
  for (const ref of pushed.unchecked)
    console.log(`pre-push: ${ref} is not checked out here, check it in CI`);

  const types = pushTargets(pushed.files, workspaces(), typecheckTargets());
  const plan = planFor("test", pushed.files);
  if (plan.run === "defer") console.log(`pre-push: tests ${plan.message}`);
  const tests = (plan.run === "test" ? plan.files : []).map((file): Target => {
    const { argv, env } = testRun([`./${file}`], process.env);
    return { name: file, cwd: root, command: argv, env };
  });
  const checks = [...types, ...tests];
  if (checks.length === 0) {
    console.log("pre-push: nothing to check");
    return 0;
  }

  const setting = Bun.spawnSync([
    "git",
    "config",
    "--get",
    "hooks.beforeHeavyChecks",
  ]);
  const before = setting.stdout.toString().trim();
  if (before) {
    console.log("pre-push: waiting for your hooks.beforeHeavyChecks command");
    // Not spawnSync: bun's --no-orphans (see pre-push) misses that an
    // interrupted push is gone while a synchronous child runs.
    const { exited } = Bun.spawn(["sh", "-c", before], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    if ((await exited) !== 0) {
      console.error("pre-push: not pushed, that command failed. Push again.");
      return 1;
    }
  }

  console.log("pre-push: checking what this push changes, CI checks the rest");
  const started = performance.now();
  generateApi();
  // One tsc at a time, since each takes gigabytes, with the tests beside it.
  const failed = (
    await Promise.all([
      runGroup(`types: ${types.map(({ name }) => name).join(" ")}`, types),
      runGroup(`tests: ${tests.length} files`, tests),
    ])
  ).flat();
  const seconds = ((performance.now() - started) / 1000).toFixed(0);
  if (failed.length === 0) {
    console.log(`pre-push: passed in ${seconds}s`);
    return 0;
  }
  for (const { name, output } of failed)
    console.error(`\nFAILED ${name}\n${output.trim()}`);
  const again = checks
    .filter(({ name }) => failed.some((result) => result.name === name))
    .map((target) => `  ${rerun(target)}`);
  console.error(
    `\npre-push: not pushed, ${failed.length} of ${checks.length} checks failed. Fix them, commit and push again. To run them yourself:\n${again.join("\n")}`,
  );
  return 1;
}

if (import.meta.main) process.exit(await main());
