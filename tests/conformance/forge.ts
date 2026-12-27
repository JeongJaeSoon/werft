import { docker, serviceContainer } from "./docker.ts";
import type { EngineFixture } from "./engine.ts";

/**
 * Runs git in the fake forge's repository. The glob must name exactly one
 * repository, so a leftover from an earlier crash fails loudly instead of
 * splitting git's arguments.
 */
async function forgeGit(
  engine: EngineFixture,
  args: string[],
): Promise<string> {
  const repo = `/tmp/testkit-fake-github-*/agent/${engine.repositoryId}.git`;
  return docker([
    "exec",
    await serviceContainer("fake-git"),
    "sh",
    "-c",
    `n=0; for d in ${repo}; do n=$((n+1)); dir=$d; done; [ "$n" = 1 ] || exit 3; exec git --git-dir="$dir" "$@"`,
    "sh",
    ...args,
  ]);
}

/** The commit the forge holds on the branch, or null. */
export async function forgeBranch(
  engine: EngineFixture,
  branch: string,
): Promise<string | null> {
  const sha = (
    await forgeGit(engine, [
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${branch}`,
    ])
  ).trim();
  return sha === "" ? null : sha;
}

/** A file's content at a commit the forge holds. */
export async function forgeFile(
  engine: EngineFixture,
  commit: string,
  file: string,
): Promise<string> {
  return (await forgeGit(engine, ["show", `${commit}:${file}`])).trim();
}
