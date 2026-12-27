/** The newest release, for the scripts and tests that compare with it. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function must(command: string, args: string[], cwd: string): string {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd,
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

/**
 * Whether the tag exists, fetching it when this clone lacks it. Only a remote
 * that answers without the tag is a no; one that cannot be read throws.
 */
function hasTag(tag: string, repo: string): boolean {
  const ref = `refs/tags/${tag}`;
  if (must("git", ["tag", "--list", tag], repo).trim() === tag) return true;
  if (must("git", ["ls-remote", "origin", ref], repo) === "") return false;
  // --depth in a full clone would cut the history every worktree of it shares.
  const shallow = must("git", ["rev-parse", "--is-shallow-repository"], repo);
  const depth = shallow.trim() === "true" ? ["--depth=1"] : [];
  must(
    "git",
    ["fetch", "--no-tags", ...depth, "origin", `${ref}:${ref}`],
    repo,
  );
  return true;
}

/** Whether release-auto.sh made the tag, on a commit that lists it first. */
function isRelease(tag: string, repo: string): boolean {
  const ref = `refs/tags/${tag}`;
  const message = must(
    "git",
    ["for-each-ref", "--format=%(objecttype) %(contents)", ref],
    repo,
  );
  const changelog = must("git", ["show", `${ref}:CHANGELOG.md`], repo);
  return (
    /^tag [\s\S]*\nCreated by the Images run \d+ /.test(message) &&
    /^## (v\S+)$/m.exec(changelog)?.[1] === tag
  );
}

/**
 * The newest version of CHANGELOG.md that was released. The heading decides,
 * not the list of tags: a tag nobody released names no version here, and a
 * branch keeps the release its own CHANGELOG.md knows. A tag of a listed
 * version that no release made throws.
 */
export function newestRelease(repo: string): string {
  const changelog = readFileSync(join(repo, "CHANGELOG.md"), "utf8");
  for (const [, version] of changelog.matchAll(/^## (v\d+\.\d+\.\d+)$/gm)) {
    if (version === undefined || !hasTag(version, repo)) continue;
    if (isRelease(version, repo)) return version;
    throw new Error(
      `the tag ${version} was not made by a release run (images.yml release-tag). If origin has no such tag, remove it from this clone; a v* tag of origin cannot be moved or deleted, so tell the repository's owner`,
    );
  }
  throw new Error("no version of CHANGELOG.md has a tag");
}
