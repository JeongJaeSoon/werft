import type {
  AttributionMismatch,
  CheckpointBlockReason,
  CheckpointCodec,
  CheckpointManifest,
  CheckpointObjectStore,
  CheckpointOutput,
  CompatibilityMismatch,
  ObjectRef,
  StoredOutput,
  TranscriptLimits,
  TranscriptSizeProblem,
  WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import type { Setting } from "../limits/index.ts";
import type { CheckpointStore } from "./ports/checkpoint-store.ts";
import type { CheckpointChanges } from "./ports/checkpoint-verifier.ts";
import type { WorkspaceBundleVerifier } from "./ports/workspace-bundle-verifier.ts";

export type CheckpointRequest = {
  /** Where this attempt must upload its manifest. */
  manifestRef: string;
  revision: number;
  sessionId: string;
};

export type CheckpointRequestDecision =
  | { status: "ready"; request: CheckpointRequest }
  | { detail: string; reason: CheckpointBlockReason; status: "blocked" };

export type ManifestVerdict =
  | {
      /** Finalize only: what it changed, when that could be counted. */
      changes?: CheckpointChanges;
      manifest: CheckpointManifest;
      status: "verified";
      /**
       * Set by a `locked` finalize once every version the checkpoint names
       * was hashed by version and held — by this finalize, or, for what it
       * inherited, by the finalizes behind the pointer it follows
       * (`verifiedRefs`). The pointer records it, and it is the only thing
       * that lets a later read trust those versions unhashed.
       */
      versionsHeld?: true;
    }
  | {
      /**
       * Set when the transcript is past `TRANSCRIPT_LIMITS`: that is not a
       * fault of this publish but where the engine session stands, and the
       * gateway records it on the session.
       */
      limit?: TranscriptSizeProblem["reason"];
      reason: string;
      status: "rejected";
    };

export type RestoreArtifact =
  | {
      /**
       * The subagent subpath for a subagent transcript, and "" for the root
       * transcript and the workspace bundle.
       */
      label: string;
      objects: readonly ObjectRef[];
      kind: "transcript_root" | "transcript_subagent" | "workspace_bundle";
    }
  // Each object names the workspace-relative path it is restored to.
  | {
      label: string;
      objects: readonly WorkspaceArtifact[];
      kind: "workspace_untracked";
    };

export type RestorePlan = {
  artifacts: readonly RestoreArtifact[];
  cwd: string;
  engine: string;
  /**
   * The commit the workspace is restored to. It is fetched out of the
   * `workspace_bundle` artifact below, never from a remote — see
   * `CheckpointWorkspace.bundle`.
   */
  gitCommit: string;
  manifestRef: string;
  /**
   * The digest the restored revision committed its manifest with. The claim
   * carries the pointer's; after a fallback this is the only place the
   * worker learns the one to pin the manifest it downloads to.
   */
  manifestSha256: string;
  /** The manifest version the restored revision pinned, when there is one. */
  manifestVersion?: string;
  /**
   * Every object key the plan needs, deduplicated, in download order. Keys
   * only: where an object carries a `version`, the artifact list is what the
   * worker downloads from, because the key's current object may be a later
   * write than the one this checkpoint verified.
   */
  objectKeys: readonly string[];
  resume: string;
  /** The revision this plan restores, which is the pointer's unless `fallback`. */
  revision: number;
  /**
   * Present only when the pointer's own checkpoint did not verify and an
   * earlier revision is restored instead: the resumed session is then older
   * than the one the pointer recorded, and whoever resumes it must be able
   * to tell.
   */
  fallback?: RestoreFallback;
};

export type RestoreFallbackSkip = { reason: string; revision: number };

export type RestoreFallback = {
  /** The revision the session pointer names, and could not be restored. */
  pointerRevision: number;
  /**
   * Every revision tried and refused before the restored one, newest first,
   * starting with the pointer's.
   */
  skipped: readonly RestoreFallbackSkip[];
};

export type RestorePlanResult =
  | { plan: RestorePlan; status: "ready" }
  | { status: "none" }
  | { code: "CHECKPOINT_UNAVAILABLE"; reason: string; status: "unavailable" }
  | {
      code: "INCOMPATIBLE_CHECKPOINT";
      /**
       * Present when the pointer's checkpoint was damaged and it is the
       * earlier `revision` that the runtime cannot resume.
       */
      fallback?: RestoreFallback & { revision: number };
      mismatches: readonly CompatibilityMismatch[];
      status: "incompatible";
    };

export type PushSourceResult =
  | {
      gitCommit: string;
      revision: number;
      status: "ready";
      /**
       * The local branches the checkpoint kept, which a push request may
       * name as its source instead of the snapshot `gitCommit`. Absent for
       * a checkpoint from before sources.
       */
      sources?: Array<{ commit: string; name: string }>;
      /** What the worker found wrong with the commits; absent when nothing. */
      mismatches?: AttributionMismatch[];
    }
  | { status: "none" }
  | { reason: string; status: "unavailable" };

export type SessionOutputsResult =
  | { outputs: readonly CheckpointOutput[]; revision: number; status: "ready" }
  | { status: "none" }
  | { reason: string; status: "unavailable" };

export type SessionOutputBodyResult =
  | { body: AsyncIterable<Uint8Array>; output: StoredOutput; status: "ready" }
  /** No checkpoint, no such path, or a path listed without its bytes. */
  | { status: "missing" }
  | { reason: string; status: "unavailable" };

export type PushBundlesResult =
  /** The bundle files, oldest first, each hashed to its manifest digest. */
  | { files: string[]; status: "ready" }
  | { reason: string; status: "unavailable" };

export type CheckpointServiceDependencies = {
  /** Manifest codecs by engine name. */
  codecs: Readonly<Record<string, CheckpointCodec>>;
  /**
   * Where a workspace bundle is spooled while it is verified; defaults to the
   * OS temp directory. It needs room for `maxConcurrentBundleVerifications`
   * bundles of `maxWorkspaceBundleBytes` each, and a git-backed verifier
   * puts its own copy of the pack beside that, usually under the same root.
   */
  bundleSpoolRoot?: string;
  /**
   * How long a bundle whose verification threw is answered with that same
   * retryable error instead of being verified again. A throw is a
   * limit or a host fault, never a verdict, so the checkpoint is not retired;
   * but a bundle that runs the verifier out of its limits does so on every
   * retry, and each retry holds one of the few verification slots for up to
   * the verifier's timeout. Keyed by the bundle's digest, the commit and the
   * verifier's `policy`, so new limits verify it again at once. 0 turns it
   * off.
   */
  bundleRetryCooldownMs?: number;
  /** Milliseconds since the epoch; tests pin it to step the cooldown. */
  clock?: () => number;
  /**
   * How many workspace bundles may be read and verified at once.
   *
   * Reading one no longer holds it in memory — it is streamed to disk — but
   * verifying it still starts git processes, each allowed its own address
   * space (`CHECKPOINT_GIT_MEMORY_MB`, fetch and index-pack alive together),
   * and spools a bundle and a copy of its pack to disk. The size ceiling
   * below bounds one of those; this bounds how many the process runs at
   * once, which is what the API container's memory limit is sized against.
   */
  maxConcurrentBundleVerifications?: number;
  /**
   * Largest manifest the control plane will read, in bytes, and the most
   * objects one may name. The worker writes the manifest, so both are
   * untrusted: without them a claimed worker makes a finalize hold an
   * arbitrarily large object in memory, or fan out one HEAD and GET per
   * reference it cares to list. The size is checked with a HEAD before the
   * body is fetched and again on the bytes that arrived; `protectedCommits`,
   * which holds nothing, skips the HEAD and stops its read past the limit.
   */
  maxManifestBytes?: number;
  maxManifestObjects?: number;
  /**
   * What one checkpoint being finalized may pin of the workspace: its bundle
   * chain and its untracked objects, one stored object counted once. Read at
   * each finalize; a restore is not held to it, so lowering it never retires
   * a checkpoint already committed.
   */
  maxCheckpointWorkspaceBytes?: Setting<number>;
  /** `TRANSCRIPT_LIMITS` unless a test sets smaller ones. */
  transcriptLimits?: TranscriptLimits;
  /**
   * After a `protectedCommits` call took versions on the held pointer's
   * word instead of a HEAD: how many, and which pointer vouched. A restore
   * that later finds one of them damaged is traced back through this.
   */
  onProtectedCommits?: (event: ProtectedCommitsTrust) => void;
  /**
   * How many committed revisions below the pointer a restore may try when
   * the pointer's own checkpoint does not verify. Each one tried is read and
   * hashed in full, bundle included, so this bounds what one restore can
   * cost; 0 turns fallback off.
   */
  maxRestoreFallbacks?: number;
  /**
   * Largest workspace bundle the control plane will read, in bytes.
   *
   * A policy, not a memory budget: the bundle is streamed through a hash to
   * disk and never held. What it does bound is the time and disk one
   * verification takes — the read, the spool file, git indexing the pack
   * under its per-invocation timeout — so raising it means checking those
   * (see `DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES`).
   *
   * Two consequences worth knowing before changing it. A checkpoint over the
   * limit is refused rather than promoted unverified, so a session whose
   * workspace outgrows the limit stops checkpointing entirely and says so in
   * the rejection reason; (incremental bundles) is what keeps a long
   * session from walking into that. And the limit is applied on the way out as
   * well as in, so lowering it retires restore plans that were committed under
   * the old one — raise it back and they return.
   */
  maxWorkspaceBundleBytes?: number;
  /**
   * How far a committed checkpoint's objects are protected once verified.
   *
   * `locked`, the default: every object — the manifest, each transcript part,
   * the bundle, each untracked file — must be named by version. Finalize
   * reads those versions, and before answering "verified" places a legal hold
   * on each one, so the bytes it judged are the bytes restore reads, and
   * nobody without the hold permission can delete them. A key being
   * overwritten, deleted or reused after that changes nothing a checkpoint
   * names. The store must offer `hold`.
   *
   * `unversioned`: for a store without versions or Object Lock, or one whose
   * version ids are not the ones the manifests name (a bucket restored from a
   * backup). Objects are read by key; versions a manifest carries are ignored
   * and left out of the restore plan; nothing is held; and every object is
   * hashed again on every finalize, since only a version can vouch for bytes
   * read earlier. What finalize verified is then only as durable as the key:
   * a delete or overwrite after the commit is found at restore, not
   * prevented.
   */
  objectProtection?: ObjectProtection;
  /** Tests pin it; it must match `PUBLISH_ID`. */
  newPublishId?: () => string;
  objects: CheckpointObjectStore;
  store: CheckpointStore;
  /**
   * Defaults to `rejectUnverifiedWorkspaceBundles`, so a deployment that has
   * not said how its bundles are verified commits no checkpoints at all
   * rather than commits ones that may not restore.
   */
  workspaceBundles?: WorkspaceBundleVerifier;
};

export type ObjectProtection = "locked" | "unversioned";

export type ProtectedCommitsTrust = {
  /** Distinct versions the call did not HEAD. */
  heldSkipped: number;
  judgedRevisions: number;
  pointerRevision: number | null;
  sessionId: string;
  /** The committed pointer whose `versionsHeld` record they stood on. */
  vouchingRevision: number | null;
};
