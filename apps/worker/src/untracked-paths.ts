import { join } from "node:path";
import { OutsideError } from "@werft-ai/runtime-core";
import { namesOf } from "./capture-checks.ts";
import { because, type CaptureRefused, refused } from "./capture-refusal.ts";
import { GitOutputLimitError } from "./workspace.ts";

/** The longest path Linux hands back, plus its NUL. */
const PATH_BYTES = 4096 + 1;

/**
 * The untracked, unignored paths of the workspace as the `index` copy
 * sees them, or why a capture refuses them: a nested repository, more of
 * them than a checkpoint carries, a name that is not UTF-8.
 */
export async function untrackedPaths(
  git: (
    args: string[],
    env: Record<string, string>,
    maxStdoutBytes: number,
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
  root: string,
  index: string,
  limits: { maxUntrackedFiles: number },
): Promise<string[] | CaptureRefused> {
  let listed: Uint8Array;
  try {
    // Against the workspace's repository: a file its own excludes leave
    // out is left out like an ignored one.
    const others = await git(
      ["ls-files", "-z", "--others", "--exclude-standard"],
      {
        GIT_DIR: join(root, ".git"),
        GIT_INDEX_FILE: index,
        GIT_WORK_TREE: root,
      },
      (limits.maxUntrackedFiles + 1) * PATH_BYTES,
    );
    if (others.code !== 0) {
      throw new OutsideError(
        "git",
        `git ls-files failed (exit ${others.code}): ${others.stderr.trim()}`,
      );
    }
    listed = others.stdout;
  } catch (error) {
    if (!(error instanceof GitOutputLimitError)) throw error;
    return refused(
      `more untracked files than the ${limits.maxUntrackedFiles} a checkpoint carries`,
      true,
    );
  }
  const others = namesOf(listed);
  if (others === undefined) {
    return refused(
      because("file_name", "an untracked file's name is not valid UTF-8"),
    );
  }
  const paths = others.split("\0").filter((path) => path !== "");
  const nested = paths.find((path) => path.endsWith("/"));
  if (nested !== undefined) {
    return refused(
      because(
        "nested_repository",
        `untracked ${nested} is a nested repository, which a checkpoint cannot carry (a git worktree or clone inside the workspace is one; a branch made with git switch -c in the workspace itself is not)`,
        nested,
      ),
    );
  }
  if (paths.length > limits.maxUntrackedFiles) {
    return refused(
      `${paths.length} untracked files, over the ${limits.maxUntrackedFiles} a checkpoint carries`,
      true,
    );
  }
  return paths;
}
