/** The newest release, for the scripts and tests that compare with it. */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function must(
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): string {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")}: ${stderr?.trim() || String(error)}`,
    );
  }
  return stdout;
}

const tags = (command: string, repo: string) =>
  must(
    "bash",
    [join(import.meta.dirname, "release-tags.sh"), command],
    repo,
  ).trim();

/**
 * The newest version of CHANGELOG.md that was released, its tag fetched when
 * this clone lacks it. release-tags.sh says which tags count.
 */
export const newestRelease = (repo: string): string => tags("newest", repo);

/** The same, of those whose GitHub Release is published (GH_REPO, GH_TOKEN). */
export const newestPublished = (repo: string): string =>
  tags("newest-published", repo);

/** A line for each v* tag that is passed over, and why. */
export const otherTags = (repo: string): string[] =>
  tags("others", repo).split("\n").filter(Boolean);
