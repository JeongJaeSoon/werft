import {
  lstat,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { WorkerScope, WorkspaceDescriptor } from "@werft-ai/contracts";
import type { WorkerGatewayClient } from "@werft-ai/runtime-core";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import { localGit } from "./checkpoint-restore.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { RESTORE_SPOOL_PREFIX } from "./restore-plan-parts.ts";
import { settleReusedGitDirectory } from "./reused-git-directory.ts";
import {
  check,
  storableRepositoryUrl,
  sweepWorkerScratch,
} from "./workspace.ts";

/** Whether a volume is sealed on the way out, and a sealed one reused. */
export const WORKSPACE_REUSE: boolean = false;

/** Says which seal this disk is; the server alone says whether it holds. */
export const stampPath = (root: string): string =>
  join(root, ".git", "werft-workspace-stamp");

/**
 * Makes the disk safe for git to read where it carries the seal `nonce`
 * names, or says why it is restored over. File operations alone until the git
 * directory is settled.
 */
export async function openSealedDisk(input: {
  root: string;
  nonce: string;
  repository: WorkspaceDescriptor["repository"];
  signal: AbortSignal;
}): Promise<string | undefined> {
  const { root, repository, signal } = input;
  const path = stampPath(root);
  const found = await lstat(path).catch(() => null);
  if (found?.isFile() !== true || found.size !== input.nonce.length) {
    return "the disk carries no seal";
  }
  if ((await readFile(path, "utf8")) !== input.nonce) {
    return "the disk carries another seal";
  }
  // Spent: a disk this attempt goes on to change is not the sealed one.
  await rm(path);
  const unsettled = await settleReusedGitDirectory(root);
  if (unsettled !== undefined) return unsettled;
  if (
    (await readdir(root)).some((name) => name.startsWith(RESTORE_SPOOL_PREFIX))
  ) {
    return "a restore did not finish";
  }
  await sweepWorkerScratch(root);
  if (repository === null) return undefined;
  const git = localGit(root, signal, {});
  await check(
    git(["remote", "add", "origin", storableRepositoryUrl(repository.url)]),
    "remote add",
  );
  const head = await git(["symbolic-ref", "--quiet", "HEAD"]);
  const ref = `refs/heads/${repository.branch}`;
  if (head.stdout.trim() === ref) {
    await check(
      git(["config", `branch.${repository.branch}.remote`, "origin"]),
      "config",
    );
    await check(
      git(["config", `branch.${repository.branch}.merge`, ref]),
      "config",
    );
  }
  return undefined;
}

/**
 * Removes the instruction files the platform placed, for this run to place its
 * own: one the repository tracks or the checkpoint carries stays.
 */
export async function removePlacedInstructions(input: {
  root: string;
  files: readonly string[];
  carried: ReadonlySet<string>;
  signal: AbortSignal;
}): Promise<void> {
  const git = localGit(input.root, input.signal, {});
  for (const name of input.files) {
    if (input.carried.has(name)) continue;
    const tracked = await git(["ls-files", "--error-unmatch", "--", name]);
    if (tracked.code !== 0) {
      await rm(join(input.root, name), { force: true });
    }
  }
}

/**
 * Offers the volume to the server as the last published checkpoint's
 * workspace, and names the disk after the seal it grants. Only once nothing
 * else in the container can still write to it.
 */
export async function sealWorkspaceOnExit(input: {
  root: string;
  scope: WorkerScope;
  gateway: Pick<WorkerGatewayClient, "workspaceStamp">;
  checkpoints: Pick<WorkerCheckpointPort, "workspaceSeal">;
  engines: Pick<EngineExitWatch, "running" | "alone">;
}): Promise<boolean> {
  const { root, scope, gateway, checkpoints, engines } = input;
  if (gateway.workspaceStamp === undefined) return false;
  if (engines.running.length > 0 || !(await engines.alone?.())) return false;
  const offer = await checkpoints.workspaceSeal?.();
  if (offer === undefined) return false;
  const { nonce } = await gateway.workspaceStamp({ ...scope, ...offer });
  if (nonce === undefined) return false;
  const path = stampPath(root);
  // Renamed into place: a link left at either name is replaced, not followed.
  const staged = `${path}.tmp`;
  await rm(staged, { force: true, recursive: true });
  await writeFile(staged, nonce, { flag: "wx" });
  await rename(staged, path);
  return true;
}
