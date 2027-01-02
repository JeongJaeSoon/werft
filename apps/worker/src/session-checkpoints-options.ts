import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import type {
  CheckpointObjectStore,
  RuntimeFingerprint,
  RuntimeModule,
  TranscriptLimits,
  TranscriptWriteOptions,
  WorkerGatewayClient,
} from "@werft-ai/runtime-core";
import type { RefreshInstructions } from "./branch-instructions.ts";
import type { RemoteWaits } from "./capture-submodule-remotes.ts";
import type { WorkerLogger } from "./console-logger.ts";
import type { RemoteBaseOptions } from "./light-checkpoint.ts";
import type { WorkspacePreparer } from "./workspace.ts";
import type {
  captureWorkspace,
  WorkspaceCaptureLimits,
} from "./workspace-capture.ts";
import type { OutputLimits } from "./workspace-outputs.ts";

export type SessionCheckpointsOptions = {
  gateway: Pick<WorkerGatewayClient, "requestCheckpoint" | "restorePlan"> &
    Partial<Pick<WorkerGatewayClient, "historyFetch" | "protectedCommits">>;
  /** `HISTORY_FETCH_TOLD_MS`; less only in tests. */
  historyFetchToldMs?: number;
  /**
   * The attribution repair tool and the HOME it reads the claim's files
   * under; absent outside the image, where no repair runs.
   */
  repairTool?: string;
  home?: string;
  logger: WorkerLogger;
  /** Whether people may be shown a file's name: false for one with a secret. */
  mayName?: (path: string) => boolean;
  /** Scoped to the session: every key it takes starts with `objectPrefix`. */
  objects: CheckpointObjectStore;
  /** `sessions/<id>/`; known once the claim is in. */
  objectPrefix: () => string;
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
  /** For a session with nothing to restore; a restore takes the checkpoint's. */
  instructionsCommit?: WorkspacePreparer["instructionsCommit"];
  clonedCommit?: WorkspacePreparer["clonedCommit"];
  refreshInstructions?: RefreshInstructions;
  /** Absent, a checkpoint that leaves the remote's history out is refused. */
  remoteBase?: RemoteBaseOptions;
  /** Swapped in by tests that need a workspace refused or captured slowly. */
  captureWorkspace?: typeof captureWorkspace;
  /** Its own unless a test waits less for remotes. */
  remoteWaits?: RemoteWaits;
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
