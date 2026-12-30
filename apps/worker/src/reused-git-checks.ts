import { rm } from "node:fs/promises";
import { join } from "node:path";
import { askOriginForMissing, mayLackContents } from "./promisor-remotes.ts";
import { PREVIOUS_CONFIG } from "./reused-git-directory.ts";
import { check, type Git } from "./workspace.ts";

/**
 * Writes back which branch of origin each branch of the volume followed, from
 * the config the new one replaced and nothing else of it, and that origin has
 * the contents the volume may lack.
 */
export async function restoreTracking(git: Git, root: string): Promise<void> {
  const previous = join(root, ".git", PREVIOUS_CONFIG);
  if (await mayLackContents(join(root, ".git"))) {
    await askOriginForMissing((args) => check(git(args), "config"));
  }
  // Exit 1 is no match, or no such file.
  const listed = await git([
    "config",
    "--file",
    previous,
    "--no-includes",
    "-z",
    "--get-regexp",
    "^branch\\..*\\.(remote|merge)$",
  ]);
  const found = new Map<string, { remote?: string; merge?: string }>();
  for (const entry of listed.code === 0 ? listed.stdout.split("\0") : []) {
    const [key = "", value = ""] = entry.split("\n");
    const match = /^branch\.(.*)\.(remote|merge)$/.exec(key);
    if (match === null) continue;
    const [, branch = "", part] = match;
    found.set(branch, { ...found.get(branch), [part as "remote"]: value });
  }
  for (const [branch, { remote, merge }] of found) {
    if (remote !== "origin" || !merge?.startsWith("refs/heads/")) continue;
    await check(git(["config", `branch.${branch}.remote`, remote]), "config");
    await check(git(["config", `branch.${branch}.merge`, merge]), "config");
  }
  await rm(previous, { force: true });
}

/**
 * Whether the objects left on the volume cannot be built on. A full check: one
 * that looks at connectivity alone passes an object whose content no longer
 * matches its name.
 */
export async function unsoundObjects(git: Git): Promise<boolean> {
  const checked = await git([
    "fsck",
    "--full",
    "--no-dangling",
    "--no-progress",
  ]);
  return checked.code !== 0;
}
