#!/usr/bin/env bun
/**
 * Fails when a migration file the newest release tag shipped differs from the
 * working tree by even one byte. A database that applied the file keeps its
 * hash and time, and the api refuses to start on another file.
 *
 *   bun .github/scripts/shipped-migrations.ts [repo-dir] [--base <git-ref>]
 *
 * With --base (or SHIPPED_MIGRATIONS_BASE) the same comparison runs against
 * that ref too (a pull request's base), so a file main already has cannot change before a tag carries it.
 * A ref that cannot be resolved is an error, never a pass. Files the ref does
 * not have are not compared.
 *
 * The baseline took the place of the migrations of the releases before it, and
 * that was allowed once: such a file may be gone only where baseline.json lists
 * it with the hash and the time those databases have. A ref that has
 * baseline.json lets nothing go, and the list itself cannot change, so no
 * later migration can join it.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stampOf } from "../../packages/db/src/migration-journal.ts";

export const FOLDER = "packages/db/migrations";
const BASELINE = `${FOLDER}/baseline.json`;
/** Where the releases before the baseline kept the times of numbered files. */
const JOURNAL = `${FOLDER}/meta/_journal.json`;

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

function read(root: string, path: string): Buffer | undefined {
  try {
    return readFileSync(join(root, path));
  } catch {
    return undefined;
  }
}

interface Listed {
  readonly tag: string;
  readonly when: number;
  readonly hash: string;
}

const listOf = (json: Buffer | undefined): Listed[] =>
  json ? JSON.parse(json.toString()).migrations : [];

/** One line per migration that the ref has and the working tree changed or lost. */
export function changedSince(root: string, ref: string): string[] {
  const files = must(root, ["ls-tree", "-r", "-z", "--name-only", ref, FOLDER])
    .toString()
    .split("\0");
  const show = (path: string) => must(root, ["show", `${ref}:${path}`]);
  const replaced = new Map<string, Listed>();
  const numbered = new Map<string, number>();
  if (!files.includes(BASELINE)) {
    for (const entry of listOf(read(root, BASELINE))) {
      replaced.set(`${FOLDER}/${entry.tag}.sql`, entry);
    }
    if (files.includes(JOURNAL)) {
      const { entries } = JSON.parse(show(JOURNAL).toString()) as {
        entries: Listed[];
      };
      for (const { tag, when } of entries) numbered.set(tag, when);
    }
  }
  const changed: string[] = [];
  for (const path of files) {
    if (!path.endsWith(".sql") && path !== BASELINE) continue;
    const shipped = show(path);
    const now = read(root, path);
    const entry = replaced.get(path);
    let what: string | undefined;
    if (now) {
      if (!shipped.equals(now)) what = "바이트가 다름";
    } else if (!entry) {
      what = "삭제됨";
    } else if (
      entry.hash !== createHash("sha256").update(shipped).digest("hex")
    ) {
      what = "baseline.json의 hash가 다름";
    } else if (entry.when !== (stampOf(entry.tag) ?? numbered.get(entry.tag))) {
      what = "baseline.json의 when이 다름";
    }
    if (what) {
      changed.push(
        `이미 실린 migration은 고치지 말고 새 migration을 더하라: ${path} (${what}) (기준 ${ref})`,
      );
    }
  }
  return changed;
}

/** The ref must name a commit; a missing base fails instead of passing. */
export function resolveBase(root: string, ref: string): string {
  const run = git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  if (run.status !== 0) throw new Error(`base ${ref} cannot be resolved`);
  return run.stdout.toString().trim();
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--base");
  const flag = at >= 0 ? args.splice(at, 2)[1] : undefined;
  if (at >= 0 && !flag) throw new Error("--base needs a git ref");
  const baseRef = flag || process.env.SHIPPED_MIGRATIONS_BASE || undefined;
  const root = resolve(args[0] ?? ".");
  const refs = [newestTag(root)];
  if (baseRef) refs.push(resolveBase(root, baseRef));
  const changed = refs.flatMap((ref) => changedSince(root, ref));
  if (changed.length > 0) {
    console.error(changed.join("\n"));
    process.exit(1);
  }
  console.log(`migrations shipped in ${refs.join(" and ")} are unchanged`);
}
