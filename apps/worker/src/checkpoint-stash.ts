import type { Git } from "./workspace.ts";

/**
 * Whether a capture carries the workspace's `git stash` entries by default
 * (`CHECKPOINT_STASH_PREFIX`). Off until the release after the one whose API
 * and restore accept those refs: an older API's finalize refuses them, and so
 * every checkpoint.
 */
export const CHECKPOINT_STASH_WRITE = false;

/** Git as a capture runs it in the workspace, with what to feed its stdin. */
export type StashGit = (
  args: string[],
  input?: string,
) => Promise<{ code: number; stdout: string }>;

/**
 * The commits of the workspace's stash entries, newest first, and how many
 * entries were left out. An entry made with `--all` holds ignored files in
 * its third parent, and a checkpoint never carries those, so it stays behind
 * whole; so does one with a path that is not UTF-8, which cannot be asked
 * about.
 */
export async function readStashes(
  git: StashGit,
): Promise<{ commits: string[]; ignored: number }> {
  const listed = await git(["stash", "list", "--format=%H"]);
  if (listed.code !== 0) throw new Error("git stash list failed");
  const commits: string[] = [];
  let ignored = 0;
  for (const commit of listed.stdout.split("\n")) {
    if (commit === "") continue;
    if (await holdsIgnored(git, commit)) ignored += 1;
    else commits.push(commit);
  }
  return { commits, ignored };
}

async function holdsIgnored(git: StashGit, stash: string): Promise<boolean> {
  const untracked = `${stash}^3`;
  if ((await git(["rev-parse", "--verify", "--quiet", untracked])).code !== 0) {
    return false;
  }
  const files = await git(["ls-tree", "-r", "-z", "--name-only", untracked]);
  if (files.code !== 0) throw new Error("git ls-tree failed");
  // A byte that is not UTF-8 reads back as U+FFFD, and the name asked about
  // would not be the file's own.
  if (files.stdout.includes("\ufffd")) return true;
  const checked = await git(
    ["check-ignore", "-z", "--stdin", "--no-index"],
    files.stdout,
  );
  // 0: some are ignored, 1: none are.
  if (checked.code > 1) throw new Error("git check-ignore failed");
  return checked.code === 0;
}

/**
 * Writes the stash list again from the entries a checkpoint carried, oldest
 * first so the newest ends up at `stash@{0}`. Each goes back under its own
 * message and committer, which is what `git stash list` shows. Answers the
 * commits git would not store; the rest of the restore does not depend on
 * them.
 */
export async function restoreStashes(
  newestFirst: readonly string[],
  git: (env: Record<string, string>) => Git,
): Promise<string[]> {
  const skipped: string[] = [];
  for (const stash of [...newestFirst].reverse()) {
    const shown = await git({})([
      "show",
      "--no-patch",
      "--date=raw",
      "--format=%cn%x00%ce%x00%cd%x00%B",
      stash,
    ]);
    const [name, email, date, message] = shown.stdout.split("\0");
    if (shown.code !== 0 || message === undefined) {
      skipped.push(stash);
      continue;
    }
    const stored = await git({
      GIT_COMMITTER_NAME: name as string,
      GIT_COMMITTER_EMAIL: email as string,
      GIT_COMMITTER_DATE: date as string,
    })(["stash", "store", "-m", message.replace(/\n+$/, ""), stash]);
    if (stored.code !== 0) skipped.push(stash);
  }
  return skipped;
}
