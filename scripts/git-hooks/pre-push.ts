// The pre-push hook: typechecks and tests the files a push changes, with
// `bun run typecheck:changed` and `bun run test:changed`. A failure stops the
// push. Tests that `test:changed` leaves to CI do not.
//
// The checks read the files in the checkout, so a ref that is not checked out
// is pushed without them, and an uncommitted change can affect the result.
//
// The git setting `hooks.beforeHeavyChecks`, when set, is a shell command to
// run once before the checks, for example to wait for a turn on a shared
// machine. If it fails, the push stops. It does not run when there is nothing
// to check. Like every git setting it is the user's own: no file in the
// repository can set it.
import { DEFERRED, git, planFor } from "../changed.ts";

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

// Not spawnSync: bun's --no-orphans (see pre-push) misses that an interrupted
// push is gone while a synchronous child runs.
const run = (...argv: string[]) =>
  Bun.spawn(argv, { stdio: ["ignore", "inherit", "inherit"] }).exited;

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
  if (pushed.files.length === 0) {
    console.log("pre-push: nothing to check");
    return 0;
  }

  const checks: string[] = [];
  for (const mode of ["typecheck", "test"] as const) {
    const plan = planFor(mode, pushed.files);
    if (plan.run === mode) checks.push(`${mode}:changed`);
    else if ("message" in plan)
      console.log(`pre-push: ${mode}: ${plan.message}`);
  }
  if (checks.length === 0) return 0;

  const setting = Bun.spawnSync([
    "git",
    "config",
    "--get",
    "hooks.beforeHeavyChecks",
  ]);
  const before = setting.stdout.toString().trim();
  if (before) {
    console.log("pre-push: waiting for your hooks.beforeHeavyChecks command");
    if ((await run("sh", "-c", before)) !== 0) {
      console.error("pre-push: not pushed, that command failed. Push again.");
      return 1;
    }
  }

  const failed: string[] = [];
  for (const check of checks) {
    console.log(`\npre-push: bun run ${check}`);
    const code = await run(
      "bun",
      "--no-env-file",
      "run",
      "--silent",
      check,
      "--files",
      ...pushed.files,
    );
    if (code !== 0 && code !== DEFERRED) failed.push(check);
  }
  if (failed.length === 0) return 0;
  console.error(
    `\npre-push: not pushed, these failed. Fix them, commit and push again. To run them yourself:\n${failed.map((check) => `  bun run ${check}`).join("\n")}`,
  );
  return 1;
}

if (import.meta.main) process.exit(await main());
