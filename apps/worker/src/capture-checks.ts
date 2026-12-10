import { constants } from "node:fs";
import { open, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Git, GitResult } from "./workspace.ts";

/** Why `add -u` against this repository would not stage what is on disk. */
export async function unrepresentable(
  git: Git,
  gitDirectory: string,
): Promise<string | undefined> {
  const shallow = await git(["rev-parse", "--is-shallow-repository"]);
  if (shallow.code !== 0 || shallow.stdout.trim() !== "false") {
    return "the workspace is a shallow clone";
  }
  const flags: Array<[string, string]> = [
    ["core.sparseCheckout", "uses sparse checkout"],
    ["core.splitIndex", "uses a split index"],
  ];
  for (const [key, what] of flags) {
    const value = await git(["config", "--bool", "--get", key]);
    if (value.code === 0 && value.stdout.trim() === "true") {
      return `the workspace ${what}`;
    }
  }
  const partial = await git([
    "config",
    "--get-regexp",
    "^(extensions\\.partialclone|remote\\..*\\.promisor)$",
  ]);
  if (partial.code === 0 && partial.stdout.trim() !== "") {
    return "the workspace is a partial clone";
  }
  const shared = (await readdir(gitDirectory)).find((name) =>
    name.startsWith("sharedindex."),
  );
  if (shared !== undefined) return "the workspace uses a split index";
  const staged = await required(git(["ls-files", "-z", "--stage"]), "ls-files");
  for (const entry of staged.split("\0")) {
    if (entry === "") continue;
    const [meta = "", path = ""] = entry.split("\t");
    const [mode, , stageNumber] = meta.split(" ");
    if (stageNumber !== "0") return `${path} has unresolved merge conflicts`;
    if (mode === "160000") {
      return `${path} is a submodule (a git worktree or clone inside the workspace, once added, is one; a branch made with git switch -c in the workspace itself is not)`;
    }
  }
  const tagged = await required(git(["ls-files", "-z", "-v"]), "ls-files");
  for (const entry of tagged.split("\0")) {
    if (entry === "") continue;
    const tag = entry.slice(0, 1);
    const path = entry.slice(2);
    if (tag === "S") return `${path} is marked skip-worktree`;
    if (tag !== tag.toUpperCase()) return `${path} is marked assume-unchanged`;
  }
  return undefined;
}

/**
 * Copies the workspace index without following a symlink planted in its
 * place; the copy is what gets staged into. A missing index is refused, not
 * read as empty: staging into an empty one would drop every tracked file an
 * ignore rule matches, and list the rest as untracked.
 */
export async function copyIndex(
  gitDirectory: string,
  destination: string,
  limit: number,
): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      join(gitDirectory, "index"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return "the workspace has no index";
    if (code === "ELOOP") return "the workspace index is a symlink";
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return "the workspace index is not a regular file";
    if (info.size > limit) {
      return `the workspace index is ${info.size} bytes, over the ${limit} a checkpoint reads`;
    }
    // One byte past what fstat said, so an index still growing is noticed.
    const buffer = new Uint8Array(info.size + 1);
    let filled = 0;
    while (filled < buffer.byteLength) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.byteLength - filled,
      );
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled !== info.size)
      return "the workspace index changed while it was read";
    await writeFile(destination, buffer.subarray(0, filled));
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function required(
  result: Promise<GitResult>,
  step: string,
): Promise<string> {
  const { code, stderr, stdout } = await result;
  if (code !== 0) {
    throw new Error(`git ${step} failed (exit ${code}): ${stderr.trim()}`);
  }
  return stdout;
}
