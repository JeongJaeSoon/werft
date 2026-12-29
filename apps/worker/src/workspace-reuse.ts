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
import { attachedKnown, claimedCommits } from "./attached-commits.ts";
import {
  currentInstructions,
  InstructionsPins,
} from "./branch-instructions.ts";
import type { RuntimeResumePlan, WorkerCheckpointPort } from "./checkpoint.ts";
import { readLeftOut } from "./checkpoint-left-out.ts";
import { localGit } from "./checkpoint-restore.ts";
import type { WorkerLogger } from "./console-logger.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import {
  ownCommits,
  repositoryAccess,
  restoredRemote,
  storedChain,
} from "./light-checkpoint.ts";
import { messageOf } from "./message-of.ts";
import { fetchCommitApart } from "./remote-base.ts";
import { RESTORE_SPOOL_PREFIX } from "./restore-plan-parts.ts";
import { restoreUpstreams, unsoundObjects } from "./reused-git-checks.ts";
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

/** Says which seal this disk is; the server alone says whether it holds. */
export const stampPath = (root: string): string =>
  join(root, ".git", "werft-workspace-stamp");

/**
 * Why a volume offered for reuse was restored over: the `reason` of the
 * `workspace_reuse_declined` metric line, a closed list.
 */
export type ReuseDeclined =
  | "no_seal"
  | "other_seal"
  | "git_directory"
  | "unfinished_restore"
  | "unsound_objects"
  | "instructions_unavailable"
  | "instructions_unfetched"
  | "workspace_changed"
  | "other_checkpoint"
  | "attach_failed"
  | "error";

export function reportReuseDeclined(
  logger: Pick<WorkerLogger, "info">,
  reason: ReuseDeclined,
): void {
  logger.info("workspace_metric", {
    metric: "workspace_reuse_declined",
    reason,
    value: 1,
  });
}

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
}): Promise<ReuseDeclined | undefined> {
  const { root, repository, signal } = input;
  const path = stampPath(root);
  const found = await lstat(path).catch(() => null);
  if (found?.isFile() !== true || found.size !== input.nonce.length) {
    return "no_seal";
  }
  if ((await readFile(path, "utf8")) !== input.nonce) return "other_seal";
  // Spent: a disk this attempt goes on to change is not the sealed one.
  await rm(path);
  if ((await settleReusedGitDirectory(root)) !== undefined) {
    return "git_directory";
  }
  if (
    (await readdir(root)).some((name) => name.startsWith(RESTORE_SPOOL_PREFIX))
  ) {
    return "unfinished_restore";
  }
  await sweepWorkerScratch(root);
  const git = localGit(root, signal, {});
  if (repository !== null) {
    await check(
      git(["remote", "add", "origin", storableRepositoryUrl(repository.url)]),
      "remote add",
    );
    await restoreUpstreams(git, root);
  }
  return (await unsoundObjects(git)) ? "unsound_objects" : undefined;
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
    // Throws for a directory under the name, which nothing could be placed
    // over: the volume is then restored.
    if (tracked.code !== 0) {
      await rm(join(input.root, name), { force: true });
    }
  }
}

/**
 * The volume as it is, where it is still what the sealed checkpoint was
 * captured from; undefined to restore over it. Nothing the disk says is
 * believed beyond that: the instructions commit is the one the seal names,
 * read from the remote alone and never from this disk's objects, and what the
 * next bundle may build on is read from the store.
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
    transcriptsDirectory: () => Promise<string | undefined>;
  },
  signal: AbortSignal,
) {
  const { instructionFiles, logger, workspaceRoot: root } = options;
  const { repository } = claim.workspace;
  const { manifest, restoring, store } = from;
  const declined = (reason: ReuseDeclined) => {
    reportReuseDeclined(logger, reason);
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
    const access = remoteBase && repositoryAccess(remoteBase, repository);
    if (access === undefined || commit === undefined) {
      return declined("instructions_unavailable");
    }
    const into = await mkdtemp(join(root, ".git", "werft-instructions-"));
    // With its history: a bundle that carries the commit carries all of it.
    const fetched = await fetchCommitApart(access, into, commit, signal).catch(
      (error: unknown) => {
        if (signal.aborted) throw error;
        return false;
      },
    );
    if (!fetched) return declined("instructions_unfetched");
    current = await currentInstructions(
      options,
      { instructions: commit, repository: into },
      claim.workspace,
      signal,
    );
  }
  const { captureWorkspace: capture, limits } = options;
  const sealedHead = async (light: boolean) => {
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
        writeIndex: light,
        writeStash: light,
      },
      capture,
    );
    return now.status === "captured" && now.fingerprint === seal.fingerprint
      ? now.headCommit
      : undefined;
  };
  // A light checkpoint's seal covers the index and the stash too. Which kind
  // it was is not said where the bundle came out whole, so the other is tried.
  const light = manifest.workspace.remoteBase;
  const head =
    (await sealedHead(light !== undefined)) ??
    (await sealedHead(light === undefined));
  if (head === undefined) return declined("workspace_changed");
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
  const { began, given, lostSubmodules } = await readLeftOut(
    options.objects,
    logger,
    restoring.manifest_ref,
    0,
  );
  const file = current?.file;
  const plan: RuntimeResumePlan = {
    mode: "resume",
    resume: manifest.resume,
    reusedVolume: true,
    ...(store.mirror === undefined ? {} : { sessionStore: store.mirror }),
    ...(file && { committedInstructions: () => committedInstructionsOf(file) }),
    ...(current?.changed ? { instructionsChanged: true as const } : {}),
    restoredRevision: restoring.revision,
    // Gone since an earlier restore; all else is on the volume still.
    ...(lostSubmodules && { lostSubmodules }),
  };
  return {
    plan,
    bound: {
      instructions: current?.pins ?? InstructionsPins.of(undefined),
      remote: await restoredRemote({
        root,
        named: light ? ownCommits(light) : [],
        tip: current?.pins.fetched,
        branch: repository?.branch ?? "",
        head,
        signal,
      }),
      attached: await attachedKnown({
        root,
        light,
        given,
        claimed: claimedCommits(claim),
        signal,
      }),
      history: {
        merged: light?.merged,
        restored: head,
        began,
        lost: lostSubmodules,
      },
      committed: {
        revision: restoring.revision,
        links: [],
        tips: [],
        untracked: from.untracked,
        outputs: storedOutputs(manifest.outputs),
        ...(light === undefined && {
          stored: () => storedChain(options.objects, manifest.workspace),
        }),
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
