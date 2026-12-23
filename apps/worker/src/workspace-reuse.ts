import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type {
  BootstrapClaimResponse,
  CheckpointRef,
  WorkerScope,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  type CheckpointManifest,
  storedOutputs,
  type TranscriptStore,
  type WorkerGatewayClient,
  type WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import {
  currentInstructions,
  InstructionsPins,
} from "./branch-instructions.ts";
import type { RuntimeResumePlan, WorkerCheckpointPort } from "./checkpoint.ts";
import { localGit } from "./checkpoint-restore.ts";
import type { WorkerLogger } from "./console-logger.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { repositoryAccess } from "./light-checkpoint.ts";
import { messageOf } from "./message-of.ts";
import { fetchCommitAlone } from "./remote-base.ts";
import { RESTORE_SPOOL_PREFIX } from "./restore-plan-parts.ts";
import { settleReusedGitDirectory } from "./reused-git-directory.ts";
import type { SessionCheckpointsOptions } from "./session-checkpoints.ts";
import { settledWithin } from "./waits.ts";
import type { WorkerHostOptions } from "./worker-host-types.ts";
import {
  check,
  committedInstructionsOf,
  storableRepositoryUrl,
  sweepWorkerScratch,
} from "./workspace.ts";
import { workspaceFingerprint } from "./workspace-capture.ts";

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
 * The volume as it is, where it is still what the sealed checkpoint was
 * captured from; undefined to restore over it. Nothing the disk says is
 * believed beyond that: the instructions commit is the seal's, fetched
 * again, and the next bundle builds on no earlier one.
 */
export async function resumeSealedVolume(
  options: SessionCheckpointsOptions,
  claim: BootstrapClaimResponse,
  seal: NonNullable<BootstrapClaimResponse["workspace_reuse"]>,
  from: {
    restoring: CheckpointRef;
    manifest: CheckpointManifest;
    store: TranscriptStore;
    untracked: readonly WorkspaceArtifact[];
    remote: readonly string[];
    transcriptsDirectory: () => Promise<string | undefined>;
  },
  signal: AbortSignal,
) {
  const { instructionFiles, logger, workspaceRoot: root } = options;
  const { repository } = claim.workspace;
  const { manifest, restoring, store } = from;
  const declined = (reason: string) => {
    logger.info("worker.workspace.reuse_declined", { reason });
    return undefined;
  };
  const refused = await openSealedDisk({
    root,
    nonce: seal.nonce,
    repository,
    signal,
  });
  if (refused !== undefined) return declined(refused);
  let current: Awaited<ReturnType<typeof currentInstructions>> | undefined;
  const commit = seal.instructions_commit;
  if (repository !== null) {
    const { remoteBase } = options;
    const access = remoteBase && repositoryAccess(remoteBase, claim);
    if (access === undefined || commit === undefined) {
      return declined("the instructions commit cannot be fetched");
    }
    const into = await mkdtemp(join(root, ".git", "werft-instructions-"));
    const fetched = await fetchCommitAlone(access, into, commit, signal).catch(
      (error: unknown) => {
        if (signal.aborted) throw error;
        return false;
      },
    );
    if (!fetched) return declined("the instructions commit was not fetched");
    current = await currentInstructions(
      options,
      { instructions: commit, repository: into },
      claim.workspace,
      signal,
    );
  }
  const { captureWorkspace: capture, limits } = options;
  const now = await workspaceFingerprint(
    {
      root,
      signal,
      ...(limits === undefined ? {} : { limits }),
      ...(current?.pins.pin === undefined
        ? {}
        : { instructions: current.pins.pin }),
      ...(repository === null ? { markNewFiles: true } : {}),
      keepBranches: true,
      instructionFiles,
    },
    capture,
  );
  if (now.status !== "captured" || now.fingerprint !== seal.fingerprint) {
    return declined("the workspace changed since it was sealed");
  }
  await removePlacedInstructions({
    root,
    files: instructionFiles,
    carried: new Set(from.untracked.map((file) => file.path)),
    signal,
  });
  const projects = await from.transcriptsDirectory();
  if (projects !== undefined) await store.materialize(projects, signal);
  signal.throwIfAborted();
  logger.info("worker.checkpoint.restored", {
    revision: restoring.revision,
    manifest_ref: restoring.manifest_ref,
    reused: true,
  });
  const file = current?.file;
  const plan: RuntimeResumePlan = {
    mode: "resume",
    resume: manifest.resume,
    ...(store.mirror === undefined ? {} : { sessionStore: store.mirror }),
    ...(file && { committedInstructions: () => committedInstructionsOf(file) }),
    ...(current?.changed ? { instructionsChanged: true as const } : {}),
    restoredRevision: restoring.revision,
  };
  return {
    plan,
    bound: {
      instructions: current?.pins ?? InstructionsPins.of(undefined),
      remote: commit === undefined ? from.remote : [commit, ...from.remote],
      committed: {
        revision: restoring.revision,
        links: [],
        tips: [],
        untracked: from.untracked,
        outputs: storedOutputs(manifest.outputs),
      },
    },
  };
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

/**
 * The host's way out: seals where it has a volume and can watch its engines,
 * within `budgetMs`. A volume left unsealed is restored over.
 */
export async function sealBeforeRelease(
  options: Pick<
    WorkerHostOptions,
    "sealRoot" | "engines" | "gateway" | "checkpoints"
  >,
  scope: WorkerScope,
  logger: WorkerLogger,
  budgetMs: number,
): Promise<void> {
  const { sealRoot: root, engines, gateway, checkpoints } = options;
  if (root === undefined || engines === undefined) return;
  const sealing = sealWorkspaceOnExit({
    root,
    scope,
    gateway,
    checkpoints,
    engines,
  }).catch((error: unknown) => {
    logger.warn("worker.workspace.unsealed", { reason: messageOf(error) });
  });
  await settledWithin(sealing, budgetMs);
}
