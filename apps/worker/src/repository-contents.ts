import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { relative } from "node:path";
import { GitOutputLimitError, runGit, runGitBytes } from "./workspace.ts";
import { childOf } from "./workspace-tree.ts";

/** The ids of a tree's files: a repository of a million has some 41 MB. */
const TREE_LIMIT_BYTES = 128 * 1024 * 1024;
/** Git LFS's own bound on what it commits in a file's place. */
const LFS_POINTER_LIMIT_BYTES = 1024;

/** What makes a file on disk unlike what git has of it, in no way known here. */
const REWRITTEN = ["filter", "ident", "working-tree-encoding"];

/** What Git LFS commits in place of a file. */
const lfsPointer = (sha256: string, size: number) =>
  new TextEncoder().encode(
    `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${size}\n`,
  );

/** With the line endings git keeps of a text it checks out with others. */
const withLf = (bytes: Uint8Array) =>
  Buffer.from(
    Buffer.from(bytes).toString("latin1").replaceAll("\r\n", "\n"),
    "latin1",
  );

/** Whether the directory is a checkout's top: a submodule's `.git` is a file. */
export const isCheckout = (directory: string | Buffer): Promise<boolean> =>
  lstat(childOf(directory, Buffer.from(".git"))).then(
    () => true,
    () => false,
  );

/**
 * Answers of a file in the checkout at `root` whether the repository had what
 * is in it, under any name, before the session's own commits: where HEAD left
 * what was fetched, or in the workspace of a session without a repository, at
 * its first commit. One git keeps otherwise than it is on disk is known by its
 * line endings or its Git LFS pointer, and is taken for the repository's where
 * only running what rewrote it could tell. Nothing of the checkout runs, and
 * nothing is fetched.
 */
export function repositoryContents(
  root: string,
): (path: string | Buffer, sha256: string) => Promise<boolean> {
  const options = (maxStdoutBytes?: number): Parameters<typeof runGit>[1] => ({
    cwd: root,
    network: null,
    overrides: [["core.useReplaceRefs", "false"]],
    extra: { env: { GIT_NO_LAZY_FETCH: "1" } },
    redact: (text) => text,
    signal: new AbortController().signal,
    ...(maxStdoutBytes !== undefined && { maxStdoutBytes }),
  });
  const git = (args: string[], maxStdoutBytes?: number) =>
    runGit(args, options(maxStdoutBytes));
  const lines = async (args: string[]) => {
    const { code, stdout, stderr } = await git(args, TREE_LIMIT_BYTES);
    if (code !== 0) throw new Error(`git ${args[0]} failed: ${stderr}`);
    return stdout.split("\n").filter(Boolean);
  };
  const basesOf = async () => {
    const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code === 1) return [];
    if (head.code !== 0)
      throw new Error(`git rev-parse failed: ${head.stderr}`);
    const own = await lines([
      "rev-list",
      "--boundary",
      "HEAD",
      "--not",
      "--remotes",
    ]);
    const left = own.flatMap((one) =>
      one.startsWith("-") ? [one.slice(1)] : [],
    );
    if (left.length > 0) return left;
    return own.length > 0 && !(await lines(["remote"])).includes("origin")
      ? lines(["rev-list", "--max-parents=0", "HEAD"])
      : [head.stdout.trim()];
  };
  const read = async () => {
    const bases = await basesOf();
    const ids = new Set<string>();
    for (const base of bases) {
      const tree = ["ls-tree", "-r", "--full-tree", "--format=%(objectname)"];
      for (const id of await lines([...tree, base])) ids.add(id);
    }
    return { bases, ids };
  };
  /** Whether git rewrites the file as it checks it out, by its attributes. */
  const rewritten = async (at: string) => {
    const { code, stdout, stderr } = await git([
      "check-attr",
      "-z",
      ...REWRITTEN,
      "--",
      at,
    ]);
    if (code !== 0) throw new Error(`git check-attr failed: ${stderr}`);
    const said = stdout.split("\0");
    return REWRITTEN.some((_, nth) => {
      const value = said[nth * 3 + 2];
      return !["unspecified", "unset", "lfs"].includes(value ?? "");
    });
  };
  let had: ReturnType<typeof read> | undefined;
  return async (path, sha256) => {
    had ??= read();
    const { bases, ids } = await had;
    const [base] = bases;
    if (base === undefined) return false;
    const bytes = await readFile(path);
    const has = (blob: Uint8Array) =>
      ids.has(
        createHash(base.length === 64 ? "sha256" : "sha1")
          .update(`blob ${blob.length}\0`)
          .update(blob)
          .digest("hex"),
      );
    if (has(bytes) || has(lfsPointer(sha256, bytes.length))) return true;
    const text = bytes.includes("\r\n") ? withLf(bytes) : null;
    if (text !== null && has(text)) return true;
    const at = relative(root, path.toString());
    for (const one of bases) {
      const blob = await runGitBytes(
        ["cat-file", "blob", `${one}:${at}`],
        options(Math.max(LFS_POINTER_LIMIT_BYTES, text ? bytes.length : 0)),
      ).catch((error: unknown) => {
        // Longer than a pointer is, or than the text on disk.
        if (error instanceof GitOutputLimitError) return null;
        throw error;
      });
      if (blob === null || blob.code !== 0) continue;
      // One with line endings of both kinds is checked out with one.
      if (text?.equals(withLf(blob.stdout))) return true;
      const lines = new TextDecoder().decode(blob.stdout).split("\n");
      if (lines.includes(`oid sha256:${sha256}`)) return true;
    }
    return rewritten(at);
  };
}
