#!/usr/bin/env bun
/**
 * Fails when a migration file the newest release tag shipped differs from the
 * working tree by even one byte. A database that applied the file keeps its
 * hash, and the api refuses to start on a file that hashes differently.
 *
 *   bun .github/scripts/shipped-migrations.ts [repo-dir]
 *
 * Files the tag does not have are not compared.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const FOLDER = "packages/db/migrations";

const RELEASE = /^v(\d+)\.(\d+)\.(\d+)$/;

function git(root: string, args: string[]) {
  return spawnSync("git", args, {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
  });
}

function must(root: string, args: string[]): Buffer {
  const run = git(root, args);
  if (run.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  }
  return run.stdout;
}

export function newest(tags: string[]): string | undefined {
  const num = (tag: string) => RELEASE.exec(tag)?.slice(1).map(Number) ?? [];
  return tags
    .filter((tag) => RELEASE.test(tag))
    .sort((a, b) => {
      const [x, y] = [num(a), num(b)];
      return (
        (x[0] ?? 0) - (y[0] ?? 0) ||
        (x[1] ?? 0) - (y[1] ?? 0) ||
        (x[2] ?? 0) - (y[2] ?? 0)
      );
    })
    .at(-1);
}

/** The newest release tag, fetched from origin when the checkout has none. */
function newestTag(root: string): string {
  const local = newest(must(root, ["tag", "-l", "v*"]).toString().split("\n"));
  if (local) return local;
  const remote = newest(
    must(root, ["ls-remote", "--tags", "origin", "refs/tags/v*"])
      .toString()
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? ""),
  );
  if (!remote) throw new Error("no v* release tag, locally or on origin");
  must(root, [
    "fetch",
    "--quiet",
    "--no-tags",
    "--depth=1",
    "origin",
    `+refs/tags/${remote}:refs/tags/${remote}`,
  ]);
  return remote;
}

/** One line per file that the tag shipped and the working tree changed or lost. */
export function changedSinceTag(root: string, tag: string): string[] {
  const files = must(root, ["ls-tree", "-r", "-z", "--name-only", tag, FOLDER])
    .toString()
    .split("\0")
    .filter((path) => path.endsWith(".sql"));
  const changed: string[] = [];
  for (const path of files) {
    const shipped = must(root, ["show", `${tag}:${path}`]);
    let now: Buffer | undefined;
    try {
      now = readFileSync(join(root, path));
    } catch {}
    if (!now) changed.push(`${path}: deleted since ${tag}`);
    else if (!shipped.equals(now)) changed.push(`${path}: differs from ${tag}`);
  }
  return changed;
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? ".");
  const tag = newestTag(root);
  const changed = changedSinceTag(root, tag);
  if (changed.length > 0) {
    console.error(changed.join("\n"));
    console.error(
      `${changed.length} migration file(s) shipped in ${tag} changed. A database that already applied one fails its readiness check on the new bytes; put a new explanation in a new migration or outside the file, and restore it with: git checkout ${tag} -- <file>`,
    );
    process.exit(1);
  }
  console.log(`migrations shipped in ${tag} are unchanged`);
}
