#!/usr/bin/env bun
/**
 * Fails when a migration file the newest release tag shipped differs from the
 * working tree by even one byte, or when the journal entries it shipped are
 * not the front of the working tree's journal. A database that applied the
 * file keeps its hash and journal time, and the api refuses to start on a
 * file or entry that differs.
 *
 *   bun .github/scripts/shipped-migrations.ts [repo-dir] [--base <git-ref>]
 *
 * With --base (or SHIPPED_MIGRATIONS_BASE) the same comparison runs against
 * that ref too (a pull request's base), so a file main already has cannot change before a tag carries it.
 * A ref that cannot be resolved is an error, never a pass. Files the ref does
 * not have are not compared.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const FOLDER = "packages/db/migrations";
const JOURNAL = `${FOLDER}/meta/_journal.json`;
// Entry fields the migrator turns into the stored (when, hash) or statements.
const ENTRY_FIELDS = ["idx", "when", "tag", "version", "breakpoints"] as const;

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

function fix(file: string, ref: string, what = "") {
  return `이미 실린 migration은 고치지 말고 새 migration을 더하라: ${file}${what} (기준 ${ref})`;
}

/** One line per file that the ref has and the working tree changed or lost. */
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
    if (!now) changed.push(fix(path, tag, " (삭제됨)"));
    else if (!shipped.equals(now))
      changed.push(fix(path, tag, " (바이트가 다름)"));
  }
  return changed;
}

type Entry = Record<string, unknown>;

function entriesOf(text: string): Entry[] {
  return (JSON.parse(text) as { entries: Entry[] }).entries;
}

/** One line per journal entry the ref has that the working tree moved, changed or lost. */
export function journalChangedSince(root: string, ref: string): string[] {
  const shipped = entriesOf(
    must(root, ["show", `${ref}:${JOURNAL}`]).toString(),
  );
  const now = entriesOf(readFileSync(join(root, JOURNAL), "utf8"));
  const changed: string[] = [];
  for (const [i, entry] of shipped.entries()) {
    const cur = now[i];
    if (!cur) {
      changed.push(fix(JOURNAL, ref, ` (항목 ${i} 삭제됨)`));
      continue;
    }
    const diff = ENTRY_FIELDS.filter((f) => entry[f] !== cur[f]);
    if (diff.length > 0) {
      changed.push(
        fix(JOURNAL, ref, ` (항목 ${i} ${entry.tag}: ${diff.join(", ")} 다름)`),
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
  const changed = refs.flatMap((ref) => [
    ...changedSinceTag(root, ref),
    ...journalChangedSince(root, ref),
  ]);
  if (changed.length > 0) {
    console.error(changed.join("\n"));
    process.exit(1);
  }
  console.log(`migrations shipped in ${refs.join(" and ")} are unchanged`);
}
