import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type BootstrapClaimResponse,
  CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  type CheckpointRef,
  type CheckpointRequestResponse,
  MAX_RESTORE_ALTERNATES,
  type RestorePlanWire,
  type WorkerScope,
} from "@werft-ai/contracts";
import {
  type CheckpointCodec,
  type CheckpointManifest,
  type CheckpointObjectStore,
  type CheckpointOutput,
  type CheckpointPreparation,
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_MANIFEST_OBJECTS,
  type ImmutableObjectSource,
  ignoredPathsKey,
  isOwnershipLost,
  MAX_WORKSPACE_BUNDLE_CHAIN,
  OBJECT_UPLOAD_BYTES_IN_FLIGHT,
  ObjectIntegrityError,
  type ObjectRef,
  openWorkspaceFile,
  type ReadyCheckpoint,
  type RejectedCheckpoint,
  type RuntimeFingerprint,
  type RuntimeModule,
  restoreCwdRefusal,
  type StoredOutput,
  sha256Hex,
  storedOutputs,
  TRANSCRIPT_LIMITS,
  TRANSCRIPT_MIRROR_DIRECTORY,
  type TranscriptLimits,
  type TranscriptSizeProblem,
  type TranscriptStore,
  type TranscriptStoreOptions,
  TranscriptTooLargeError,
  type TranscriptWriteOptions,
  transcriptBytes,
  transcriptParts,
  transcriptSizeProblem,
  transcriptWarnBytes,
  untrackedFiles,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
  type WorkspaceArtifact,
  workingTreeSnapshotMismatch,
  workspacePathsProblem,
  writeWorkspaceFile,
} from "@werft-ai/runtime-core";
import {
  claimExpectations,
  repairAttribution,
  workspaceMismatches,
} from "./attribution-repair.ts";
import {
  currentInstructions,
  InstructionsPins,
  type RefreshInstructions,
} from "./branch-instructions.ts";
import type {
  CheckpointCaptureContext,
  RuntimeResumePlan,
  WorkerCheckpointPort,
} from "./checkpoint.ts";
import { leftOutRecord, readLeftOut } from "./checkpoint-left-out.ts";
import {
  CheckpointBundleRefused,
  clearWorkspace,
  restoreCheckpointTree,
  restoreRuntimeOf,
  stageCheckpointBundle,
} from "./checkpoint-restore.ts";
import type { WorkerLogger } from "./console-logger.ts";
import {
  captureOntoChain,
  type RemoteBaseOptions,
  repositoryAccess,
  restoredRemote,
} from "./light-checkpoint.ts";
import { messageOf as describe } from "./message-of.ts";
import { isObjectStoreOutage } from "./object-store.ts";
import {
  fetchCommitAlone,
  fetchRemoteBase,
  RemoteBaseRefused,
  RemoteBaseUnreachable,
  remoteHolds,
} from "./remote-base.ts";
import {
  mergeOntoClone,
  type ReplacedWorkspace,
} from "./replaced-workspace.ts";
import {
  downloadAll,
  restoredFiles,
  spooledParts,
} from "./restore-artifacts.ts";
import {
  answeredBusy,
  distinctRefs,
  RESTORE_SPOOL_PREFIX,
  sleepUnlessAborted,
  storeWait,
  transcriptsWith,
  versionsOf,
  workspaceIsGone,
} from "./restore-plan-parts.ts";
import { StageTimer } from "./stage-timer.ts";
import { withinUploadBudget } from "./upload-budget.ts";
import {
  committedInstructionsOf,
  storableRepositoryUrl,
  workerScratch,
} from "./workspace.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type UntrackedCapture,
  type WorkspaceCaptureLimits,
  type WorkspaceCaptureResult,
  workspaceFingerprint,
  workspaceRefusal,
} from "./workspace-capture.ts";
import {
  indexOutputs,
  OUTPUT_DIRECTORY,
  type OutputIndex,
  type OutputLimits,
} from "./workspace-outputs.ts";
import { openSealedDisk, removePlacedInstructions } from "./workspace-reuse.ts";

const UPLOAD_CONCURRENCY = 8;
/** One read of an untracked part on its way to the store. */
const PART_READ_BYTES = 1024 * 1024;
/**
 * An object-store operation needed at startup is redone after 1s, doubling to
 * 30s, until the startup budget (`WORKER_TIMEOUTS.startupTimeoutMs`) stops it.
 */
const STORE_RETRY_FIRST_MS = 1_000;
const LONGEST_RETRY_WAIT_MS = 30_000;
const UNSETTLED =
  "a transcript batch failed to mirror and has not been written since";

export type SessionCheckpointsOptions = {
  gateway: Pick<WorkerGatewayClient, "requestCheckpoint" | "restorePlan"> &
    Partial<Pick<WorkerGatewayClient, "protectedCommits">>;
  /**
   * The attribution repair tool and the HOME it reads the claim's files
   * under; absent outside the image, where no repair runs.
   */
  repairTool?: string;
  home?: string;
  logger: WorkerLogger;
  /** Scoped to the session: every key it takes starts with `objectPrefix`. */
  objects: CheckpointObjectStore;
  /** `sessions/<id>/`, as the launcher configured the store. */
  objectPrefix: string;
  /** What this worker runs, recomputed from the claim. */
  fingerprint: (claim: BootstrapClaimResponse) => RuntimeFingerprint;
  /**
   * What an image of each earlier digest scheme this one resumes stamped its
   * checkpoints with, for one config. Those checkpoints stay restorable; the
   * ones this run takes carry `fingerprint`.
   */
  earlierSchemeFingerprints?: (
    claim: BootstrapClaimResponse,
  ) => RuntimeFingerprint[];
  /** The provisioned root the engine runs in, and the manifest's `cwd`. */
  workspaceRoot: string;
  /**
   * The engine's state directory. Its transcripts are moved onto the workspace
   * volume and a restore writes the resumed one there; absent, the engine keeps
   * them where it would and a resume hands it the transcript through the store.
   */
  engineStateDir?: string;
  /**
   * The engine whose checkpoints these are: its manifest codec, transcript
   * store and where under its state directory it keeps transcripts.
   */
  runtime: Pick<
    RuntimeModule,
    "checkpointCodec" | "openTranscriptStore" | "transcriptsDirectory"
  >;
  /** The engine's instruction files, in order of preference, a restore reads at the pinned commit. */
  instructionFiles: readonly string[];
  /**
   * The commit the workspace preparer read the instruction file from, for a
   * session with nothing to restore; a restore takes the checkpoint's instead.
   */
  instructionsCommit?: () => string | null;
  refreshInstructions?: RefreshInstructions;
  /** Absent, a checkpoint that leaves the remote's history out is refused. */
  remoteBase?: RemoteBaseOptions;
  /** Swapped in by tests that need a workspace refused or captured slowly. */
  captureWorkspace?: typeof captureWorkspace;
  limits?: WorkspaceCaptureLimits;
  /** `DEFAULT_OUTPUT_LIMITS` unless a test sets smaller ones. */
  outputLimits?: OutputLimits;
  /** `TRANSCRIPT_LIMITS` unless a test sets smaller ones. */
  transcriptLimits?: TranscriptLimits;
  /** `OBJECT_UPLOAD_BYTES_IN_FLIGHT`; smaller only in tests. */
  uploadBytesInFlight?: number;
  /** How a mirror append's write is sent again, answered and given up. */
  transcriptWrites?: TranscriptWriteOptions;
  now?: () => Date;
  /**
   * Waits out a restore's or an upload's backoff; resolves early once
   * `signal` aborts.
   */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
};

type Bound = {
  claim: BootstrapClaimResponse;
  /** Carried into every bundle this run captures (`CHECKPOINT_INSTRUCTIONS_REF`). */
  instructions: InstructionsPins;
  runtime: RuntimeFingerprint;
  store: TranscriptStore;
  /** The checkpoint restored from, or the last one this run saw committed. */
  committed?: PublishedCheckpoint;
  /** The last one this run published, until the next shows it committed. */
  published?: PublishedCheckpoint | undefined;
  judgedTip?: string | undefined;
  /** Commits this worker fetched from the remote, which a bundle may leave out. */
  remote?: readonly string[];
};

/** A checkpoint's workspace bundles as its manifest names them. */
type BundleChain = {
  revision: number;
  /** Oldest first; the last is the manifest's `bundle`. */
  links: readonly ObjectRef[];
  tips: readonly string[];
  /** Set for a chain that leaves the remote's history out. */
  carried?: readonly string[];
};

type PublishedCheckpoint = BundleChain & {
  untracked: readonly WorkspaceArtifact[];
  outputs: readonly StoredOutput[];
  /** Set on one this run published; see `workspaceSeal`. */
  seal?: WorkerCheckpointPort["workspaceSeal"];
};

/**
 * A checkpoint this worker will not resume from. The claim fails on it, as on
 * any restore that cannot finish: starting a fresh engine session on top of a
 * session that has a checkpoint is what the pointer exists to stop. `code` is
 * the restore plan's, when the gateway gave one.
 */
export class RestoreRefused extends Error {
  constructor(
    readonly code:
      | "CHECKPOINT_UNAVAILABLE"
      | "INCOMPATIBLE_CHECKPOINT"
      | "REMOTE_BASE_REFUSED",
    reason: string,
  ) {
    super(`Checkpoint restore refused (${code}): ${reason}`);
    this.name = "RestoreRefused";
  }
}

/**
 * A publish that stopped short. Never thrown past the port: it is logged and
 * reported as the advisory `publish_failed`, so the session shows that its
 * last turn went without a checkpoint.
 */
class PublishFailure extends Error {
  constructor(
    readonly stage: string,
    reason: string,
  ) {
    super(reason);
  }
}

/**
 * The transcript is missing entries nobody can name. Unlike the other
 * failures this outlives the publish and is blocking: the session must not
 * report a turn complete without a checkpoint, so the gateway is told before
 * the port answers.
 */
class MirrorLost extends PublishFailure {
  constructor(reason: string) {
    super("transcript", reason);
  }
}

/**
 * The transcript is past `TRANSCRIPT_LIMITS`. It only grows, so this too
 * outlives the publish: it is reported under its own reason, which keeps the
 * session from taking new turns, rather than as `publish_failed`.
 */
/**
 * The workspace is over what one checkpoint may pin. Reported under its own
 * reason, which the session's thread hears once, rather than as
 * `publish_failed`; the worker keeps the session until a capture fits.
 */
class WorkspaceLimitReached extends PublishFailure {
  constructor(reason: string) {
    super("workspace", reason);
  }
}

class TranscriptLimitReached extends PublishFailure {
  readonly reason: TranscriptSizeProblem["reason"];
  constructor(problem: TranscriptSizeProblem) {
    super("transcript", problem.detail);
    this.reason = problem.reason;
  }
}

function isTranscriptLimit(reason: RejectedCheckpoint["reason"]): boolean {
  return (
    reason === "transcript_too_large" || reason === "transcript_part_too_large"
  );
}

/**
 * Checkpoints one claimed session: the transcript mirror the engine writes
 * to, and the publisher that turns a quiescent turn boundary into a manifest
 * finalize can commit.
 *
 * A publish follows the server's answer, never this worker's memory: the
 * revision and the manifest key are what `requestCheckpoint` answered, the
 * workspace is committed and bundled, the untracked files and the pinned
 * transcripts go up beside it, and only then the manifest, create-only,
 * under the key it was handed. Every object is written into that publish's
 * own directory, so nothing another publish or attempt wrote is ever
 * overwritten, and a publish that stops half way leaves orphans rather than
 * a manifest that names something missing.
 *
 * The caller holds the run's checkpoint lease for the whole of it, so no tool
 * the engine runs writes between the verdict and the commit. What the engine
 * does not run — a process a command detached from it — is not held back.
 *
 * A claim that names a checkpoint is restored from it before the engine
 * starts; see `restorePlan`.
 */
export class SessionCheckpoints implements WorkerCheckpointPort {
  readonly #options: SessionCheckpointsOptions;
  readonly #codec: CheckpointCodec;
  #bound: Bound | undefined;
  #lastCaptureMs: number | undefined;
  readonly inputSent = () => this.#bound?.instructions.inputSent();

  constructor(options: SessionCheckpointsOptions) {
    if (!options.objectPrefix.endsWith("/")) {
      throw new Error(
        `Object prefix ${options.objectPrefix} must end in "/"; it is a key prefix`,
      );
    }
    this.#options = options;
    this.#codec = options.runtime.checkpointCodec;
  }

  /**
   * The claim's `workspace_restore` when the volume holds no workspace to
   * keep: a restarted session's checkpoint, restored without its conversation.
   * With a workspace there, that one is kept as it is and nothing is restored.
   */
  async workspaceRestore(
    claim: BootstrapClaimResponse,
  ): Promise<CheckpointRef | null> {
    const kept = claim.restore === null ? claim.workspace_restore : undefined;
    if (kept === undefined) return null;
    return (await workspaceIsGone(this.#options.workspaceRoot)) ? kept : null;
  }

  async restorePlan(
    claim: BootstrapClaimResponse,
    signal: AbortSignal,
  ): Promise<RuntimeResumePlan> {
    const runtime = this.#options.fingerprint(claim);
    // Configs the session ran before its model moved; the
    // checkpoints this run takes carry `runtime`.
    const configs = [
      claim.runtime_config,
      ...(claim.restore_runtime_configs ?? []),
    ];
    const earlier = this.#options.earlierSchemeFingerprints;
    const alternates = [
      ...new Set(
        configs.flatMap((config, index) => {
          const next = { ...claim, runtime_config: config };
          return [
            ...(earlier === undefined
              ? []
              : earlier(next).map((found) => found.profileSha256)),
            ...(index === 0
              ? []
              : [this.#options.fingerprint(next).profileSha256]),
          ];
        }),
      ),
    ]
      .filter((digest) => digest !== runtime.profileSha256)
      .slice(0, MAX_RESTORE_ALTERNATES);
    const workspaceOnly = claim.restore === null;
    const pointer = claim.restore ?? (await this.workspaceRestore(claim));
    if (pointer !== null) {
      // The store not answering is no fault of the checkpoint: the restore
      // is redone whole inside this attempt rather than failing a claim the
      // session counts towards RESTORE_FAILED. What the store did
      // answer is held to the manifest as ever.
      for (let retries = 0; ; retries += 1) {
        try {
          return await this.#restore(
            claim,
            pointer,
            { runtime, alternates, workspaceOnly },
            signal,
          );
        } catch (caught) {
          if (!signal.aborted && isRestoreOutage(caught)) {
            const retryInMs = Math.min(
              STORE_RETRY_FIRST_MS * 2 ** retries,
              LONGEST_RETRY_WAIT_MS,
            );
            this.#options.logger.warn("worker.checkpoint.restore_unavailable", {
              reason: describe(caught),
              retries,
              retry_in_ms: retryInMs,
              revision: pointer.revision,
              manifest_ref: pointer.manifest_ref,
            });
            await storeWait(this.#options, retryInMs, signal, caught, retries);
            continue;
          }
          // Bytes that fail the store's checksum are as damaged as bytes that
          // fail the manifest's digest; only the layer that caught them
          // differs. So is a bundle that holds its digest but not its shape.
          const error =
            caught instanceof ObjectIntegrityError ||
            caught instanceof CheckpointBundleRefused
              ? new RestoreRefused("CHECKPOINT_UNAVAILABLE", caught.message)
              : caught instanceof RemoteBaseRefused
                ? new RestoreRefused("REMOTE_BASE_REFUSED", caught.message)
                : caught;
          if (error instanceof RestoreRefused) {
            this.#options.logger.error("worker.checkpoint.restore_refused", {
              code: error.code,
              reason: error.message,
              revision: pointer.revision,
              manifest_ref: pointer.manifest_ref,
            });
          }
          throw error;
        }
      }
    }
    const engineDirectory = await this.#transcriptsDirectory();
    const store = await this.#openFreshStore(claim, signal, engineDirectory);
    signal.throwIfAborted();
    const cloned = this.#options.instructionsCommit?.();
    this.#bound = {
      claim,
      instructions: InstructionsPins.of(cloned),
      runtime,
      store,
      ...(cloned ? { remote: [cloned] } : {}),
    };
    return {
      mode: "new",
      ...(store.mirror === undefined ? {} : { sessionStore: store.mirror }),
    };
  }

  /** Opens a fresh transcript generation once the object store answers. */
  async #openFreshStore(
    claim: BootstrapClaimResponse,
    signal: AbortSignal,
    engineDirectory: string | undefined,
  ): Promise<TranscriptStore> {
    for (let retries = 0; ; retries += 1) {
      const store = this.#options.runtime.openTranscriptStore({
        generation: claim.execution_generation,
        ...(engineDirectory === undefined ? {} : { engineDirectory }),
        objects: this.#options.objects,
        prefix: this.#transcriptPrefix(),
        ...this.#storeSettings(),
      });
      try {
        // Before the engine starts: a generation another launch already wrote
        // to would otherwise surface as the first append failing mid-turn.
        await store.ready();
        return store;
      } catch (caught) {
        if (signal.aborted || !isObjectStoreOutage(caught)) throw caught;
        const retryInMs = Math.min(
          STORE_RETRY_FIRST_MS * 2 ** retries,
          LONGEST_RETRY_WAIT_MS,
        );
        this.#options.logger.warn("worker.checkpoint.store_unavailable", {
          reason: describe(caught),
          retries,
          retry_in_ms: retryInMs,
          execution_generation: claim.execution_generation,
        });
        await storeWait(this.#options, retryInMs, signal, caught, retries);
      }
    }
  }

  /**
   * Restores the checkpoint the claim names, in three steps.
   *
   * What needs no disk runs first, while the workspace is untouched: the
   * gateway's plan (whose fingerprint verdict is made against this worker's
   * recomputed one, ), the manifest the claim pinned by digest — the authority
   * for everything else — checked against the claim, this runtime and this
   * workspace root, and the inherited transcript parts read and parsed.
   *
   * Then the old tree is cleared, to make room on the one disk the worker
   * has, and every object the manifest names is downloaded there and held to
   * its digest: the bundle fetched and its refs checked in a repository of
   * the worker's own, the untracked files spooled.
   *
   * Only then is the checkout written, and the untracked files written
   * back without following a link the checkout brought. The signal is
   * checked between every step, and nothing that finishes late starts
   * touching files once it has fired; a restore stopped half way leaves a
   * workspace the next attempt restores again from the start.
   */
  async #restore(
    claim: BootstrapClaimResponse,
    pointer: CheckpointRef,
    {
      runtime,
      alternates,
      workspaceOnly,
    }: {
      runtime: RuntimeFingerprint;
      alternates: readonly string[];
      /** The conversation is given up: only the tree is brought back. */
      workspaceOnly: boolean;
    },
    signal: AbortSignal,
  ): Promise<RuntimeResumePlan> {
    const { objects, workspaceRoot } = this.#options;
    const answer = await this.#options.gateway.restorePlan({
      ...claimScope(claim),
      runtime: {
        cli_version: runtime.cliVersion,
        engine: runtime.engine,
        profile_sha256: runtime.profileSha256,
        sdk_version: runtime.sdkVersion,
      },
      ...(alternates.length === 0
        ? {}
        : { alternate_profile_sha256s: [...alternates] }),
      ...(workspaceOnly ? { workspace_only: true as const } : {}),
    });
    signal.throwIfAborted();
    const { plan, restoring } = planFor(answer, pointer);
    // Which write of each object to read is the gateway's call: it knows
    // whether this deployment pins versions. What the bytes must be is the
    // manifest's, so a wrong answer here can only fail the restore.
    const versions = versionsOf(plan);
    const manifestBytes = await objects.get(
      restoring.manifest_ref,
      plan.manifest_version,
    );
    signal.throwIfAborted();
    if (
      manifestBytes === undefined ||
      sha256Hex(manifestBytes) !== restoring.manifest_sha256
    ) {
      throw new RestoreRefused(
        "CHECKPOINT_UNAVAILABLE",
        `manifest ${restoring.manifest_ref} is not the one ${restoring === pointer ? "the claim" : "the fallback plan"} pinned`,
      );
    }
    const manifest = this.#codec.decode(manifestBytes);
    this.#checkManifest(
      claim,
      restoring,
      restoreRuntimeOf(claim, manifest, runtime, alternates),
      manifest,
      workspaceOnly,
    );
    const pinned = <T extends ObjectRef>(ref: T): T => {
      const { version: _stale, ...rest } = ref;
      const version = versions.get(ref.key);
      return (version === undefined ? rest : { ...rest, version }) as T;
    };

    const { engineStateDir, runtime: engine } = this.#options;
    const store = engine.openTranscriptStore({
      generation: claim.execution_generation,
      // The path only: the restore makes the directory itself, last.
      ...(engineStateDir === undefined
        ? {}
        : { engineDirectory: engine.transcriptsDirectory(engineStateDir) }),
      // A new generation with nothing inherited, for a workspace alone.
      ...(workspaceOnly
        ? {}
        : {
            inherit: {
              sessionId: manifest.resume,
              transcripts: transcriptsWith(manifest.transcripts, pinned),
            },
          }),
      objects,
      prefix: this.#transcriptPrefix(),
      ...this.#storeSettings(),
    });
    await store.ready();
    if (!workspaceOnly) await store.verifyInherited(signal);

    // On the workspace volume, the only disk a worker has, and so only once the
    // tree it replaces is gone: the volume's quota must not have to hold both.
    // Nothing reads that tree after a restore has a plan — this one replaces
    // it, and so does any restore after one that fails from here. The restore
    // moves the spool into the new `.git`, where its staged repository outlives
    // it: later captures take the instructions commit's objects from it.
    signal.throwIfAborted();
    // A light checkpoint needs the remote, asked before the tree goes: one
    // that refuses or does not answer leaves the workspace as it is.
    const light = manifest.workspace.remoteBase;
    const remote = light && this.#remoteOptions(claim);
    const access = remote && repositoryAccess(remote, claim);
    // A base commit the repository no longer has: its history cannot be
    // restored, so the changes go onto the branch as it is now.
    const replaced =
      access !== undefined &&
      light !== undefined &&
      !(await remoteHolds(access, light.commits, signal));
    signal.throwIfAborted();
    const seal = claim.workspace_reuse;
    if (seal && !replaced && !workspaceOnly && restoring === pointer) {
      const reused = await this.#reuse(
        claim,
        seal,
        {
          runtime,
          restoring,
          manifest,
          store,
          untracked: manifest.workspace.untracked.map(pinned),
          remote: light?.commits ?? [],
        },
        signal,
      );
      if (reused !== undefined) return reused;
    }
    await clearWorkspace(workspaceRoot, signal);
    if (replaced) await remote?.clone(claim.workspace, signal);
    signal.throwIfAborted();
    let spool = await mkdtemp(
      join(workspaceRoot, replaced ? ".git" : "", RESTORE_SPOOL_PREFIX),
    );
    const spooled = new Map<string, string>();
    const bases = manifest.workspace.baseBundles ?? [];
    const artifacts = [
      { name: "workspace.bundle", ref: pinned(manifest.workspace.bundle) },
      ...bases.map((ref, index) => ({
        name: `workspace-base-${index}.bundle`,
        ref: pinned(ref),
      })),
      ...distinctRefs(manifest.workspace.untracked).map((ref, index) => {
        const name = `untracked-${index}`;
        spooled.set(ref.key, name);
        return { name, ref: pinned(ref) };
      }),
    ];
    let restored = false;
    try {
      await downloadAll(objects, artifacts, spool, signal, unavailable);
      signal.throwIfAborted();
      const { repository } = claim.workspace;
      const baseFiles = bases.map((_, index) =>
        join(spool, `workspace-base-${index}.bundle`),
      );
      const files = restoredFiles(manifest.workspace.untracked, unavailable);
      let replacedBase: ReplacedWorkspace | undefined;
      let tree: Awaited<ReturnType<typeof restoreCheckpointTree>> | undefined;
      if (replaced && light !== undefined) {
        replacedBase = await mergeOntoClone({
          root: workspaceRoot,
          scratch: spool,
          bundles: [...baseFiles, join(spool, "workspace.bundle")],
          needs: light.needs,
          gitCommit: manifest.workspace.gitCommit,
          untracked: files.map(({ path, executable, parts }) => ({
            path,
            executable,
            bytes: () => spooledParts(spool, spooled, parts),
          })),
          signal,
        });
      } else {
        const staged = await stageCheckpointBundle({
          bases: baseFiles,
          bundle: join(spool, "workspace.bundle"),
          gitCommit: manifest.workspace.gitCommit,
          repository: join(spool, "checkpoint.git"),
          signal,
          ...(access && {
            prerequisites: (into: string) =>
              fetchRemoteBase(access, into, light?.commits ?? [], signal),
          }),
        });
        // Staged, so their disk is free before the workspace fetches a copy.
        await Promise.all(
          artifacts
            .filter(({ name }) => name.endsWith(".bundle"))
            .map(({ name }) => rm(join(spool, name), { force: true })),
        );

        signal.throwIfAborted();
        tree = await restoreCheckpointTree({
          keep: spool,
          origin:
            repository === null ? null : storableRepositoryUrl(repository.url),
          root: workspaceRoot,
          signal,
          staged,
        });
        spool = tree.kept ?? spool;
        // Each part streamed from its spool file, which goes once the last
        // file that names it is written: a restore holds at most one more
        // copy of the untracked bytes than the workspace does.
        const uses = new Map<string, number>();
        for (const file of files) {
          for (const part of file.parts) {
            uses.set(part.key, (uses.get(part.key) ?? 0) + 1);
          }
        }
        for (const file of files) {
          signal.throwIfAborted();
          const refusal = await writeWorkspaceFile({
            bytes: spooledParts(spool, spooled, file.parts),
            executable: file.executable,
            path: file.path,
            workspaceRoot,
          });
          if (refusal !== undefined) {
            throw new RestoreRefused("CHECKPOINT_UNAVAILABLE", refusal.reason);
          }
          for (const part of file.parts) {
            const left = (uses.get(part.key) ?? 1) - 1;
            uses.set(part.key, left);
            if (left === 0) {
              await rm(join(spool, spooled.get(part.key) as string), {
                force: true,
              });
            }
          }
        }
      }
      signal.throwIfAborted();
      // Last, on the volume the new tree is already on: the transcript was
      // verified before the old tree went, and is fetched again here part by
      // part rather than held from then.
      const projects = await this.#transcriptsDirectory();
      if (projects !== undefined && !workspaceOnly) {
        await store.materialize(projects, signal);
      }
      signal.throwIfAborted();
      const current =
        tree &&
        (await currentInstructions(
          this.#options,
          tree.staged,
          claim.workspace,
          signal,
        ));
      // Unset on a replaced base: the preparer read them from its clone.
      const instructions = current && {
        committedInstructions: () => committedInstructionsOf(current.file),
      };
      const cloned = replaced
        ? this.#options.instructionsCommit?.()
        : undefined;
      const known =
        tree === undefined || current === undefined || repository === null
          ? cloned
            ? [cloned]
            : []
          : await restoredRemote({
              root: workspaceRoot,
              named: light?.commits ?? [],
              tip: current.pins.fetched,
              head: tree.staged.head,
              signal,
            });
      this.#bound = {
        claim,
        instructions: current?.pins ?? InstructionsPins.of(cloned),
        runtime,
        store,
        remote: known,
        committed: {
          revision: restoring.revision,
          // What a light chain holds of the remote's objects is not in its
          // manifest, so the next light bundle starts a chain of its own.
          links: light ? [] : [...bases, manifest.workspace.bundle],
          tips: light ? [] : (tree?.staged.tips ?? []),
          untracked: manifest.workspace.untracked.map(pinned),
          // As the manifest names them: finalize lets the next one inherit
          // exactly that ref, and the restore plan does not carry them.
          outputs: storedOutputs(manifest.outputs),
        },
      };
      // A workspace alone starts a history of its own: its first checkpoint
      // is built on nothing the retired ones stored.
      if (workspaceOnly) delete this.#bound.committed;
      restored = true;
      this.#options.logger.info("worker.checkpoint.restored", {
        revision: restoring.revision,
        manifest_ref: restoring.manifest_ref,
        ...(plan.fallback === undefined
          ? {}
          : { fallback_from: plan.fallback.pointer_revision }),
        git_commit: manifest.workspace.gitCommit,
        untracked: manifest.workspace.untracked.length,
        workspace_only: workspaceOnly,
        replaced_base: replaced,
      });
      const merged = replacedBase && {
        replacedBase: { ...replacedBase, revision: restoring.revision },
      };
      if (workspaceOnly) {
        return {
          mode: "new",
          ...(store.mirror === undefined ? {} : { sessionStore: store.mirror }),
          ...instructions,
          ...merged,
        };
      }
      const left = await readLeftOut(
        this.#options.objects,
        this.#options.logger,
        restoring.manifest_ref,
        tree?.stashesSkipped.length ?? 0,
      );
      return {
        mode: "resume",
        resume: manifest.resume,
        ...(store.mirror === undefined ? {} : { sessionStore: store.mirror }),
        ...instructions,
        ...(current?.changed ? { instructionsChanged: true as const } : {}),
        restoredRevision: restoring.revision,
        ...merged,
        ...left,
      };
    } finally {
      // A merged restore keeps nothing of its spool.
      if (restored && !replaced) {
        await Promise.all(
          artifacts.map(({ name }) => rm(join(spool, name), { force: true })),
        );
      } else {
        await rm(spool, { force: true, recursive: true });
      }
    }
  }

  /**
   * The volume as it is, where it is still what the sealed checkpoint was
   * captured from; undefined to restore over it. Nothing the disk says is
   * believed beyond that: the instructions commit is the seal's, fetched
   * again, and the next bundle builds on no earlier one.
   */
  async #reuse(
    claim: BootstrapClaimResponse,
    seal: NonNullable<BootstrapClaimResponse["workspace_reuse"]>,
    from: {
      runtime: RuntimeFingerprint;
      restoring: CheckpointRef;
      manifest: CheckpointManifest;
      store: TranscriptStore;
      untracked: readonly WorkspaceArtifact[];
      remote: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<RuntimeResumePlan | undefined> {
    const { instructionFiles, logger, workspaceRoot: root } = this.#options;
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
      const { remoteBase } = this.#options;
      const access = remoteBase && repositoryAccess(remoteBase, claim);
      if (access === undefined || commit === undefined) {
        return declined("the instructions commit cannot be fetched");
      }
      const into = await mkdtemp(join(root, ".git", "werft-instructions-"));
      const fetched = await fetchCommitAlone(
        access,
        into,
        commit,
        signal,
      ).catch((error: unknown) => {
        if (signal.aborted) throw error;
        return false;
      });
      if (!fetched) return declined("the instructions commit was not fetched");
      current = await currentInstructions(
        this.#options,
        { instructions: commit, repository: into },
        claim.workspace,
        signal,
      );
    }
    const limits = this.#options.limits;
    const now = await workspaceFingerprint({
      root,
      signal,
      ...(limits === undefined ? {} : { limits }),
      ...(current?.pins.pin === undefined
        ? {}
        : { instructions: current.pins.pin }),
      ...(repository === null ? { markNewFiles: true } : {}),
      keepBranches: true,
      instructionFiles,
    });
    if (now.status !== "captured" || now.fingerprint !== seal.fingerprint) {
      return declined("the workspace changed since it was sealed");
    }
    await removePlacedInstructions({
      root,
      files: instructionFiles,
      carried: new Set(from.untracked.map((file) => file.path)),
      signal,
    });
    const projects = await this.#transcriptsDirectory();
    if (projects !== undefined) await store.materialize(projects, signal);
    signal.throwIfAborted();
    this.#bound = {
      claim,
      instructions: current?.pins ?? InstructionsPins.of(undefined),
      runtime: from.runtime,
      store,
      remote: commit === undefined ? from.remote : [commit, ...from.remote],
      committed: {
        revision: restoring.revision,
        links: [],
        tips: [],
        untracked: from.untracked,
        outputs: storedOutputs(manifest.outputs),
      },
    };
    logger.info("worker.checkpoint.restored", {
      revision: restoring.revision,
      manifest_ref: restoring.manifest_ref,
      reused: true,
    });
    const file = current?.file;
    return {
      mode: "resume",
      resume: manifest.resume,
      ...(store.mirror === undefined ? {} : { sessionStore: store.mirror }),
      ...(file && {
        committedInstructions: () => committedInstructionsOf(file),
      }),
      ...(current?.changed ? { instructionsChanged: true as const } : {}),
      restoredRevision: restoring.revision,
    };
  }

  #remoteOptions(claim: BootstrapClaimResponse): RemoteBaseOptions {
    const { remoteBase } = this.#options;
    if (remoteBase === undefined || claim.workspace.repository === null) {
      throw new RestoreRefused(
        "CHECKPOINT_UNAVAILABLE",
        "the checkpoint needs the session's repository, which this claim has not",
      );
    }
    return remoteBase;
  }

  /**
   * Where the engine keeps its transcripts (its runtime module says where under
   * its state directory), moved onto the workspace volume: HOME is a tmpfs paid
   * for out of the worker's memory, and a transcript is bounded by
   * `MAX_TRANSCRIPT_BYTES`, not by that. A link into a `workerScratch`
   * directory, made again on every call, since a restore that started over
   * cleared the directory it pointed at. Left alone when it is a directory of
   * its own, and when the workspace has no `.git` to hold one. The engine runs
   * as this worker's user and can move the link or what it points at; that only
   * misplaces its own transcript, whose copy of record is the mirror.
   */
  async #transcriptsDirectory(): Promise<string | undefined> {
    const { engineStateDir, runtime, workspaceRoot } = this.#options;
    if (engineStateDir === undefined) return undefined;
    const transcripts = runtime.transcriptsDirectory(engineStateDir);
    const found = await lstat(transcripts).catch(() => null);
    if (found !== null && !found.isSymbolicLink()) return transcripts;
    const scratch = await workerScratch(workspaceRoot, "transcripts");
    if (scratch === undefined) return found === null ? transcripts : undefined;
    if (found !== null) await unlink(transcripts);
    await mkdir(dirname(transcripts), { recursive: true, mode: 0o700 });
    await symlink(scratch, transcripts);
    return transcripts;
  }

  /**
   * The manifest the claim pinned, against everything this worker knows
   * independently of it: the claim, the runtime it would resume on, and the
   * workspace root the backend provisioned.
   */
  #checkManifest(
    claim: BootstrapClaimResponse,
    pointer: CheckpointRef,
    runtime: RuntimeFingerprint,
    manifest: CheckpointManifest,
    workspaceOnly: boolean,
  ): void {
    const refuse = (reason: string) =>
      new RestoreRefused("CHECKPOINT_UNAVAILABLE", reason);
    if (manifest.sessionId !== claim.session_id) {
      throw refuse(`manifest belongs to session ${manifest.sessionId}`);
    }
    if (manifest.revision !== pointer.revision) {
      throw refuse(
        `manifest is revision ${manifest.revision}, not the planned ${pointer.revision}`,
      );
    }
    // The engine and its transcript are held to only when one is resumed.
    const verdict = workspaceOnly
      ? { status: "compatible" as const }
      : this.#codec.validateCompatibility(manifest, runtime);
    if (verdict.status === "incompatible") {
      throw new RestoreRefused(
        "INCOMPATIBLE_CHECKPOINT",
        verdict.mismatches
          .map(
            ({ expected, field, found }) =>
              `${field} ${found} where this worker runs ${expected}`,
          )
          .join("; "),
      );
    }
    const cwd = restoreCwdRefusal(manifest.cwd, this.#options.workspaceRoot);
    if (cwd !== undefined) throw refuse(cwd.reason);
    const files = untrackedFiles(manifest.workspace.untracked);
    if ("problem" in files) throw refuse(`untracked files: ${files.problem}`);
    const paths = workspacePathsProblem(files.files.map(({ path }) => path));
    if (paths !== undefined) throw refuse(`untracked files: ${paths}`);
    // Before a single part is fetched: an engine resuming a transcript this
    // size is what would take the worker down.
    const oversized = workspaceOnly
      ? undefined
      : transcriptSizeProblem(
          transcriptParts(manifest.transcripts),
          this.#limits(),
        );
    if (oversized !== undefined) throw refuse(oversized.detail);
    for (const ref of [
      ...(manifest.workspace.baseBundles ?? []),
      manifest.workspace.bundle,
      ...manifest.workspace.untracked,
    ]) {
      if (!ref.key.startsWith(this.#options.objectPrefix)) {
        throw refuse(`${ref.key} is outside this session's objects`);
      }
    }
  }

  #limits(): TranscriptLimits {
    return this.#options.transcriptLimits ?? TRANSCRIPT_LIMITS;
  }

  #storeSettings(): TranscriptWriteOptions &
    Pick<TranscriptStoreOptions, "transcriptLimits"> {
    const { transcriptWrites, transcriptLimits } = this.#options;
    return {
      ...(transcriptLimits === undefined ? {} : { transcriptLimits }),
      ...transcriptWrites,
    };
  }

  #transcriptPrefix(): string {
    return `${this.#options.objectPrefix}${TRANSCRIPT_MIRROR_DIRECTORY}`;
  }

  mirror(): { persistedAt: Date | null } | undefined {
    const store = this.#bound?.store;
    return store === undefined ? undefined : { persistedAt: store.persistedAt };
  }

  async capture(
    preparation: CheckpointPreparation,
    context: CheckpointCaptureContext,
  ): Promise<CheckpointRef | null> {
    const bound = this.#bound;
    if (bound === undefined) return null;
    const log = this.#captureLogger(context);
    let stage = "request";
    let revision: number | null = null;
    let manifestRef: string | null = null;
    let lost: string | undefined;
    let limit: TranscriptLimitReached | undefined;
    let over: WorkspaceLimitReached | undefined;
    let failed: string | undefined;
    const timer = new StageTimer();
    let outcome = "failed";
    let reasonCode = "internal_error";
    try {
      if (preparation.status === "rejected") {
        outcome = "refused";
        reasonCode = preparation.reason;
        context.refused?.({
          reason: preparation.reason,
          infrastructure: false,
        });
        await this.#report(preparation, context.scope, log);
        if (preparation.reason !== "mirror_error") {
          await this.#reportLostMirror(bound, context, undefined);
        }
        return null;
      }
      const limited = await timer
        .time("limit", () => this.#limitReached(bound, preparation, context))
        .catch((error: unknown) => {
          if (isOwnershipLost(error)) reasonCode = "ownership_lost";
          throw error;
        });
      if (limited !== undefined) {
        outcome = "refused";
        reasonCode = limited;
        context.refused?.({ reason: limited, infrastructure: false });
        return null;
      }
      try {
        const answer = await timer.time("request", () =>
          this.#options.gateway.requestCheckpoint({
            ...context.scope,
            preparation: { status: "ready" },
          }),
        );
        if (answer.status === "blocked") {
          outcome = "blocked";
          reasonCode = answer.reason;
          context.refused?.({ reason: answer.reason, infrastructure: false });
          log.warn("worker.checkpoint.blocked", {
            reason: answer.reason,
            detail: answer.detail,
          });
        } else {
          revision = answer.revision;
          manifestRef = answer.manifest_ref;
          stage = "publish";
          const published = await this.#publish(
            bound,
            preparation,
            context,
            answer,
            timer,
          );
          outcome = "succeeded";
          reasonCode = "none";
          return published;
        }
      } catch (error) {
        if (isOwnershipLost(error)) {
          reasonCode = "ownership_lost";
          throw error;
        }
        const failedAt = error instanceof PublishFailure ? error.stage : stage;
        outcome = error instanceof PublishFailure ? "refused" : "failed";
        reasonCode = failedAt;
        log.warn("worker.checkpoint.failed", {
          stage: failedAt,
          category: error instanceof PublishFailure ? "refused" : "error",
          reason: describe(error),
          revision,
          manifest_ref: manifestRef,
          ...timer.fields(),
        });
        if (error instanceof MirrorLost) lost = error.message;
        else if (error instanceof TranscriptLimitReached) limit = error;
        else if (error instanceof WorkspaceLimitReached) over = error;
        else failed = `${failedAt}: ${describe(error)}`;
        context.refused?.(
          error instanceof MirrorLost
            ? { reason: "mirror_error", infrastructure: false }
            : error instanceof TranscriptLimitReached
              ? { reason: error.reason, infrastructure: false }
              : error instanceof WorkspaceLimitReached
                ? { reason: "workspace_too_large", infrastructure: false }
                : {
                    reason: "publish_failed",
                    // A PublishFailure is the capture's own refusal; anything
                    // else is a request that did not get through.
                    infrastructure: !(error instanceof PublishFailure),
                  },
        );
      }
      if (limit !== undefined) {
        await this.#report(
          { status: "rejected", reason: limit.reason, detail: limit.message },
          context.scope,
          log,
        );
      }
      if (over !== undefined) {
        await this.#report(
          {
            status: "rejected",
            reason: "workspace_too_large",
            detail: over.message,
          },
          context.scope,
          log,
        );
      }
      const mirrorLost = await this.#reportLostMirror(bound, context, lost);
      if (mirrorLost) {
        context.refused?.({ reason: "mirror_error", infrastructure: false });
      }
      // A ready run whose checkpoint went unwritten looks, from the session,
      // exactly like one that wrote it until something needs it. A lost mirror
      // already says more, and outranks it.
      if (failed !== undefined && !mirrorLost && limit === undefined) {
        await this.#report(
          { status: "rejected", reason: "publish_failed", detail: failed },
          context.scope,
          log,
        );
      }
      return null;
    } finally {
      const timed = timer.resultFields();
      // Only a capture that got to the publish says how long one takes.
      if (revision !== null) this.#lastCaptureMs = timed.duration_ms;
      log.info("worker.checkpoint.result", {
        message: "Checkpoint capture finished",
        operation: "checkpoint_capture",
        outcome,
        reason_code: reasonCode,
        revision,
        ...timed,
      });
    }
  }

  /**
   * Sizes the transcript before anything is requested or uploaded: one past
   * the limits is reported under its reason and the publish never starts,
   * so a session past them does not pay for a workspace bundle every turn.
   * One past the warning threshold is only logged; finalize warns the
   * session once it commits. Answers the reason when it stopped the publish.
   */
  async #limitReached(
    bound: Bound,
    preparation: ReadyCheckpoint,
    context: CheckpointCaptureContext,
  ): Promise<TranscriptSizeProblem["reason"] | undefined> {
    const log = this.#captureLogger(context);
    let sizes: Array<{ bytes: number; key: string }> | null;
    try {
      sizes = await bound.store.transcriptSizes(preparation.checkpoint.resume);
    } catch (error) {
      if (isOwnershipLost(error)) throw error;
      // The capture reads the same parts and reports what fails there.
      return undefined;
    }
    if (sizes === null) return undefined;
    const limits = this.#limits();
    const problem = transcriptSizeProblem(sizes, limits);
    if (problem === undefined) {
      const bytes = transcriptBytes(sizes);
      if (bytes >= transcriptWarnBytes(limits)) {
        // The session's transcript, whichever capture reads it: no point.
        this.#options.logger.warn("worker.checkpoint.transcript_near_limit", {
          transcript_bytes: bytes,
          limit_bytes: limits.totalBytes,
        });
      }
      return undefined;
    }
    log.warn("worker.checkpoint.transcript_limit", {
      reason: problem.reason,
      detail: problem.detail,
    });
    await this.#report(
      { status: "rejected", reason: problem.reason, detail: problem.detail },
      context.scope,
      log,
    );
    await this.#reportLostMirror(bound, context, undefined);
    return problem.reason;
  }

  async parkBlocked(resume: string): Promise<string | undefined> {
    const bound = this.#bound;
    if (bound === undefined) return "No transcript mirror is bound";
    let sizes: Array<{ bytes: number; key: string }> | null;
    try {
      sizes = await bound.store.transcriptSizes(resume);
    } catch (error) {
      if (isOwnershipLost(error)) throw error;
      return `The transcript could not be measured: ${describe(error)}`;
    }
    if (sizes === null) return undefined;
    return transcriptSizeProblem(sizes, this.#limits())?.detail;
  }

  lastCaptureMs(): number | undefined {
    return this.#lastCaptureMs;
  }

  async workspaceRefused(): Promise<string | undefined> {
    return workspaceRefusal({
      root: this.#options.workspaceRoot,
      signal: new AbortController().signal,
      limits: this.#options.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS,
      // The capture marks a repository-less session's new files tracked
      // first, so no limit on untracked files applies to them.
      untracked: this.#bound?.claim.workspace.repository !== null,
    });
  }

  async workspaceSeal() {
    const last = this.#bound?.published ?? this.#bound?.committed;
    return await last?.seal?.();
  }

  async finalizeRefused(detail: string, scope: WorkerScope): Promise<void> {
    if (this.#bound !== undefined) this.#bound.published = undefined;
    await this.#report(
      {
        status: "rejected",
        reason: "publish_failed",
        detail: `finalize: ${detail}`,
      },
      scope,
    );
  }

  /**
   * Whatever left the turn without a checkpoint — a refusal, a blocked
   * request, a failed publish — a mirror that lost a batch is recorded
   * before the turn can be finalized without one. Answers whether it was.
   */
  async #reportLostMirror(
    bound: Bound,
    context: CheckpointCaptureContext,
    known: string | undefined,
  ): Promise<boolean> {
    let lost = known ?? (bound.store.unsettled ? UNSETTLED : undefined);
    if (lost === undefined) {
      // The run's verdict as of now: a batch the SDK gave up on after the
      // one this capture started from, which a later append may have left
      // the store settled on.
      const now = await context.recheck();
      if (now.status === "rejected" && now.reason === "mirror_error") {
        lost = now.detail;
      }
    }
    if (lost === undefined) return false;
    await this.#report(
      { status: "rejected", reason: "mirror_error", detail: lost },
      context.scope,
      this.#captureLogger(context),
    );
    return true;
  }

  /** The service's logger, every record also naming the capture's point. */
  #captureLogger(context: CheckpointCaptureContext): WorkerLogger {
    const logger = this.#options.logger;
    const point = context.point ?? "turn_end";
    const at = (fields?: Record<string, unknown>) => ({ point, ...fields });
    return {
      info: (event, fields) => logger.info(event, at(fields)),
      warn: (event, fields) => logger.warn(event, at(fields)),
      error: (event, fields) => logger.error(event, at(fields)),
    };
  }

  /**
   * Sends a refusal to the gateway, which records the ones that outlive the
   * turn as the session's pending reason. An advisory one that does not land
   * is only logged. A mirror error that does not land throws, and so does a
   * transcript limit, which would otherwise let new turns in: finalize
   * without a checkpoint is accepted only while no blocking reason is
   * recorded, so the turn must stay open rather than be reported complete
   * ahead of the heartbeat that would have recorded it.
   */
  async #report(
    preparation: RejectedCheckpoint,
    scope: WorkerScope,
    log: WorkerLogger = this.#options.logger,
  ): Promise<void> {
    try {
      await this.#options.gateway.requestCheckpoint({
        ...scope,
        preparation: {
          status: "rejected",
          reason: preparation.reason,
          detail: preparation.detail,
        },
      });
    } catch (error) {
      if (isOwnershipLost(error)) throw error;
      const unrecorded =
        preparation.reason === "mirror_error"
          ? "The transcript mirror failed"
          : isTranscriptLimit(preparation.reason)
            ? "The transcript is past its limits"
            : null;
      // A transcript limit holds new turns back too, so it has to land as well.
      if (unrecorded !== null) {
        const told = `${unrecorded} and the gateway did not record it`;
        throw new Error(`${told}: ${describe(error)}`, { cause: error });
      }
      log.warn("worker.checkpoint.report_failed", {
        reason: describe(error),
      });
    }
  }

  /**
   * The previous checkpoint a capture for `revision` may build on, which
   * finalize holds the new one to, and only while every bundle of it is still
   * in the store. The server hands out the revision after the pointer, so one
   * that follows what this run published last shows that one committed; one
   * that does not, that it was not.
   */
  async #checkpointBefore(
    bound: Bound,
    revision: number,
  ): Promise<PublishedCheckpoint | undefined> {
    if (bound.published?.revision === revision - 1) {
      bound.committed = bound.published;
    }
    bound.published = undefined;
    const chain = bound.committed;
    if (
      chain === undefined ||
      chain.revision !== revision - 1 ||
      // A bundle builds on at most one fewer; at the limit it stands alone.
      chain.links.length >= MAX_WORKSPACE_BUNDLE_CHAIN
    ) {
      return undefined;
    }
    const present = await Promise.all(
      chain.links.map(async (link) => {
        try {
          const head = await this.#options.objects.head(link.key, link.version);
          return head?.bytes === link.bytes;
        } catch {
          return false;
        }
      }),
    );
    return present.every(Boolean) ? chain : undefined;
  }

  /**
   * One put, sent again for as long as the store (or the egress proxy in
   * front of it, whose bodies for every worker leave no room) answers 503:
   * after its retry-after and up to a second more, else a backoff. A bundle
   * waits in this worker's spool, untracked parts are read again from the
   * workspace and outputs stay in memory. The store's own retries come first
   * and do not wait. A given-up attempt stops waiting at once: nothing it
   * writes after that can count.
   */
  async #putUnlessBusy(
    context: CheckpointCaptureContext,
    key: string,
    body: Uint8Array | ImmutableObjectSource,
    options?: Parameters<CheckpointObjectStore["putImmutable"]>[2],
  ): Promise<Awaited<ReturnType<CheckpointObjectStore["putImmutable"]>>> {
    const { objects } = this.#options;
    const given = context.abandoned ?? new AbortController().signal;
    for (let retries = 0; ; retries += 1) {
      try {
        return await objects.putImmutable(key, body, options);
      } catch (caught) {
        if (!answeredBusy(caught) || given.aborted) throw caught;
        const retryInMs =
          retryAfterMs(caught, this.#options.random ?? Math.random) ??
          Math.min(STORE_RETRY_FIRST_MS * 2 ** retries, LONGEST_RETRY_WAIT_MS);
        this.#captureLogger(context).warn("worker.checkpoint.upload_busy", {
          key,
          retries,
          retry_in_ms: retryInMs,
        });
        await (this.#options.sleep ?? sleepUnlessAborted)(retryInMs, given);
        if (given.aborted) throw caught;
      }
    }
  }

  async #publish(
    bound: Bound,
    preparation: ReadyCheckpoint,
    context: CheckpointCaptureContext,
    request: Extract<CheckpointRequestResponse, { status: "ready" }>,
    timer: StageTimer,
  ): Promise<CheckpointRef> {
    const manifestRef = request.manifest_ref;
    if (
      !manifestRef.startsWith(this.#options.objectPrefix) ||
      !manifestRef.endsWith("/manifest.json")
    ) {
      throw new PublishFailure(
        "request",
        `the gateway handed a manifest key outside this session: ${manifestRef}`,
      );
    }
    const directory = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
    // The version each upload answered, which the manifest names.
    const versions = new Map<string, string>();
    const upload = async (
      key: string,
      body: Uint8Array | ImmutableObjectSource,
    ) => {
      timer.startedPut();
      const result = await this.#putUnlessBusy(context, key, body, {
        contentAddressed: true,
      });
      timer.finishedPut(body, result.outcome);
      // Content-addressed keys under this publish's own directory: another
      // body there is corruption, not a race anyone could have won.
      if (result.outcome === "conflict") {
        throw new PublishFailure("upload", `${key} already holds other bytes`);
      }
      if (result.version !== undefined) versions.set(key, result.version);
    };
    const versioned = <T extends ObjectRef>(ref: T): T => {
      const version = versions.get(ref.key);
      return version === undefined ? ref : { ...ref, version };
    };
    const spool = await workerScratch(this.#options.workspaceRoot, "publish");
    if (spool === undefined) {
      throw new PublishFailure(
        "workspace",
        "the workspace .git is not a directory",
      );
    }
    // The lease is held and the engine stopped: the one moment the session's
    // own commits may be remade before this capture pins the tip.
    const repaired = await timer.time("attribution_repair", () =>
      repairAttribution({
        root: this.#options.workspaceRoot,
        home: this.#options.home ?? "",
        tool: this.#options.repairTool,
        gateway: this.#options.gateway,
        scope: context.scope,
        spool,
        ...(bound.judgedTip === undefined ? {} : { judged: [bound.judgedTip] }),
        logger: this.#captureLogger(context),
      }),
    );
    if ("head" in repaired && repaired.head !== undefined) {
      bound.judgedTip = repaired.head;
    }
    if (repaired.status !== "clean") {
      this.#captureLogger(context).info("worker.attribution_repair", {
        status: repaired.status,
        ...("reason" in repaired ? { reason: repaired.reason } : {}),
      });
    }
    const previous = await timer.time("chain", () =>
      this.#checkpointBefore(bound, request.revision),
    );
    const limits = this.#options.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS;
    const maxBundleBytes = limits.maxBundleBytes;
    const workspaceLimit =
      request.checkpoint_workspace_limit_bytes ??
      bound.claim.checkpoint_workspace_limit_bytes ??
      CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT;
    const previousChainBytes =
      previous?.links.reduce((total, link) => total + link.bytes, 0) ?? 0;
    let captured: WorkspaceCaptureResult;
    let bundle: ObjectRef;
    // Whether the workspace still reads as this capture took it.
    let stillReads: () => Promise<boolean>;
    try {
      const workspaceCapture =
        this.#options.captureWorkspace ?? captureWorkspace;
      const capture = (
        extra: Partial<Parameters<typeof captureWorkspace>[0]>,
      ) =>
        workspaceCapture({
          root: this.#options.workspaceRoot,
          bundlePath: join(spool, "workspace.bundle"),
          signal: new AbortController().signal,
          limits: {
            ...limits,
            maxUntrackedBytes: Math.min(
              limits.maxUntrackedBytes,
              workspaceLimit,
            ),
          },
          ...(bound.instructions.pin === undefined
            ? {}
            : { instructions: bound.instructions.pin }),
          ...(bound.claim.workspace.repository === null
            ? { markNewFiles: true }
            : {}),
          keepBranches: true,
          instructionFiles: this.#options.instructionFiles,
          ...extra,
        });
      captured = await timer.time("git", () =>
        captureOntoChain(capture, {
          commits: request.remote_base ? bound.remote : undefined,
          previous,
          maxBundleBytes,
        }),
      );
      if (captured.status === "refused") {
        throw captured.overLimit === true
          ? new WorkspaceLimitReached(captured.reason)
          : new PublishFailure("workspace", captured.reason);
      }
      const { fingerprint } = captured.capture;
      stillReads = async () => {
        const now = await capture({
          fingerprintOnly: true,
          // Never written; the spool is gone by then.
          bundlePath: join(
            this.#options.workspaceRoot,
            ".git",
            "werft-unwritten.bundle",
          ),
        });
        return (
          now.status === "captured" && now.capture.fingerprint === fingerprint
        );
      };
      const { bytes, path, sha256: digest } = captured.capture.bundle;
      // Before anything is uploaded: what finalize holds the checkpoint to.
      const pinned =
        (captured.capture.bundle.incremental ? previousChainBytes : 0) +
        bytes +
        distinctUntrackedBytes(captured.capture.untracked);
      if (pinned > workspaceLimit) {
        throw new WorkspaceLimitReached(
          `the checkpoint would pin ${pinned} bytes of the workspace, over the ${workspaceLimit} one checkpoint may`,
        );
      }
      bundle = {
        bytes,
        key: `${directory}workspace-${digest}.bundle`,
        sha256: digest,
      };
      await timer.time("bundle_upload", () =>
        upload(bundle.key, {
          bytes,
          sha256: digest,
          open: () => createReadStream(path),
        }),
      );
    } finally {
      await rm(spool, { force: true, recursive: true });
    }
    const { capture } = captured;
    // A snapshot of uncommitted tracked files is the platform's own commit:
    // it is not judged, it is named so request_push can say what to do. The
    // commits under it are judged once the agent commits and the turn's
    // repair has run.
    const mismatches =
      capture.gitCommit === capture.headCommit
        ? await timer.time("attribution_check", () =>
            workspaceMismatches({
              root: this.#options.workspaceRoot,
              tip: capture.gitCommit,
              expectations: claimExpectations(bound.claim),
              stripEmails: bound.claim.git_strip ?? [],
              protectedCommits:
                repaired.status === "skipped"
                  ? null
                  : repaired.protectedCommits,
            }),
          )
        : [workingTreeSnapshotMismatch(capture.gitCommit)];
    const bases = capture.bundle.incremental ? (previous?.links ?? []) : [];
    timer.reused(bases.length);
    // Stored content by digest, as out/ files are: a part the checkpoint
    // this one builds on already holds, under any path, is named again
    // rather than uploaded. Only a versioned ref, which finalize vouches for.
    const earlierParts = new Map(
      previous?.untracked
        .filter((ref) => ref.version !== undefined)
        .map((ref) => [ref.sha256, ref]),
    );
    const distinct = new Map<
      string,
      { file: UntrackedCapture; part: UntrackedCapture["parts"][number] }
    >();
    let unchanged = 0;
    const untracked: WorkspaceArtifact[] = capture.untracked.flatMap((file) =>
      file.parts.map((part): WorkspaceArtifact => {
        const earlier = earlierParts.get(part.sha256);
        let ref: ObjectRef;
        if (earlier !== undefined && earlier.bytes === part.bytes) {
          unchanged += 1;
          timer.reused(1);
          ref = {
            bytes: earlier.bytes,
            key: earlier.key,
            sha256: earlier.sha256,
            ...(earlier.version === undefined
              ? {}
              : { version: earlier.version }),
          };
        } else {
          ref = {
            bytes: part.bytes,
            key: `${directory}untracked/${part.sha256}`,
            sha256: part.sha256,
          };
          if (!distinct.has(ref.key)) distinct.set(ref.key, { file, part });
        }
        return {
          ...ref,
          ...(file.executable ? { executable: true } : {}),
          path: file.path,
          ...(part.offset === 0 ? {} : { offset: part.offset }),
        };
      }),
    );
    await timer.time("untracked_upload", () =>
      withinUploadBudget(
        [...distinct],
        {
          count: UPLOAD_CONCURRENCY,
          bytes:
            this.#options.uploadBytesInFlight ?? OBJECT_UPLOAD_BYTES_IN_FLIGHT,
        },
        ([, { part }]) => part.bytes,
        ([key, { file, part }]) =>
          upload(key, {
            bytes: part.bytes,
            sha256: part.sha256,
            open: () =>
              untrackedPart(
                this.#options.workspaceRoot,
                file,
                part.offset,
                part.bytes,
              ),
          }),
      ),
    );

    // Inherited by digest from the checkpoint this one builds on, whatever
    // its bundle chain did, since finalize vouches for that pointer's refs.
    const parent =
      bound.committed?.revision === request.revision - 1
        ? bound.committed
        : undefined;
    const earlierOutputs = new Map(
      parent?.outputs
        .filter((ref) => ref.version !== undefined)
        .map((ref) => [ref.sha256, ref]),
    );
    const uploadedOutputs = new Map<string, ObjectRef>();
    let outputsInherited = 0;
    // A workspace without out/ publishes and logs exactly what it did before.
    const hasOutputs = await lstat(
      join(this.#options.workspaceRoot, OUTPUT_DIRECTORY),
    ).then(
      () => true,
      () => false,
    );
    const indexed: OutputIndex = !hasOutputs
      ? { dropped: 0, outputs: [] }
      : await timer.time("outputs", () =>
          indexOutputs({
            workspaceRoot: this.#options.workspaceRoot,
            ...(this.#options.outputLimits === undefined
              ? {}
              : { limits: this.#options.outputLimits }),
            store: async ({ bytes, path }) => {
              const digest = sha256Hex(bytes);
              const earlier = earlierOutputs.get(digest);
              if (earlier !== undefined && earlier.bytes === bytes.byteLength) {
                outputsInherited += 1;
                timer.reused(1);
                const { path: _path, ...ref } = earlier;
                return { ...ref, path };
              }
              let ref = uploadedOutputs.get(digest);
              if (ref === undefined) {
                ref = refOf(`${directory}outputs/${digest}`, bytes);
                await upload(ref.key, bytes);
                ref = versioned(ref);
                uploadedOutputs.set(digest, ref);
              }
              return { ...ref, path };
            },
          }),
        );

    const transcripts = await timer.time("transcript", () =>
      bound.store
        .captureTranscripts(preparation.checkpoint.resume)
        .catch((error: unknown) => {
          throw error instanceof TranscriptTooLargeError
            ? new TranscriptLimitReached({
                reason: error.reason,
                detail: error.message,
              })
            : error;
        }),
    );
    if (transcripts === null) {
      throw new PublishFailure(
        "transcript",
        `engine session ${preparation.checkpoint.resume} has no mirrored root transcript`,
      );
    }
    // Pinned, but only worth committing if nothing was lost on the way: a
    // batch whose append failed is one the SDK may still retry or give up
    // on, and a mirror error the engine raised since the verdict means the
    // pinned parts are missing entries nobody can name.
    if (bound.store.unsettled) {
      throw new MirrorLost(UNSETTLED);
    }
    const now = await timer.time("recheck", () => context.recheck());
    if (now.status === "rejected" && now.reason === "mirror_error") {
      throw new MirrorLost(now.detail);
    }

    const oversized = transcriptSizeProblem(
      transcriptParts(transcripts),
      this.#limits(),
    );
    if (oversized !== undefined) throw new TranscriptLimitReached(oversized);
    // Finalize refuses a manifest over either limit only after everything it
    // names was uploaded, so it is refused here first.
    const restoring =
      1 +
      bases.length +
      untracked.length +
      transcripts.root.parts.length +
      Object.values(transcripts.subagents).reduce(
        (total, revision) => total + revision.parts.length,
        0,
      );
    // Outputs get only the objects restoring leaves; the ones past that were
    // uploaded but are dropped, not the checkpoint. Indexing after the
    // transcripts would put the uploads between their capture and the
    // checks above.
    let room = DEFAULT_MAX_MANIFEST_OBJECTS - restoring;
    let outputsDropped = indexed.dropped;
    const listed = indexed.outputs.filter((output) => {
      if ("omitted" in output) return true;
      if (room > 0) {
        room -= 1;
        return true;
      }
      outputsDropped += 1;
      return false;
    });
    const referenced = restoring + storedOutputs(listed).length;
    if (referenced > DEFAULT_MAX_MANIFEST_OBJECTS) {
      throw new PublishFailure(
        "manifest",
        `the manifest would name ${referenced} objects, over the ${DEFAULT_MAX_MANIFEST_OBJECTS} the control plane reads`,
      );
    }
    const createdAt = (this.#options.now?.() ?? new Date()).toISOString();
    const manifestOf = (
      outputs: readonly CheckpointOutput[],
    ): CheckpointManifest => ({
      ...(mismatches.length === 0 ? {} : { attribution: { mismatches } }),
      createdAt,
      cwd: this.#options.workspaceRoot,
      engine: preparation.checkpoint.engine,
      ...(outputs.length === 0 ? {} : { outputs }),
      resume: preparation.checkpoint.resume,
      revision: request.revision,
      runtime: bound.runtime,
      sessionId: bound.claim.session_id,
      transcripts,
      version: capture.remoteBase ? 3 : 2,
      ...(context.captureKind === undefined
        ? {}
        : { captureKind: context.captureKind }),
      ...(context.workerState === undefined
        ? {}
        : { workerState: context.workerState }),
      workspace: {
        ...(bases.length === 0 ? {} : { baseBundles: bases }),
        bundle: versioned(bundle),
        gitCommit: capture.gitCommit,
        ...(capture.remoteBase === undefined
          ? {}
          : {
              remoteBase: {
                commits: capture.remoteBase.commits,
                needs: capture.remoteBase.needs,
              },
            }),
        ...(capture.sources.length === 0
          ? {}
          : { sources: capture.sources.map((s) => ({ ...s })) }),
        untracked: untracked.map(versioned),
      },
    });
    let manifest = manifestOf(listed);
    let encoded = this.#codec.encode(manifest);
    let outputsRefused = indexed.refused;
    // The index does not restore anything, so an index too long to read
    // leaves the checkpoint without it rather than fail it.
    if (
      encoded.bytes.byteLength > DEFAULT_MAX_MANIFEST_BYTES &&
      manifest.outputs !== undefined
    ) {
      outputsRefused = `listing ${manifest.outputs.length} outputs takes the manifest to ${encoded.bytes.byteLength} bytes, over the ${DEFAULT_MAX_MANIFEST_BYTES} the control plane reads`;
      manifest = manifestOf([]);
      encoded = this.#codec.encode(manifest);
    }
    const outputs = manifest.outputs ?? [];
    timer.manifest(encoded.bytes.byteLength);
    if (encoded.bytes.byteLength > DEFAULT_MAX_MANIFEST_BYTES) {
      throw new PublishFailure(
        "manifest",
        `the manifest is ${encoded.bytes.byteLength} bytes, over the ${DEFAULT_MAX_MANIFEST_BYTES} the control plane reads`,
      );
    }
    // Before the manifest, so a restore that finds the manifest finds this
    // too; missing it costs a restore only its notice.
    const leftOut = leftOutRecord(capture);
    if (leftOut !== undefined) {
      await this.#putUnlessBusy(
        context,
        ignoredPathsKey(manifestRef),
        leftOut,
      ).catch((error: unknown) => {
        if (isOwnershipLost(error)) throw error;
        this.#captureLogger(context).warn(
          "worker.checkpoint.ignored_paths_failed",
          { reason: describe(error) },
        );
      });
    }
    const stored = await timer.time("manifest", async () => {
      timer.startedPut();
      const result = await this.#putUnlessBusy(
        context,
        manifestRef,
        encoded.bytes,
      );
      timer.finishedPut(encoded.bytes, result.outcome);
      return result;
    });
    if (stored.outcome === "conflict") {
      throw new PublishFailure(
        "manifest",
        `${manifestRef} already holds another manifest`,
      );
    }
    bound.published = {
      revision: request.revision,
      links: [...bases, manifest.workspace.bundle],
      tips: [
        ...(bases.length === 0 ? [] : (previous?.tips ?? [])),
        ...capture.bundle.tips,
      ],
      ...(capture.remoteBase && { carried: capture.remoteBase.carried }),
      untracked: manifest.workspace.untracked,
      outputs: storedOutputs(outputs),
      seal: async () => {
        if (!(await stillReads())) return undefined;
        const commit = bound.instructions.pin?.commit;
        return {
          revision: request.revision,
          manifest_sha256: encoded.sha256,
          fingerprint: capture.fingerprint,
          ...(commit === undefined ? {} : { instructions_commit: commit }),
        };
      },
    };
    this.#captureLogger(context).info("worker.checkpoint.published", {
      revision: request.revision,
      manifest_ref: manifestRef,
      git_commit: capture.gitCommit,
      untracked: untracked.length,
      untracked_bytes: capture.untracked.reduce(
        (total, file) => total + file.bytes,
        0,
      ),
      untracked_changed: untracked.length - unchanged,
      untracked_unchanged: unchanged,
      untracked_uploads: distinct.size,
      ...(hasOutputs
        ? {
            outputs: outputs.length,
            outputs_too_large: outputs.length - storedOutputs(outputs).length,
            outputs_dropped: outputsDropped,
            outputs_inherited: outputsInherited,
            outputs_uploads: uploadedOutputs.size,
            ...(outputsRefused === undefined
              ? {}
              : { outputs_refused: outputsRefused }),
          }
        : {}),
      manifest_bytes: encoded.bytes.byteLength,
      bundle_bytes: bundle.bytes,
      base_bundles: bases.length,
      ...timer.fields(),
    });
    return {
      revision: request.revision,
      manifest_ref: manifestRef,
      manifest_sha256: encoded.sha256,
      ...(stored.version === undefined
        ? {}
        : { manifest_version: stored.version }),
    };
  }
}

/** The fenced identity a claim runs under, before any turn. */
function claimScope(claim: BootstrapClaimResponse): WorkerScope {
  return {
    session_id: claim.session_id,
    turn_id: null,
    attempt_id: claim.attempt_id,
    lease_epoch: claim.lease_epoch,
    execution_generation: claim.execution_generation,
    auth_revision: claim.auth_revision,
  };
}

/**
 * The gateway's plan for the claim's checkpoint, or a refusal, with the
 * checkpoint it restores. A plan for another revision or manifest means the
 * pointer moved after the claim, and the claim is what this worker restores
 * — unless the plan says it falls back from the claim's own pointer, which
 * was damaged, to an earlier revision. That one is pinned by the
 * digest the plan carries, since the claim only knows the pointer's.
 */
function planFor(
  answer: Awaited<ReturnType<WorkerGatewayClient["restorePlan"]>>,
  pointer: CheckpointRef,
): { plan: RestorePlanWire; restoring: CheckpointRef } {
  switch (answer.status) {
    case "none":
      throw new RestoreRefused(
        "CHECKPOINT_UNAVAILABLE",
        `the claim names revision ${pointer.revision} and the gateway has no checkpoint`,
      );
    case "unavailable":
      throw new RestoreRefused(answer.code, answer.reason);
    case "incompatible":
      throw new RestoreRefused(
        answer.code,
        answer.mismatches
          .map(
            ({ expected, field, found }) =>
              `${field} ${found} where this worker runs ${expected}`,
          )
          .join("; "),
      );
    case "ready":
      break;
  }
  const { plan } = answer;
  if (plan.fallback !== undefined) {
    if (
      plan.fallback.pointer_revision !== pointer.revision ||
      plan.revision >= pointer.revision
    ) {
      throw new RestoreRefused(
        "CHECKPOINT_UNAVAILABLE",
        `the gateway falls back from revision ${plan.fallback.pointer_revision} to ${plan.revision}, not from the claim's ${pointer.revision} to an earlier one`,
      );
    }
    return {
      plan,
      restoring: {
        revision: plan.revision,
        manifest_ref: plan.manifest_ref,
        manifest_sha256: plan.manifest_sha256,
        ...(plan.manifest_version === undefined
          ? {}
          : { manifest_version: plan.manifest_version }),
      },
    };
  }
  if (
    plan.revision !== pointer.revision ||
    plan.manifest_ref !== pointer.manifest_ref
  ) {
    throw new RestoreRefused(
      "CHECKPOINT_UNAVAILABLE",
      `the gateway planned revision ${plan.revision} (${plan.manifest_ref}), not the claim's ${pointer.revision} (${pointer.manifest_ref})`,
    );
  }
  return { plan, restoring: pointer };
}

/**
 * The object store failing to answer, or the gateway failing to plan for the
 * same reason (it reads the checkpoint's objects too, and answers a
 * retryable error then). Everything else fails the claim as before.
 */
function isRestoreOutage(error: unknown): boolean {
  return (
    (error instanceof WorkerGatewayRequestError && error.retryable) ||
    isObjectStoreOutage(error) ||
    error instanceof RemoteBaseUnreachable
  );
}

/**
 * A 503's retry-after in whole seconds and up to a second more that `draw`
 * picks, never past the longest wait, since the store's own value may be a
 * day. The Node handler lowercases header names. A 0 takes the backoff instead.
 */
function retryAfterMs(error: unknown, draw: () => number) {
  const value = (error as { $response?: { headers?: Record<string, string> } })
    .$response?.headers?.["retry-after"];
  if (!/^[1-9]\d*$/.test(value ?? "")) return undefined;
  const spread = Math.floor(draw() * 1000);
  return Math.min(Number(value) * 1000 + spread, LONGEST_RETRY_WAIT_MS);
}

const unavailable = (reason: string) =>
  new RestoreRefused("CHECKPOINT_UNAVAILABLE", reason);

/** What the captured untracked files store, one part's digest counted once. */
function distinctUntrackedBytes(files: readonly UntrackedCapture[]): number {
  const parts = new Map<string, number>();
  for (const file of files) {
    for (const part of file.parts) parts.set(part.sha256, part.bytes);
  }
  let total = 0;
  for (const bytes of parts.values()) total += bytes;
  return total;
}

/**
 * `bytes` of the untracked file at `offset`, read again through the
 * capture's confined open on every call, so a store can retry the upload.
 * The store checks the digest the capture took; a file whose size moved
 * since is refused here first.
 */
async function* untrackedPart(
  workspaceRoot: string,
  file: UntrackedCapture,
  offset: number,
  bytes: number,
): AsyncGenerator<Uint8Array> {
  const opened = await openWorkspaceFile({ path: file.path, workspaceRoot });
  if (opened.status === "refused") {
    throw new PublishFailure("workspace", opened.reason);
  }
  try {
    if (opened.size !== file.bytes) {
      throw new PublishFailure(
        "workspace",
        `untracked file ${JSON.stringify(file.path)} changed before it was uploaded`,
      );
    }
    let position = offset;
    const end = offset + bytes;
    while (position < end) {
      const chunk = new Uint8Array(Math.min(PART_READ_BYTES, end - position));
      const { bytesRead } = await opened.file.read(
        chunk,
        0,
        chunk.byteLength,
        position,
      );
      if (bytesRead === 0) {
        throw new PublishFailure(
          "workspace",
          `untracked file ${JSON.stringify(file.path)} changed before it was uploaded`,
        );
      }
      position += bytesRead;
      yield chunk.subarray(0, bytesRead);
    }
  } finally {
    await opened.file.close().catch(() => undefined);
  }
}

function refOf(key: string, bytes: Uint8Array): ObjectRef {
  return { bytes: bytes.byteLength, key, sha256: sha256Hex(bytes) };
}
