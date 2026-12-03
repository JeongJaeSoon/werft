import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  type CheckpointRef,
  MAX_PROTECTED_COMMITS,
} from "@werft-ai/contracts";
import type {
  AttributionMismatch,
  CheckpointBlockReason,
  CheckpointCodec,
  CheckpointManifest,
  CheckpointObjectStore,
  CheckpointOutput,
  CheckpointPreparation,
  CompatibilityMismatch,
  ObjectHead,
  ObjectRef,
  RuntimeFingerprint,
  StoredOutput,
  TranscriptLimits,
  TranscriptSizeProblem,
  WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import {
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_MANIFEST_OBJECTS,
  DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES,
  MAX_WORKSPACE_BUNDLE_CHAIN,
  runtimeFor,
  storedOutputs,
  TRANSCRIPT_LIMITS,
  transcriptGenerationOf,
  transcriptParts,
  transcriptSizeProblem,
  untrackedFiles,
  workspacePathsProblem,
} from "@werft-ai/runtime-core";
import { readSetting, type Setting } from "../limits/index.ts";
import { createCooldown, createGate } from "./bundle-throttle.ts";
import {
  chainOf,
  checkpointWorkspaceBytes,
  engineOf,
  inBatches,
  keepSet,
  own,
  parentOf,
  readGate,
  sha256,
} from "./checkpoint-support.ts";
import type {
  CheckpointFence,
  CheckpointPointer,
  CheckpointStore,
} from "./ports/checkpoint-store.ts";
import {
  rejectUnverifiedWorkspaceBundles,
  type WorkspaceBundleFile,
  type WorkspaceBundleVerifier,
} from "./ports/workspace-bundle-verifier.ts";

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

/**
 * Every object a session may own lives under this prefix, and nothing else
 * does. A manifest naming a key outside its own session's namespace is refused
 * rather than trusted, so a worker fenced for one session cannot pin another
 * session's transcript into its restore plan. Hosts build the transcript mirror
 * prefix from this too.
 */
export function sessionObjectPrefix(sessionId: string): string {
  return `sessions/${sessionId}/`;
}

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

export const DEFAULT_MAX_CONCURRENT_BUNDLE_VERIFICATIONS = 2;
/** How many bytes of one manifest's objects are read to be hashed at once. */
export const DIGEST_BYTES_IN_FLIGHT = 64 * 1024 * 1024;
export const DEFAULT_MAX_RESTORE_FALLBACKS = 3;
// How many checkpoints one protectedCommits call judges at once; their
// bundle verifications queue on the same gate as every other.
const PROTECTED_JUDGE_CONCURRENCY = 4;

// The git verifier's own timeout: a bundle that keeps throwing then holds a
// verification slot at most half the time.
export const DEFAULT_BUNDLE_RETRY_COOLDOWN_MS = 60_000;
// One revision tried can cost the manifest's full object limit in reads plus
// a bundle hashed whole; this is what keeps a restore from becoming a scan.
export const MAX_RESTORE_FALLBACKS_CEILING = 10;

/**
 * Every publish gets its own key: the attempt's, and within it one per
 * `requestCheckpoint` answer.
 *
 * Keying by revision alone deadlocks the session: a worker that uploads and
 * then dies before finalizing leaves an orphan object at the key the next
 * attempt is handed, and create-only then refuses every later manifest for that
 * revision forever. Keying by attempt alone does the same inside one attempt:
 * a manifest that was uploaded and never committed — its finalize refused, or
 * its put timed out after landing — sits at the key the attempt's next turn is
 * handed for the same revision. So both may upload; which one becomes the
 * session's truth is decided by the fenced pointer CAS, not by who wrote the
 * object first.
 */
export function manifestRefFor(
  sessionId: string,
  revision: number,
  attemptId: string,
  publishId: string,
): string {
  // Zero-padded so a prefix listing of a session's checkpoints is ordered.
  const padded = String(revision).padStart(10, "0");
  return `${sessionObjectPrefix(sessionId)}checkpoints/${padded}/${attemptId}/${publishId}/manifest.json`;
}

/** What `requestCheckpoint` mints; finalize accepts nothing else in its place. */
const PUBLISH_ID = /^[0-9a-f]{32}$/;

function newPublishId(): string {
  return randomUUID().replaceAll("-", "");
}

type CommittedReads = {
  pointer(): Promise<CheckpointPointer | null>;
  manifest(
    checkpoint: CheckpointPointer,
  ): Promise<CheckpointManifest | undefined>;
};

/**
 * One `protectedCommits` call's object reads, shared by the revisions it
 * judges (`withSharedReads`).
 */
type SharedReads = {
  /**
   * The call's one read of `link`: a file of exactly its bytes and digest,
   * or why it is not. Undefined once the call's spool holds a bundle
   * ceiling's worth, for the chain to read itself.
   */
  bundle(link: ObjectRef): Promise<SharedBundle | undefined>;
  digest(
    key: string,
    version: string | undefined,
    limit: number,
  ): ReturnType<typeof digestObject>;
  head(
    key: string,
    version: string | undefined,
  ): Promise<ObjectHead | undefined>;
  /**
   * The call's one read of a manifest version, stopped past `limit` bytes:
   * a revision judged and the pointer `verifiedRefs` reads are often the
   * same, and the read itself says what a HEAD would about its size.
   */
  manifest(
    key: string,
    version: string | undefined,
    limit: number,
  ): Promise<Uint8Array | "over" | undefined>;
  /** Every version the call took on the held pointer's word, without a HEAD. */
  heldSkipped: Set<string>;
};

type SharedBundle =
  | { path: string }
  | { problem: Problem }
  | { error: unknown };

/**
 * `protectedCommits` only: what the store remembers of one checkpoint's
 * bundle verification, and how to remember a new pass.
 */
type RememberedVerdict = {
  /** The key recorded for the checkpoint's revision, when one is. */
  key: string | undefined;
  /**
   * Before the bundles are read to be verified: the state of the checkpoint
   * rows the pass will depend on. Undefined when the pass could be tied to
   * no checkpoint and so is not to be recorded.
   */
  begin(
    workspace: CheckpointManifest["workspace"],
  ): Promise<{ basis: string; prerequisiteRevisions: number[] } | undefined>;
  record(
    key: string,
    begun: { basis: string; prerequisiteRevisions: number[] },
  ): Promise<void>;
  /** The verifier's version, which every key names. */
  version: string;
};

/**
 * Names one passing bundle verification by everything it depended on: the
 * verifier's version, the digest of every bundle in the chain in order (the
 * earlier checkpoints' bundles this one builds on, then its own), and the
 * commit and source branches asked of them. Change any one and it is another
 * verification.
 *
 * The digests are the ones the manifest names, and a manifest is the
 * worker's. They stand for the stored bytes only because the control plane
 * holds the bytes to them on both sides: a pass is recorded after it read
 * every link and hashed it to its digest, and reused only after the store's
 * own checksum, or another read, says each link still is (`unchanged`).
 */
export function bundleVerdictKey(
  verifierVersion: string,
  workspace: CheckpointManifest["workspace"],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        1,
        verifierVersion,
        chainOf(workspace).map((link) => link.sha256),
        workspace.gitCommit,
        (workspace.sources ?? []).map((source) => [source.name, source.commit]),
      ]),
    )
    .digest("hex");
}

type VerifiedRefs = {
  objects: ReadonlySet<string>;
};

/**
 * Turns an uploaded manifest into the session's durable restore point, and
 * reads it back as a restore plan.
 *
 * The service never trusts the pointer or the object store on its own. A
 * pointer names a manifest, the manifest's bytes must hash to what the pointer
 * claims, and the manifest names the exact objects to restore. Anything that
 * does not line up is refused, because the alternative — resuming from the
 * latest mirror suffix or the branch head — silently produces a session that
 * never existed.
 */
export function createCheckpointService(deps: CheckpointServiceDependencies) {
  const { codecs, objects, store } = deps;
  const maxBundleBytes =
    deps.maxWorkspaceBundleBytes ?? DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES;
  const bundles = deps.workspaceBundles ?? rejectUnverifiedWorkspaceBundles;
  const maxManifestBytes = deps.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
  const maxManifestObjects =
    deps.maxManifestObjects ?? DEFAULT_MAX_MANIFEST_OBJECTS;
  const transcriptLimits = deps.transcriptLimits ?? TRANSCRIPT_LIMITS;
  const bundleGate = createGate(
    deps.maxConcurrentBundleVerifications ??
      DEFAULT_MAX_CONCURRENT_BUNDLE_VERIFICATIONS,
  );
  const maxRestoreFallbacks =
    deps.maxRestoreFallbacks ?? DEFAULT_MAX_RESTORE_FALLBACKS;
  const spoolRoot = deps.bundleSpoolRoot ?? tmpdir();
  const cooling = createCooldown(
    deps.bundleRetryCooldownMs ?? DEFAULT_BUNDLE_RETRY_COOLDOWN_MS,
    deps.clock ?? Date.now,
  );
  if (
    !Number.isInteger(maxRestoreFallbacks) ||
    maxRestoreFallbacks < 0 ||
    maxRestoreFallbacks > MAX_RESTORE_FALLBACKS_CEILING
  ) {
    throw new Error(
      `maxRestoreFallbacks must be an integer from 0 to ${MAX_RESTORE_FALLBACKS_CEILING}: ${maxRestoreFallbacks}`,
    );
  }
  const protection = deps.objectProtection ?? "locked";
  if (protection === "locked" && objects.hold === undefined) {
    throw new Error(
      'objectProtection "locked" needs an object store that can hold versions; pass "unversioned" for one without versions or Object Lock',
    );
  }
  // What a version the manifest or the pointer names is worth here: the one
  // to read in `locked`, and nothing in `unversioned`, which reads by key.
  const pinnedVersion = (version: string | null | undefined) =>
    protection === "locked" ? (version ?? undefined) : undefined;
  const publishId = deps.newPublishId ?? newPublishId;

  /**
   * `validateManifest`, plus whether a refusal means the checkpoint is
   * damaged: an object it names is gone, or is no longer the bytes it named.
   * Only damage lets a restore fall back to an earlier revision. Anything
   * else — a limit lowered since, a codec or verifier that changed, a
   * version this deployment now requires — would refuse the earlier
   * revisions for the same reason, or pass them only because they are
   * smaller, and a restore must not trade a session's newest state for a
   * configuration change.
   */
  async function judgeManifest(input: {
    checkpoint: CheckpointRef;
    /**
     * Finalize only: the manifest may name objects in no checkpoint
     * directory but its own publish's (`badArtifact`). A restore does not
     * ask, so a checkpoint committed before the rule still restores.
     */
    confined?: boolean;
    /**
     * Finalize only: the bundles the checkpoint the candidate builds on
     * carries (`chainOf`), which a candidate's `baseBundles` must be exactly;
     * undefined when that checkpoint could not be read.
     */
    builtOn?: readonly ObjectRef[];
    /**
     * Collects every version this validation read, with whether a legal
     * hold already covers it. Finalize holds the rest; restore passes none.
     */
    pinned?: PinnedVersions;
    sessionId: string;
    /**
     * Versions a previous commit already read and hashed. A version never
     * changes, so re-hashing it would only re-download inherited data; being
     * listed here is what permits that prior publish's ref here.
     */
    verified?: VerifiedRefs;
    /**
     * Finalize only: `verified` also speaks for those versions still being
     * stored and held (`verifiedRefs`), so they are skipped without a
     * request. A restore passes none and HEADs them all: it is where a
     * version that went anyway is caught.
     */
    held?: boolean;
    /** `protectedCommits` only: reads shared with the other revisions it judges. */
    shared?: SharedReads;
    /** `protectedCommits` only: the checkpoint's remembered bundle pass. */
    remembered?: RememberedVerdict;
  }): Promise<Judgement> {
    const { checkpoint, sessionId } = input;
    const version = pinnedVersion(checkpoint.manifest_version);
    if (protection === "locked" && version === undefined) {
      return {
        status: "rejected",
        reason: `manifest ${checkpoint.manifest_ref} is not named by version, and this deployment pins every checkpoint object by version`,
      };
    }
    const missing = damaged(
      `manifest object is missing: ${checkpoint.manifest_ref}${versionSuffix(version)}`,
    );
    const tooLarge = (bytes: number): ManifestVerdict => ({
      status: "rejected",
      reason: `manifest is ${bytes} bytes, over the ${maxManifestBytes}-byte limit`,
    });
    let size: ObjectHead | undefined;
    let bytes: Uint8Array | undefined;
    if (input.shared !== undefined && input.pinned === undefined) {
      // Nothing to hold, so the size is all a HEAD would say, and the
      // bounded read says it without the round trip.
      const read = await input.shared.manifest(
        checkpoint.manifest_ref,
        version,
        maxManifestBytes,
      );
      if (read === undefined) return missing;
      if (read === "over") {
        return {
          status: "rejected",
          reason: `manifest delivered more than the ${maxManifestBytes}-byte limit`,
        };
      }
      bytes = read;
    } else {
      size = await objects.head(checkpoint.manifest_ref, version);
      if (size === undefined) return missing;
      if (size.bytes > maxManifestBytes) return tooLarge(size.bytes);
      bytes = await objects.get(checkpoint.manifest_ref, version);
      if (bytes === undefined) return missing;
      // Replaced between the two reads: judge what actually arrived.
      if (bytes.byteLength > maxManifestBytes) {
        return tooLarge(bytes.byteLength);
      }
    }
    const digest = sha256(bytes);
    if (digest !== checkpoint.manifest_sha256) {
      return damaged(`manifest digest mismatch: stored ${digest}`);
    }
    const engine = engineOf(bytes);
    const codec = engine === undefined ? undefined : own(codecs, engine);
    if (codec === undefined) {
      return {
        status: "rejected",
        reason: `no codec for checkpoint engine: ${engine ?? "<unreadable>"}`,
      };
    }
    let manifest: CheckpointManifest;
    try {
      manifest = codec.decode(bytes);
    } catch (error) {
      return { status: "rejected", reason: (error as Error).message };
    }
    if (protection === "unversioned") manifest = withoutVersions(manifest);
    if (manifest.sessionId !== sessionId) {
      return {
        status: "rejected",
        reason: `manifest belongs to session ${manifest.sessionId}`,
      };
    }
    if (manifest.revision !== checkpoint.revision) {
      return {
        status: "rejected",
        reason: `manifest is revision ${manifest.revision}, not ${checkpoint.revision}`,
      };
    }
    const runtimeFault = runtimeProblem(manifest.runtime, codec.engine);
    if (runtimeFault !== undefined) return rejected(runtimeFault);
    if (input.confined === true) {
      const unbuilt = unbuiltChain(manifest, input.builtOn);
      if (unbuilt !== undefined) return rejected(unbuilt);
      const over = await workspaceOverLimit(manifest);
      if (over !== undefined) return rejected(over);
    }
    const bad = await badArtifact(
      manifest,
      sessionId,
      checkpoint.manifest_ref,
      input.verified,
      input.pinned,
      input.confined === true,
      input.held === true,
      input.shared,
      input.remembered,
    );
    if (bad !== undefined) {
      if (bad.damaged) return damaged(bad.reason);
      return bad.limit === undefined
        ? rejected(bad.reason)
        : { limit: bad.limit, reason: bad.reason, status: "rejected" };
    }
    if (version !== undefined && size !== undefined) {
      input.pinned?.note(checkpoint.manifest_ref, version, size);
    }
    return { status: "verified", manifest };
  }

  async function workspaceOverLimit(
    manifest: CheckpointManifest,
  ): Promise<string | undefined> {
    const limit = await readSetting(
      deps.maxCheckpointWorkspaceBytes ??
        CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
    );
    const pinned = checkpointWorkspaceBytes(manifest.workspace);
    return pinned > limit
      ? `the checkpoint pins ${pinned} bytes of the workspace, over the ${limit} one checkpoint may`
      : undefined;
  }

  async function validateManifest(
    input: Parameters<typeof judgeManifest>[0],
  ): Promise<ManifestVerdict> {
    const verdict = await judgeManifest(input);
    if (verdict.status !== "rejected") return verdict;
    return "limit" in verdict && verdict.limit !== undefined
      ? { limit: verdict.limit, reason: verdict.reason, status: "rejected" }
      : rejected(verdict.reason);
  }

  /**
   * A manifest that parses is not yet a restorable checkpoint, and the pointer
   * must never advance to one that is not. Four things are checked, in the
   * order that fails cheapest first.
   *
   * *Namespace.* Object keys come from the worker. One that names another
   * session's object would put that transcript into this session's restore
   * plan, so anything outside the session's own prefix is refused before it is
   * ever fetched.
   *
   * *Presence and size.* A partial upload or a lifecycle deletion leaves the
   * manifest naming objects that are not there.
   *
   * *Digest.* A same-length overwrite passes a size check and then fails at
   * restore — by which point the pointer has already superseded the last
   * healthy checkpoint and the session is unresumable. Hashing here is what
   * makes "committed" mean "restorable". Parts already hashed under the
   * previous pointer are not hashed again, because parts are write-once:
   * without that, every checkpoint would re-download the whole transcript.
   * With `held` they are not even HEADed, or finalize would still cost a
   * request per part the session ever wrote.
   *
   * *The workspace commit.* Same idea one level up: an object that hashes
   * correctly is still the wrong object if it does not carry the commit the
   * manifest pins.
   */
  async function badArtifact(
    manifest: CheckpointManifest,
    sessionId: string,
    manifestRef: string,
    verified: VerifiedRefs = { objects: new Set() },
    pinned?: PinnedVersions,
    confined = false,
    held = false,
    shared?: SharedReads,
    remembered?: RememberedVerdict,
  ): Promise<Problem | undefined> {
    const reading = readGate(DIGEST_BYTES_IN_FLIGHT);
    const transcriptRefs = [
      ...manifest.transcripts.root.parts,
      ...Object.values(manifest.transcripts.subagents).flatMap(
        (revision) => revision.parts,
      ),
    ];
    const untracked = manifest.workspace.untracked;
    const outputs = storedOutputs(manifest.outputs);
    const refs: readonly ObjectRef[] = [
      ...transcriptRefs,
      ...untracked,
      ...outputs,
    ];
    const chain = chainOf(manifest.workspace);
    // Counted before any request goes out: the bundles are the rest.
    if (refs.length + chain.length > maxManifestObjects) {
      return refused(
        `manifest names ${refs.length + chain.length} objects, over the ${maxManifestObjects}-object limit`,
      );
    }
    // From the sizes the refs claim, which the reads below hold the stored
    // bytes to: a transcript over the limit is refused unread.
    const oversized = transcriptSizeProblem(
      transcriptParts(manifest.transcripts),
      transcriptLimits,
    );
    if (oversized !== undefined) {
      return { ...refused(oversized.detail), limit: oversized.reason };
    }
    const prefix = sessionObjectPrefix(sessionId);
    for (const ref of [...refs, ...chain]) {
      if (!ref.key.startsWith(prefix) || ref.key.split("/").includes("..")) {
        return refused(
          `manifest references an object outside ${prefix}: ${ref.key}`,
        );
      }
    }
    // Checkpoint directories belong to the publish that wrote them: a
    // manifest being committed may name objects in its own and in no other.
    // Garbage collection relies on it — a directory it may reclaim is never
    // one a manifest that can still commit points into
    // (checkpoint-collector.ts). The bundle is held to the same directory
    // below, on every read. Its base bundles are the one exception, and only
    // as the previous checkpoint's own (`unbuiltChain`): that checkpoint is
    // the pointer while the candidate can commit, and collection keeps what
    // the pointer names.
    const publish = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
    const directories = `${prefix}checkpoints/`;
    const outsidePublish = (ref: ObjectRef) =>
      ref.key.startsWith(directories) && !ref.key.startsWith(publish);
    // An output is stored at `<publish directory>outputs/<its sha256>`, the
    // key a reader of the list may take as the digest's own name. Another
    // publish's directory only for the exact ref the pointer named, like an
    // untracked file.
    const misplaced = outputs.find(
      (ref) =>
        !ref.key.startsWith(directories) ||
        !ref.key.endsWith(`/outputs/${ref.sha256}`),
    );
    if (misplaced !== undefined) {
      return refused(
        `manifest output ${misplaced.path} is stored at ${misplaced.key}, not at a checkpoint directory's outputs/${misplaced.sha256}`,
      );
    }
    // An untracked object or an output another publish uploaded only as the
    // exact ref the pointer named, under whatever path this manifest gives
    // it: the bytes are what was verified, and the path is checked below.
    const inherited = (ref: ObjectRef) => {
      const token = refToken(ref);
      return (
        outsidePublish(ref) &&
        (token === undefined || !verified.objects.has(token))
      );
    };
    const stray = confined
      ? (transcriptRefs.find(outsidePublish) ??
        untracked.find(inherited) ??
        outputs.find(inherited))
      : undefined;
    if (stray !== undefined) {
      return refused(
        `manifest references ${stray.key}, which is not under this publish's ${publish}`,
      );
    }
    const outputPathProblem = workspacePathsProblem(
      (manifest.outputs ?? []).map((output) => output.path),
    );
    if (outputPathProblem !== undefined) {
      return refused(`manifest lists outputs unsafely: ${outputPathProblem}`);
    }
    const outsideOut = (manifest.outputs ?? []).find(
      (output) => !output.path.startsWith("out/"),
    );
    if (outsideOut !== undefined) {
      return refused(`manifest lists output ${outsideOut.path} outside out/`);
    }
    // The key says where the object is stored; `path` says where restoring
    // writes it. A safe key with a climbing path lands outside the workspace,
    // so both are checked, and here rather than in whatever later unpacks it.
    // This is the text half; the restorer's writer refuses what only the disk
    // can show, like a checked-out symlink on the way (workspace-restore.ts).
    // Before any request: a ref without a version can only be read as "the
    // key's current object", which is exactly what this mode exists to stop
    // trusting.
    if (protection === "locked") {
      const loose = [...refs, ...chain].find(
        (ref) => ref.version === undefined,
      );
      if (loose !== undefined) {
        return refused(
          `manifest names ${loose.key} without a version, and this deployment pins every checkpoint object by version`,
        );
      }
    }
    const files = untrackedFiles(manifest.workspace.untracked);
    if ("problem" in files) {
      return refused(
        `manifest restores untracked files unsafely: ${files.problem}`,
      );
    }
    const pathProblem = workspacePathsProblem(
      files.files.map((file) => file.path),
    );
    if (pathProblem !== undefined) {
      return refused(
        `manifest restores untracked files unsafely: ${pathProblem}`,
      );
    }
    // Bounded, because with eager mirroring a long session accumulates
    // thousands of parts and firing a request per part at once turns a valid
    // checkpoint into a throttled one.
    const problems = await inBatches(refs, 32, async (ref) => {
      const token = refToken(ref);
      const known = token !== undefined && verified.objects.has(token);
      if (known && held) {
        shared?.heldSkipped.add(token);
        return undefined;
      }
      const head = await (shared?.head(ref.key, ref.version) ??
        objects.head(ref.key, ref.version));
      if (head === undefined) {
        return broken(
          `manifest references a missing object: ${ref.key}${versionSuffix(ref.version)}`,
        );
      }
      if (head.bytes !== ref.bytes) {
        return broken(
          `manifest object ${ref.key} is ${head.bytes} bytes, not ${ref.bytes}`,
        );
      }
      if (ref.version !== undefined) pinned?.note(ref.key, ref.version, head);
      if (known) return undefined;
      const body = await reading(
        ref.bytes,
        () =>
          shared?.digest(ref.key, ref.version, ref.bytes) ??
          digestObject(objects, ref.key, ref.version, ref.bytes),
      );
      if (body === undefined) {
        return broken(
          `manifest references a missing object: ${ref.key}${versionSuffix(ref.version)}`,
        );
      }
      if (body.status === "over") {
        return broken(
          `manifest object ${ref.key} delivered more than the ${ref.bytes} bytes it was stored with`,
        );
      }
      if (body.sha256 !== ref.sha256) {
        return broken(
          `manifest object ${ref.key} hashes to ${body.sha256}, not ${ref.sha256}`,
        );
      }
      return undefined;
    });
    const bad = problems.find((problem) => problem !== undefined);
    return (
      bad ??
      (await badWorkspaceBundle(
        manifest.workspace,
        manifestRef,
        pinned,
        shared,
        remembered,
      ))
    );
  }

  /**
   * The workspace half of "committed means restorable".
   *
   * `gitCommit` on its own is 40 hex characters and nothing more. A worker
   * that names a commit it never pushed, or transposes two of them, would
   * otherwise produce a manifest that validates, a pointer that advances past
   * the last healthy checkpoint, and a restore that dies at `git checkout`. So
   * the commit's objects travel with the checkpoint, and the bundle carrying
   * them is read here — presence, size and digest like any other object, and
   * then the one question a digest cannot answer: does this bundle actually
   * offer that commit, on its own, to a workspace that starts empty?
   *
   * It is read whole every time rather than skipped via the verified set,
   * because what is being checked is not the object's integrity but its
   * relationship to *this* manifest's commit, and that changes with every
   * revision even when the bytes do not. So are the bundles it builds on
   * the chain as a whole is held to one bundle's size, so
   * verifying it costs no more than verifying a bundle that stands alone.
   *
   * `protectedCommits` asks the same question of the same checkpoints every
   * turn, so there a pass is remembered (`remembered`): git is not asked
   * again while the verifier, the commit and every bundle of the chain are
   * what they were. The bundles are still checked each time, and everything
   * else about the checkpoint is judged as before. A failure is never
   * remembered.
   */
  async function badWorkspaceBundle(
    workspace: CheckpointManifest["workspace"],
    manifestRef: string,
    pinned?: PinnedVersions,
    shared?: SharedReads,
    remembered?: RememberedVerdict,
  ): Promise<Problem | undefined> {
    const key =
      remembered === undefined
        ? undefined
        : bundleVerdictKey(remembered.version, workspace);
    const passed = remembered !== undefined && remembered.key === key;
    // Before a bundle is asked about: a pass is kept only if the checkpoints
    // it stands on are, when it is recorded, as they were when it began.
    const begun = passed ? undefined : await remembered?.begin(workspace);
    const present = await bundlePresent(workspace, manifestRef, shared);
    if ("reason" in present) return present;
    if (passed) return unchanged(workspace, present.heads, shared);
    // After the HEAD, so a bundle gone since is still damage a restore can
    // fall back from; before the gate and the download, which a bundle
    // cooling down costs nothing of. Again once a slot is free, since the
    // same bundle may have failed while this one waited for it.
    const coolingDown = () => {
      const cooled = cooling.pending(bundleCooldownKey(workspace));
      if (cooled !== undefined) throw cooled;
    };
    coolingDown();
    // Everything that needs the object itself runs under the gate; the
    // cheap refusals above it must not queue behind a gigabyte being hashed.
    const problem = await bundleGate(() => {
      coolingDown();
      return readAndVerifyBundle(workspace, present.heads, pinned, shared);
    });
    // Only here: git passed, on bundles this process read and hashed.
    if (problem === undefined && key !== undefined && begun !== undefined) {
      await remembered?.record(key, begun);
    }
    return problem;
  }

  /**
   * Whether every bundle of a chain with a remembered pass is still the
   * bytes that passed, which is all that pass was about. The store's own
   * checksum answers when it keeps one (`ObjectHead.sha256`); a link without
   * one is read and hashed again. Neither starts git or spools a file, so
   * this runs outside the verification gate. What differs is damage, as it
   * is when found by a full verification, and is not read again to pass.
   */
  async function unchanged(
    workspace: CheckpointManifest["workspace"],
    heads: readonly ObjectHead[],
    shared?: SharedReads,
  ): Promise<Problem | undefined> {
    const chain = chainOf(workspace);
    const problems = await inBatches(
      chain.map((link, index) => ({ link, stored: heads[index]?.sha256 })),
      32,
      async ({ link, stored }) => {
        let digest = stored;
        if (digest === undefined) {
          const body = await (shared?.digest(
            link.key,
            link.version,
            link.bytes,
          ) ?? digestObject(objects, link.key, link.version, link.bytes));
          if (body === undefined) {
            return broken(
              `manifest references a missing workspace bundle: ${link.key}${versionSuffix(link.version)}`,
            );
          }
          if (body.status === "over") {
            return broken(
              `workspace bundle ${link.key} delivered more than the ${link.bytes} bytes it was stored with`,
            );
          }
          digest = body.sha256;
        }
        return digest === link.sha256
          ? undefined
          : broken(
              `workspace bundle ${link.key} hashes to ${digest}, not ${link.sha256}`,
            );
      },
    );
    return problems.find((problem) => problem !== undefined);
  }

  /**
   * What `protectedCommits` remembers of these checkpoints' bundle
   * verifications, or undefined when the store or the verifier cannot
   * remember: then every bundle is verified in full, as before.
   */
  async function rememberedVerdicts(
    sessionId: string,
    checkpoints: readonly CheckpointPointer[],
  ): Promise<
    ((checkpoint: CheckpointPointer) => RememberedVerdict) | undefined
  > {
    const { bundleVerdictBasis, recordBundleVerdict } = store;
    if (
      store.listBundleVerdicts === undefined ||
      bundleVerdictBasis === undefined ||
      recordBundleVerdict === undefined ||
      bundles.version === undefined
    ) {
      return undefined;
    }
    const version = await bundles.version();
    const keys = new Map(
      (
        await store.listBundleVerdicts(
          sessionId,
          checkpoints.map((checkpoint) => checkpoint.revision),
        )
      ).map((verdict) => [verdict.revision, verdict.key]),
    );
    return (checkpoint) => ({
      key: keys.get(checkpoint.revision),
      async begin(workspace) {
        // A base stored outside a checkpoint directory ties the pass to no
        // checkpoint whose removal would withdraw it, so it is not kept.
        const prerequisiteRevisions = prerequisitesOf(sessionId, workspace);
        if (prerequisiteRevisions === undefined) return undefined;
        const basis = await bundleVerdictBasis.call(store, {
          prerequisiteRevisions,
          revision: checkpoint.revision,
          sessionId,
        });
        return { basis, prerequisiteRevisions };
      },
      async record(key, { basis, prerequisiteRevisions }) {
        await recordBundleVerdict.call(store, {
          basis,
          key,
          manifestSha256: checkpoint.manifestSha256,
          prerequisiteRevisions,
          revision: checkpoint.revision,
          sessionId,
        });
      },
      version,
    });
  }

  /**
   * The revisions whose publish directories hold the bundles a chain builds
   * on (`manifestRefFor`'s layout), or undefined when one is stored anywhere
   * else.
   */
  function prerequisitesOf(
    sessionId: string,
    workspace: CheckpointManifest["workspace"],
  ): number[] | undefined {
    const directories = `${sessionObjectPrefix(sessionId)}checkpoints/`;
    const revisions = new Set<number>();
    for (const link of workspace.baseBundles ?? []) {
      const match = link.key.startsWith(directories)
        ? /^(\d{10})\//.exec(link.key.slice(directories.length))
        : null;
      if (match === null) return undefined;
      revisions.add(Number(match[1]));
    }
    return [...revisions];
  }

  // Where each bundle of the chain is stored, in order, and the commit too:
  // the same bytes asked for another commit is other work.
  function bundleCooldownKey(
    workspace: CheckpointManifest["workspace"],
  ): string {
    return JSON.stringify([
      bundles.policy ?? null,
      chainOf(workspace).map((link) => [
        link.key,
        link.version ?? null,
        link.sha256,
      ]),
      workspace.gitCommit,
    ]);
  }

  /**
   * Everything about the bundles a HEAD settles, before a body is read; the
   * heads in chain order.
   */
  async function bundlePresent(
    workspace: CheckpointManifest["workspace"],
    manifestRef: string,
    shared?: SharedReads,
  ): Promise<Problem | { heads: ObjectHead[] }> {
    const { bundle } = workspace;
    const chain = chainOf(workspace);
    // One attempt's directory holds one attempt's objects. A bundle at a key
    // the session reuses across revisions is either overwritten — so the
    // committed checkpoint stops describing what is stored — or refused by
    // create-only forever after the first one. Pinning it beside the manifest
    // that names it gives every revision its own write-once key, and gives a
    // worker from a dead epoch nothing of the live one to clobber.
    const attempt = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
    if (attempt.length === 0 || !bundle.key.startsWith(attempt)) {
      return refused(
        `workspace bundle ${bundle.key} is not under this attempt's ${attempt}`,
      );
    }
    if (chain.length > MAX_WORKSPACE_BUNDLE_CHAIN) {
      return refused(
        `workspace bundle ${bundle.key} builds on ${chain.length - 1} bundles, over the ${MAX_WORKSPACE_BUNDLE_CHAIN - 1} the control plane will verify`,
      );
    }
    // Both figures, and before the body: the manifest's is the worker's
    // claim and the store's is the truth, and either one over the ceiling
    // means this object is never pulled into the process at all.
    const tooBig = (found: number) =>
      refused(
        chain.length === 1
          ? `workspace bundle ${bundle.key} is ${found} bytes, over the ${maxBundleBytes} the control plane will verify`
          : `workspace bundle ${bundle.key} and the bundles it builds on are ${found} bytes, over the ${maxBundleBytes} the control plane will verify`,
      );
    const claimed = chain.reduce((total, link) => total + link.bytes, 0);
    if (claimed > maxBundleBytes) return tooBig(claimed);
    // Together, bounded like the refs: one HEAD after another cost a round
    // trip per link the chain builds on. Judged in chain order all the same.
    // A HEAD that threw is raised only where the loop reaches its link, so
    // damage found earlier in the chain still answers first.
    const found = await inBatches(chain, 32, (link) =>
      (
        shared?.head(link.key, link.version) ??
        objects.head(link.key, link.version)
      ).then(
        (head) => ({ head }),
        (error: unknown) => ({ error }),
      ),
    );
    const heads: ObjectHead[] = [];
    for (const [index, link] of chain.entries()) {
      const answer = found[index] as (typeof found)[number];
      if ("error" in answer) throw answer.error;
      const { head } = answer;
      if (head === undefined) {
        return broken(
          `manifest references a missing workspace bundle: ${link.key}${versionSuffix(link.version)}`,
        );
      }
      if (head.bytes > maxBundleBytes) return tooBig(head.bytes);
      if (head.bytes !== link.bytes) {
        return broken(
          `workspace bundle ${link.key} is ${head.bytes} bytes, not ${link.bytes}`,
        );
      }
      heads.push(head);
    }
    return { heads };
  }

  async function readAndVerifyBundle(
    workspace: CheckpointManifest["workspace"],
    heads: readonly ObjectHead[],
    pinned?: PinnedVersions,
    shared?: SharedReads,
  ): Promise<Problem | undefined> {
    const { bundle, gitCommit } = workspace;
    const chain = chainOf(workspace);
    // Each bundle is read exactly once, by this loop, which both hashes it
    // and spools it to a file of its own; the verifier gets the files, and
    // only after the digests proved they are the objects the manifest names.
    // A tee would let a slow second reader make the stream buffer for it, and
    // would show the verifier bytes nobody had checked yet.
    // With `shared`, each link is read once per call. A read that was
    // exactly the link stands for this chain's too, whose room is at least
    // the link's bytes; one that was not fails this chain as it came, and
    // is never read again to pass.
    let spool: string | undefined;
    const readLink = async (
      index: number,
      link: ObjectRef,
      left: number,
    ): Promise<
      | { problem: Problem }
      | { body: Awaited<ReturnType<typeof digestObject>>; path: string }
    > => {
      const kept = await shared?.bundle(link);
      if (kept !== undefined) {
        if ("error" in kept) throw kept.error;
        if ("problem" in kept) return kept;
        return {
          body: { bytes: link.bytes, sha256: link.sha256, status: "read" },
          path: kept.path,
        };
      }
      spool ??= await mkdtemp(join(spoolRoot, "bundle-spool-"));
      const path = join(spool, `workspace-${index}.bundle`);
      const file = await open(path, "wx", 0o600);
      try {
        const body = await digestObject(
          objects,
          link.key,
          link.version,
          left,
          (chunk) => writeFully(file, chunk),
        );
        return { body, path };
      } finally {
        await file.close();
      }
    };
    try {
      const files: WorkspaceBundleFile[] = [];
      let left = maxBundleBytes;
      for (const [index, link] of chain.entries()) {
        const read = await readLink(index, link, left);
        if ("problem" in read) return read.problem;
        const { body, path } = read;
        if (body === undefined) {
          return broken(
            `manifest references a missing workspace bundle: ${link.key}${versionSuffix(link.version)}`,
          );
        }
        // A store that answered a smaller HEAD than it then served is the one
        // case the checks above cannot bound; the read stopped at the ceiling.
        if (body.status === "over") {
          return refused(
            `workspace bundle ${link.key} delivered more than the ${maxBundleBytes} bytes the control plane will verify`,
          );
        }
        if (body.sha256 !== link.sha256) {
          return broken(
            `workspace bundle ${link.key} hashes to ${body.sha256}, not ${link.sha256}`,
          );
        }
        left -= body.bytes;
        files.push({ bytes: body.bytes, key: link.key, path });
      }
      const tip = files[files.length - 1] as WorkspaceBundleFile;
      let verdict: Awaited<ReturnType<typeof bundles.verify>>;
      try {
        verdict = await bundles.verify({
          ...(files.length > 1 ? { bases: files.slice(0, -1) } : {}),
          bytes: tip.bytes,
          commit: gitCommit,
          key: tip.key,
          path: tip.path,
          ...(workspace.sources === undefined
            ? {}
            : { sources: workspace.sources }),
        });
      } catch (error) {
        // Only the verifier's own throws: a store that failed the read above
        // says nothing about this bundle.
        cooling.start(bundleCooldownKey(workspace), bundle.key, error);
        throw error;
      }
      if (verdict.status !== "restorable") {
        // The bytes are the ones committed, so it is the verifier that changed.
        return refused(
          `workspace bundle ${bundle.key} cannot restore ${gitCommit}: ${verdict.reason}`,
        );
      }
    } finally {
      if (spool !== undefined) {
        await rm(spool, { force: true, recursive: true });
      }
    }
    for (const [index, link] of chain.entries()) {
      const head = heads[index];
      if (link.version !== undefined && head !== undefined) {
        pinned?.note(link.key, link.version, head);
      }
    }
    return undefined;
  }

  /**
   * Reads shared by the revisions one `protectedCommits` call judges: a
   * version reads the same within the call, and a long session's checkpoints
   * name mostly the same transcript parts and bundle links. No read outlives
   * the call: the next one reads everything again, and takes from an earlier
   * call only git's verdict on bundles it finds unchanged
   * (`rememberedVerdicts`).
   */
  async function withSharedReads<T>(
    work: (shared: SharedReads) => Promise<T>,
  ): Promise<T> {
    const id = (key: string, version: string | undefined) =>
      JSON.stringify([key, version ?? null]);
    const heads = new Map<string, Promise<ObjectHead | undefined>>();
    const digests = new Map<string, ReturnType<typeof digestObject>>();
    const manifests = new Map<
      string,
      Promise<Uint8Array | "over" | undefined>
    >();
    const bundleFiles = new Map<string, Promise<SharedBundle>>();
    let spool: Promise<string> | undefined;
    // Files stay until the call ends, so they are held to one bundle
    // ceiling, what a single chain may take; a link past it is read the
    // way a call of its own reads it, into a spool removed after its chain.
    let spooledBytes = 0;
    const shared: SharedReads = {
      heldSkipped: new Set(),
      head(key, version) {
        const at = id(key, version);
        let read = heads.get(at);
        if (read === undefined) {
          read = objects.head(key, version);
          heads.set(at, read);
        }
        return read;
      },
      manifest(key, version, limit) {
        const at = JSON.stringify([key, version ?? null, limit]);
        let read = manifests.get(at);
        if (read === undefined) {
          read = readBounded(objects, key, version, limit);
          manifests.set(at, read);
        }
        return read;
      },
      digest(key, version, limit) {
        const at = JSON.stringify([key, version ?? null, limit]);
        let read = digests.get(at);
        if (read === undefined) {
          read = digestObject(objects, key, version, limit);
          digests.set(at, read);
        }
        return read;
      },
      bundle(link) {
        const at = JSON.stringify([
          link.key,
          link.version ?? null,
          link.bytes,
          link.sha256,
        ]);
        let read = bundleFiles.get(at);
        if (read === undefined) {
          if (spooledBytes + link.bytes > maxBundleBytes) {
            return Promise.resolve(undefined);
          }
          spooledBytes += link.bytes;
          const index = bundleFiles.size;
          // Stops past the claimed size, so the files stay in budget.
          read = (async (): Promise<SharedBundle> => {
            spool ??= mkdtemp(join(spoolRoot, "bundle-shared-"));
            const path = join(await spool, `workspace-${index}.bundle`);
            const file = await open(path, "wx", 0o600);
            try {
              const body = await digestObject(
                objects,
                link.key,
                link.version,
                link.bytes,
                (chunk) => writeFully(file, chunk),
              );
              if (body === undefined) {
                return {
                  problem: broken(
                    `manifest references a missing workspace bundle: ${link.key}${versionSuffix(link.version)}`,
                  ),
                };
              }
              if (body.status === "over") {
                return {
                  problem: broken(
                    `workspace bundle ${link.key} delivered more than the ${link.bytes} bytes it was stored with`,
                  ),
                };
              }
              if (body.sha256 !== link.sha256) {
                return {
                  problem: broken(
                    `workspace bundle ${link.key} hashes to ${body.sha256}, not ${link.sha256}`,
                  ),
                };
              }
              return { path };
            } finally {
              await file.close();
            }
          })().catch((error: unknown) => ({ error }));
          bundleFiles.set(at, read);
        }
        return read;
      },
    };
    try {
      return await work(shared);
    } finally {
      await Promise.allSettled([...bundleFiles.values()]);
      const directory = await spool?.catch(() => undefined);
      if (directory !== undefined) {
        await rm(directory, { force: true, recursive: true });
      }
    }
  }

  /**
   * What the currently committed checkpoint already proved. A pointer that
   * cannot be read yields nothing, which only costs a re-hash.
   *
   * In `locked` only a pointer recorded with `versionsHeld` vouches for the
   * versions it names. One committed under `unversioned` recorded whatever
   * version the worker reported, and nothing ever read those; trusting them
   * would let a same-length stranger through. The hold state cannot stand in
   * for the record: any later candidate may name an old manifest as one of
   * its own objects and get it held without ever committing.
   *
   * An untracked object or an output it names may be inherited by the next
   * manifest under any path, as content stored once: the path and the
   * executable bit are the new manifest's own and are checked as such.
   *
   * Such a pointer also vouches that those versions are still stored and
   * held, which is what lets finalize skip them without a request
   * (`held`). Its finalize held every one before it committed (`holdAll`),
   * and nothing releases a version the live pointer names: garbage
   * collection keeps every version the pointer and its fallback window
   * name, transcript parts included (checkpoint-collector.ts,
   * ). The pointer read here is still the pointer
   * when the finalize commits: finalize passes the revision just below its
   * candidate as `parent`, the commit takes the candidate only as the next
   * revision, and the pointer advances one revision at a time, so a pointer
   * that moved in between leaves the candidate not next. A version released
   * or destroyed by hand anyway is caught by the next restore, which HEADs
   * every version of the pointer's checkpoint.
   */
  async function verifiedRefs(
    sessionId: string,
    parent?: number,
    reads = committedReads(sessionId),
  ): Promise<VerifiedRefs> {
    const objects = new Set<string>();
    try {
      const pointer = await reads.pointer();
      if (pointer === null) return { objects };
      if (parent !== undefined && pointer.revision !== parent) {
        return { objects };
      }
      if (protection === "locked" && pointer.versionsHeld !== true) {
        return { objects };
      }
      const manifest = await reads.manifest(pointer);
      if (manifest === undefined) return { objects };
      for (const ref of [
        ...manifest.transcripts.root.parts,
        ...Object.values(manifest.transcripts.subagents).flatMap(
          (revision) => revision.parts,
        ),
      ]) {
        const token = refToken(ref);
        if (token !== undefined) objects.add(token);
      }
      for (const ref of [
        ...manifest.workspace.untracked,
        ...storedOutputs(manifest.outputs),
      ]) {
        const token = refToken(ref);
        if (token !== undefined) objects.add(token);
      }
    } catch {
      return { objects: new Set() };
    }
    return { objects };
  }

  /**
   * The finalize-side check: the manifest the caller offers must be at a key
   * this session, revision and attempt could have been handed, and it must
   * validate. The caller supplies both the fence and the manifest reference,
   * and nothing else ties them together: a confused worker could hand over
   * the fence it holds and some other attempt's manifest, which would promote
   * exactly the orphan that per-attempt keys exist to isolate.
   *
   * Which publish id the key carries is not checked against anything the
   * server remembers — it remembers none. Any key of exactly the shape
   * `requestCheckpoint` mints under this attempt's directory is one only this
   * attempt could have written, which is the property that matters.
   */
  async function verifyAttemptManifest(input: {
    checkpoint: CheckpointRef;
    fence: CheckpointFence;
  }): Promise<ManifestVerdict> {
    const sessionId = input.fence.sessionId;
    const ref = input.checkpoint.manifest_ref;
    const shape = manifestRefFor(
      sessionId,
      input.checkpoint.revision,
      input.fence.attemptId,
      "<publish>",
    );
    const [directory, file] = shape.split("<publish>") as [string, string];
    const minted =
      ref.startsWith(directory) &&
      ref.endsWith(file) &&
      PUBLISH_ID.test(ref.slice(directory.length, ref.length - file.length));
    if (!minted) {
      return {
        status: "rejected",
        reason: `manifest ${ref} is not a key this attempt was handed under ${directory}`,
      };
    }
    const pinned = pinnedVersions();
    const reads = committedReads(sessionId);
    const builtOn = await committedChain(input.checkpoint.revision - 1, reads);
    const verdict = await validateManifest({
      ...(builtOn === undefined ? {} : { builtOn }),
      checkpoint: input.checkpoint,
      confined: true,
      held: protection === "locked",
      pinned,
      sessionId,
      verified: await verifiedRefs(
        sessionId,
        input.checkpoint.revision - 1,
        reads,
      ),
    });
    if (verdict.status === "verified" && protection === "locked") {
      const stray = await strayTranscriptPart(
        verdict.manifest,
        input.fence,
        input.checkpoint.revision,
        reads,
      );
      if (stray !== undefined) return { status: "rejected", reason: stray };
      await holdAll(pinned.unheld());
      return { ...verdict, versionsHeld: true };
    }
    return verdict;
  }

  /**
   * The bundles of the committed checkpoint at `revision` when it is the
   * pointer, which is the only checkpoint a candidate's bundle may build on;
   * undefined when it is not or cannot be read. Its manifest is the one the
   * pointer pinned by digest, so its word on which bundles those are stands;
   * their bytes are read and verified with the candidate's anyway.
   */
  async function committedChain(
    revision: number,
    reads: CommittedReads,
  ): Promise<readonly ObjectRef[] | undefined> {
    try {
      const pointer = await reads.pointer();
      if (pointer === null || pointer.revision !== revision) return undefined;
      const manifest = await reads.manifest(pointer);
      return manifest === undefined ? undefined : chainOf(manifest.workspace);
    } catch {
      return undefined;
    }
  }

  /**
   * Why `manifest`'s bundle may not build on the bundles it names: at
   * finalize, only on exactly the ones the checkpoint before it carries, so
   * the chain grows one link at a time from a checkpoint that committed.
   */
  function unbuiltChain(
    manifest: CheckpointManifest,
    builtOn: readonly ObjectRef[] | undefined,
  ): string | undefined {
    const bases = manifest.workspace.baseBundles;
    if (bases === undefined) return undefined;
    const previous = manifest.revision - 1;
    if (builtOn === undefined) {
      return `workspace bundle builds on earlier bundles, and revision ${previous} is not a committed checkpoint that can vouch for them`;
    }
    const same = (left: ObjectRef, right: ObjectRef | undefined) =>
      right !== undefined &&
      left.key === right.key &&
      left.bytes === right.bytes &&
      left.sha256 === right.sha256 &&
      (protection === "unversioned" || left.version === right.version);
    return bases.length === builtOn.length &&
      bases.every((base, index) => same(base, builtOn[index]))
      ? undefined
      : `workspace bundle builds on bundles other than revision ${previous}'s`;
  }

  /**
   * Finalize only, and only in `locked`, where garbage collection runs
   * a transcript part the finalizing attempt's generation did not
   * write must be one the checkpoint the candidate builds on names, by the
   * same version rule collection keeps it by. That checkpoint is the pointer
   * — the candidate commits only as the revision after it — or, for an
   * attempt a fallback restored, the pointer's parent; a locked restore
   * falls back no further. A worker inherits parts only from what it
   * restored, and every commit of its own carries them on, so a legitimate
   * candidate never trips this.
   *
   * This is the fence between finalize and collection. Collection takes a
   * part only when its generation is below the session's and no retained
   * checkpoint names it. A part of the attempt's own generation is out of its
   * reach while the attempt can still commit. Any other part a committable
   * candidate names is named by a checkpoint collection keeps: the pointer it
   * read, and its parent, or — for a pointer committed after that read —
   * one of those, by the same rule applied to every commit in between.
   * Without it a worker could name an old part collection had just given
   * up, have it held, see the hold released and the version deleted, and
   * still win the CAS.
   *
   * A pointer already past the candidate's parent needs no check: the CAS
   * refuses the candidate, and the pointer never moves back.
   */
  async function strayTranscriptPart(
    manifest: CheckpointManifest,
    fence: CheckpointFence,
    revision: number,
    reads: CommittedReads,
  ): Promise<string | undefined> {
    const prefix = sessionObjectPrefix(fence.sessionId);
    const foreign = transcriptParts(manifest.transcripts).filter((ref) => {
      // A key outside the mirror's generation directories is nothing
      // collection reaches, so there is no race to fence.
      const generation = transcriptGenerationOf(ref.key, prefix);
      return (
        generation !== undefined && generation !== fence.executionGeneration
      );
    });
    if (foreign.length === 0) return undefined;
    const pointer = await reads.pointer();
    if (pointer !== null && pointer.revision > revision - 1) return undefined;
    const base = keepSet();
    const outside = () => foreign.find((ref) => !base.has(ref));
    if (pointer?.revision === revision - 1) {
      const manifestOfPointer = await reads.manifest(pointer);
      if (manifestOfPointer !== undefined) {
        base.addManifest(pointer, manifestOfPointer);
      }
      const parent = parentOf(pointer);
      if (
        outside() !== undefined &&
        parent !== null &&
        maxRestoreFallbacks > 0
      ) {
        const [row] = await store.listCheckpoints(fence.sessionId, {
          belowRevision: parent + 1,
          limit: 1,
        });
        const manifestOfParent =
          row?.revision === parent ? await reads.manifest(row) : undefined;
        if (row !== undefined && manifestOfParent !== undefined) {
          base.addManifest(row, manifestOfParent);
        }
      }
    }
    const stray = outside();
    return stray === undefined
      ? undefined
      : `manifest names transcript part ${stray.key}${versionSuffix(stray.version)}, which generation ${fence.executionGeneration} did not write and the checkpoint it builds on does not name`;
  }

  /**
   * One finalize's reads of the pointer and of committed manifests, so the
   * checks that each need them (`verifiedRefs`, `strayTranscriptPart`) share
   * one request instead of repeating it on every turn. A read that failed is
   * forgotten: `verifiedRefs` shrugs a failure off, and the next check must
   * get its own try rather than the same error.
   */
  function committedReads(sessionId: string): CommittedReads {
    let pointer: Promise<CheckpointPointer | null> | undefined;
    const manifests = new Map<
      string,
      Promise<CheckpointManifest | undefined>
    >();
    return {
      pointer: () => {
        pointer ??= store.readPointer(sessionId).catch((error: unknown) => {
          pointer = undefined;
          throw error;
        });
        return pointer;
      },
      manifest: (checkpoint) => {
        const id = `${checkpoint.manifestRef}\n${checkpoint.manifestVersion ?? ""}\n${checkpoint.manifestSha256}`;
        let read = manifests.get(id);
        if (read === undefined) {
          read = committedManifest(checkpoint).catch((error: unknown) => {
            manifests.delete(id);
            throw error;
          });
          manifests.set(id, read);
        }
        return read;
      },
    };
  }

  /**
   * A committed checkpoint's manifest, read by the version its row recorded;
   * undefined when it is gone, differs from what was committed or does not
   * decode.
   */
  async function committedManifest(
    checkpoint: CheckpointPointer,
    shared?: SharedReads,
  ): Promise<CheckpointManifest | undefined> {
    const version = pinnedVersion(checkpoint.manifestVersion);
    // Shared: the read the call's judgement of the same revision makes. A
    // manifest over the limit vouches for nothing, which only costs a re-hash.
    const read = await (shared === undefined
      ? objects.get(checkpoint.manifestRef, version)
      : shared.manifest(checkpoint.manifestRef, version, maxManifestBytes));
    const bytes = read === "over" ? undefined : read;
    if (bytes === undefined || sha256(bytes) !== checkpoint.manifestSha256) {
      return undefined;
    }
    const engine = engineOf(bytes);
    const codec = engine === undefined ? undefined : own(codecs, engine);
    if (codec === undefined) return undefined;
    try {
      return codec.decode(bytes);
    } catch {
      return undefined;
    }
  }

  async function committedOutputs(
    sessionId: string,
  ): Promise<SessionOutputsResult> {
    const pointer = await store.readPointer(sessionId);
    if (pointer === null) return { status: "none" };
    const manifest = await committedManifest(pointer);
    if (manifest === undefined) {
      return {
        status: "unavailable",
        reason: `the manifest of checkpoint revision ${pointer.revision} is missing, damaged or unreadable`,
      };
    }
    return {
      status: "ready",
      revision: pointer.revision,
      outputs: manifest.outputs ?? [],
    };
  }

  /**
   * Holds every version a verified checkpoint names that is not held yet.
   * The ones finalize skipped as the pointer's are not among them: a
   * `versionsHeld` pointer speaks for their protection as well as their
   * bytes (`verifiedRefs`). A restore's verified set speaks only for the
   * bytes, so a restore holds whatever its HEADs found unheld. Awaited in full before
   * finalize may answer "verified": a failure throws, the caller reports the
   * store as unavailable, and the pointer stays where it was. Holds that did
   * land are left in place — a retry needs them, and another checkpoint may
   * already share them. Releasing any hold is garbage collection's job
   * (checkpoint-collector.ts), which never reaches into a directory a
   * finalize in flight may still commit.
   */
  async function holdAll(
    versions: readonly { key: string; version: string }[],
  ): Promise<void> {
    const hold = objects.hold?.bind(objects);
    if (hold === undefined) return;
    await inBatches(versions, 32, ({ key, version }) => hold(key, version));
  }

  /**
   * An earlier revision is judged like the pointer, with three differences.
   * Nothing is trusted from a cache — `verifiedRefs` speaks for the pointer's
   * checkpoint, not this one — so every object is hashed again. In `locked`
   * the revision must have been committed with its versions held, and every
   * version it names must still be held: a hold that is gone means garbage
   * collection has released that generation and may be deleting it, and
   * holding it again here would race that deletion rather than stop it. And
   * only damage moves the search further back (`judgeManifest`); a refusal
   * for any other reason ends it. Both hold conditions are refusals: they
   * say the protection policy no longer stands behind this revision, and an
   * older one below it would only lose more state for the same reason. So is
   * any damage in `locked`: a held version can neither change nor go, so a
   * committed one that did was released first, and the object that went is
   * not always the one that says so.
   */
  async function judgeEarlier(
    candidate: CheckpointPointer,
    sessionId: string,
  ): Promise<
    | { reason: string; verdict: "damaged" | "refused" }
    | { manifest: CheckpointManifest; verdict: "verified" }
  > {
    if (protection === "locked" && candidate.versionsHeld !== true) {
      return {
        verdict: "refused",
        reason: `revision ${candidate.revision} was not committed with its versions held`,
      };
    }
    const pinned = pinnedVersions();
    const judged = await judgeManifest({
      checkpoint: checkpointRefOf(candidate),
      pinned,
      sessionId,
    });
    if (judged.status === "rejected") {
      return {
        verdict:
          "damaged" in judged && protection !== "locked"
            ? "damaged"
            : "refused",
        reason: judged.reason,
      };
    }
    if (protection === "locked") {
      const released = pinned.unheld()[0];
      if (released !== undefined) {
        return {
          verdict: "refused",
          reason: `version ${released.version} of ${released.key} is no longer held`,
        };
      }
    }
    return { verdict: "verified", manifest: judged.manifest };
  }

  /**
   * The verified manifest as a plan, once the runtime asking can resume it.
   * `protect` runs only when the plan is about to be handed out.
   */
  async function restoreFrom(
    manifest: CheckpointManifest,
    checkpoint: CheckpointPointer,
    { runtime, alternates }: RestoreRuntime,
    protect: () => Promise<void> | undefined,
    fallback?: RestoreFallback,
  ): Promise<RestorePlanResult> {
    const codec = own(codecs, manifest.engine);
    if (codec === undefined) {
      return {
        status: "unavailable",
        code: "CHECKPOINT_UNAVAILABLE",
        reason: `no codec for checkpoint engine: ${manifest.engine}`,
      };
    }
    const compatibility = codec.validateCompatibility(
      manifest,
      runtimeFor(manifest, runtime, alternates),
    );
    // Judged on the newest intact revision only. Walking further back past
    // an incompatible one would make how much history a session loses
    // depend on which runtime happens to ask.
    if (compatibility.status === "incompatible") {
      return {
        status: "incompatible",
        code: "INCOMPATIBLE_CHECKPOINT",
        mismatches: compatibility.mismatches,
        ...(fallback === undefined
          ? {}
          : { fallback: { ...fallback, revision: checkpoint.revision } }),
      };
    }
    await protect();
    const plan = planOf(
      manifest,
      checkpoint.manifestRef,
      checkpoint.manifestSha256,
      pinnedVersion(checkpoint.manifestVersion),
    );
    return {
      status: "ready",
      plan: fallback === undefined ? plan : { ...plan, fallback },
    };
  }

  return {
    /**
     * Answers a checkpoint trigger: the runtime's own verdict decides whether
     * the session is at a safe boundary, and the current pointer decides which
     * revision the worker may claim next.
     */
    async requestCheckpoint(input: {
      attemptId: string;
      // Only the status and the refusal matter here; the engine handle a
      // ready preparation carries stays with the worker.
      preparation:
        | Pick<Extract<CheckpointPreparation, { status: "ready" }>, "status">
        | Extract<CheckpointPreparation, { status: "rejected" }>;
      sessionId: string;
      /**
       * The pointer as a caller's fenced transaction read it. Given, it is
       * the snapshot the answer is built from; left out, the store is read
       * here, unfenced.
       */
      pointer?: CheckpointPointer | null;
    }): Promise<CheckpointRequestDecision> {
      if (input.preparation.status === "rejected") {
        return {
          status: "blocked",
          reason: input.preparation.reason,
          detail: input.preparation.detail,
        };
      }
      const pointer =
        input.pointer === undefined
          ? await store.readPointer(input.sessionId)
          : input.pointer;
      const revision = (pointer?.revision ?? -1) + 1;
      return {
        status: "ready",
        request: {
          manifestRef: manifestRefFor(
            input.sessionId,
            revision,
            input.attemptId,
            publishId(),
          ),
          revision,
          sessionId: input.sessionId,
        },
      };
    },

    validateManifest,
    verifyAttemptManifest,

    /**
     * The commits the repair must not remake: every commit a push request
     * pinned and the pointer's own, then the workspace commits of up to
     * MAX_PROTECTED_COMMITS - 1 earlier checkpoints while room is left. Past
     * the bound the required commits alone must fit, or this throws. A checkpoint whose
     * manifest does not verify makes the list incomplete, and an incomplete
     * list could let the repair remake a commit that was pushed: it throws, and
     * the worker then skips the repair.
     */
    async protectedCommits(input: {
      sessionId: string;
      pointer: CheckpointPointer | null;
    }): Promise<string[]> {
      if (input.pointer === null) return [];
      // Every commit a push request pinned comes first and is never cut: a
      // remote may hold it, or an approval may still push it. If those alone
      // do not fit the list, a shorter list would let the repair remake one,
      // so there is no list.
      const pinned = await store.listPinnedCommits(
        input.sessionId,
        MAX_PROTECTED_COMMITS + 1,
      );
      const earlier = await store.listCheckpoints(input.sessionId, {
        belowRevision: input.pointer.revision,
        limit: MAX_PROTECTED_COMMITS - 1,
      });
      const checkpoints = [input.pointer, ...earlier];
      const remembered = await rememberedVerdicts(input.sessionId, checkpoints);
      // Each checkpoint judged in full, a few at once, and every object read
      // once per call however many of them name it. Only git's verdict on
      // bundles that have not changed since it passed is taken from an
      // earlier call (`badWorkspaceBundle`).
      const judged = await withSharedReads(async (shared) => {
        const reads = committedReads(input.sessionId);
        const verified = await verifiedRefs(input.sessionId, undefined, {
          pointer: reads.pointer,
          manifest: (checkpoint) => committedManifest(checkpoint, shared),
        });
        const outcomes = await inBatches(
          checkpoints,
          PROTECTED_JUDGE_CONCURRENCY,
          (pointer) =>
            judgeManifest({
              checkpoint: checkpointRefOf(pointer),
              // The rule finalize already follows: a version the held
              // pointer names was hashed and held before it committed, and
              // collection keeps what the pointer names. So it is not asked
              // after again here. Trusting it wrongly only protects a
              // damaged checkpoint's commit; restore still HEADs it.
              held: protection === "locked",
              ...(remembered === undefined
                ? {}
                : { remembered: remembered(pointer) }),
              sessionId: input.sessionId,
              shared,
              verified,
            }).then(
              (verdict) => ({ verdict }),
              (error: unknown) => ({ error }),
            ),
        );
        if (shared.heldSkipped.size > 0) {
          // The pointer that vouched: `verifiedRefs` read it through `reads`.
          const vouching = await reads.pointer().catch(() => null);
          try {
            deps.onProtectedCommits?.({
              heldSkipped: shared.heldSkipped.size,
              judgedRevisions: checkpoints.length,
              pointerRevision: input.pointer?.revision ?? null,
              sessionId: input.sessionId,
              vouchingRevision: vouching?.revision ?? null,
            });
          } catch {
            // An observer that fails says nothing about the commits.
          }
        }
        return outcomes;
      });
      const commits: string[] = [];
      let current: string | undefined;
      for (const [index, pointer] of checkpoints.entries()) {
        const outcome = judged[index] as (typeof judged)[number];
        if ("error" in outcome) throw outcome.error;
        const { verdict } = outcome;
        if (verdict.status !== "verified") {
          throw new Error(
            `checkpoint revision ${pointer.revision} does not verify (${verdict.reason}); the protected commits would be incomplete`,
          );
        }
        // A checkpoint that recorded any attribution entry, a mismatch or the
        // working-tree snapshot marker, was refused by request_push, so no
        // push ever pinned its commit: it stays open to repair and to
        // judgment. Protecting it would hide the wrong commits below it from
        // the next turn's check (a snapshot commit sits on the unjudged tip).
        if ((verdict.manifest.attribution?.mismatches.length ?? 0) > 0) {
          continue;
        }
        commits.push(verdict.manifest.workspace.gitCommit);
        if (pointer === input.pointer) current = commits[0];
      }
      // The pointer's commit is what the next request can pin, so it is
      // required as well; the older checkpoints fill what room is left.
      const required = [
        ...new Set([...pinned, ...(current === undefined ? [] : [current])]),
      ];
      if (required.length > MAX_PROTECTED_COMMITS) {
        throw new Error(
          `${required.length} commits are pinned by push requests or the latest checkpoint; more than ${MAX_PROTECTED_COMMITS} cannot be listed, and a shorter list would let the repair remake a pushed commit`,
        );
      }
      return [...new Set([...required, ...commits])].slice(
        0,
        MAX_PROTECTED_COMMITS,
      );
    },

    /**
     * The commit a push of the session's latest checkpoint would carry. Only
     * the pointer's own checkpoint counts: a push never falls back to an
     * older revision the way a restore may.
     */
    async readPushSource(sessionId: string): Promise<PushSourceResult> {
      const pointer = await store.readPointer(sessionId);
      if (pointer === null) return { status: "none" };
      const verdict = await judgeManifest({
        checkpoint: checkpointRefOf(pointer),
        sessionId,
        verified: await verifiedRefs(sessionId),
      });
      if (verdict.status !== "verified") {
        return { status: "unavailable", reason: verdict.reason };
      }
      return {
        status: "ready",
        revision: pointer.revision,
        gitCommit: verdict.manifest.workspace.gitCommit,
        sources: [...(verdict.manifest.workspace.sources ?? [])],
        ...(verdict.manifest.attribution === undefined
          ? {}
          : { mismatches: [...verdict.manifest.attribution.mismatches] }),
      };
    },

    /**
     * The commit a push of one pinned revision carries, judged in full as
     * `spoolPushBundles` judges it (the same earlier-revision path). The
     * pointer may have moved on since; only the revision asked for counts.
     */
    async readPushSourceAt(
      sessionId: string,
      revision: number,
    ): Promise<PushSourceResult> {
      const [row] = await store.listCheckpoints(sessionId, {
        belowRevision: revision + 1,
        limit: 1,
      });
      if (row?.revision !== revision) return { status: "none" };
      const judged = await judgeEarlier(row, sessionId);
      if (judged.verdict !== "verified") {
        return { status: "unavailable", reason: judged.reason };
      }
      return {
        status: "ready",
        revision,
        gitCommit: judged.manifest.workspace.gitCommit,
        sources: [...(judged.manifest.workspace.sources ?? [])],
        ...(judged.manifest.attribution === undefined
          ? {}
          : { mismatches: [...judged.manifest.attribution.mismatches] }),
      };
    },

    /**
     * The `out/` files the pointer's own checkpoint lists. Finalize verified
     * and held every stored one before the pointer could name it, so only
     * the manifest is read again here, by its pinned version and digest.
     */
    readOutputs: committedOutputs,

    /**
     * One stored output of the pointer's checkpoint, matched by its exact
     * manifest path: the key and version come from the manifest, never from
     * `path`.
     */
    async openOutput(
      sessionId: string,
      path: string,
    ): Promise<SessionOutputBodyResult> {
      const listed = await committedOutputs(sessionId);
      if (listed.status === "none") return { status: "missing" };
      if (listed.status === "unavailable") return listed;
      const output = storedOutputs(listed.outputs).find(
        (candidate) => candidate.path === path,
      );
      if (output === undefined) return { status: "missing" };
      const chunks = await objects.stream(
        output.key,
        pinnedVersion(output.version),
      );
      if (chunks === undefined) {
        return {
          status: "unavailable",
          reason: `output ${output.key} is not stored`,
        };
      }
      return { status: "ready", output, body: verifiedBody(chunks, output) };
    },

    /**
     * Writes the bundle chain of a pinned revision into `directory`, for the
     * platform's push of that revision's commit. The revision is judged again
     * in full, as a restore of an earlier revision is, and must still carry
     * `gitCommit`; each file is then hashed against its manifest digest as it
     * is written. The caller owns `directory` and removes it.
     */
    async spoolPushBundles(input: {
      directory: string;
      gitCommit: string;
      revision: number;
      sessionId: string;
    }): Promise<PushBundlesResult> {
      const unavailable = (reason: string): PushBundlesResult => ({
        status: "unavailable",
        reason,
      });
      const [row] = await store.listCheckpoints(input.sessionId, {
        belowRevision: input.revision + 1,
        limit: 1,
      });
      if (row?.revision !== input.revision) {
        return unavailable(`no checkpoint row for revision ${input.revision}`);
      }
      const judged = await judgeEarlier(row, input.sessionId);
      if (judged.verdict !== "verified") return unavailable(judged.reason);
      const { workspace } = judged.manifest;
      if (
        workspace.gitCommit !== input.gitCommit &&
        !(workspace.sources ?? []).some(
          (source) => source.commit === input.gitCommit,
        )
      ) {
        return unavailable(
          `revision ${input.revision} carries ${workspace.gitCommit}, not ${input.gitCommit}`,
        );
      }
      const files: string[] = [];
      let left = maxBundleBytes;
      for (const [index, link] of chainOf(workspace).entries()) {
        const path = join(input.directory, `push-${index}.bundle`);
        const file = await open(path, "wx", 0o600);
        let body: Awaited<ReturnType<typeof digestObject>>;
        try {
          body = await digestObject(
            objects,
            link.key,
            link.version,
            left,
            (chunk) => writeFully(file, chunk),
          );
        } finally {
          await file.close();
        }
        if (body === undefined || body.status === "over") {
          return unavailable(`workspace bundle ${link.key} could not be read`);
        }
        if (body.sha256 !== link.sha256) {
          return unavailable(
            `workspace bundle ${link.key} hashes to ${body.sha256}, not ${link.sha256}`,
          );
        }
        left -= body.bytes;
        files.push(path);
      }
      return { status: "ready", files };
    },

    /**
     * What a new execution must download before it may start the engine. A
     * session with no pointer is a new session, not a broken one; a pointer
     * whose manifest cannot be read or replayed is reported rather than
     * approximated, so the worker fails its claim instead of quietly starting
     * a fresh conversation.
     */
    /**
     * When the pointer's own checkpoint no longer verifies — its manifest or
     * an object it names was deleted or damaged after the commit — the
     * committed revisions below it are tried newest first, up to
     * `maxRestoreFallbacks` of them, and the first that verifies in full is
     * restored instead. The plan then says so (`fallback`), because resuming
     * from an older generation loses whatever the newer ones recorded.
     *
     * Only a verdict falls back. A store that throws is an outage, not a
     * missing object: the error goes to the caller as retryable, so a
     * restore never settles for an older checkpoint because S3 blinked.
     */
    async getRestorePlan(input: {
      runtime: RuntimeFingerprint;
      /** Profile digests of the configs the session ran before its model moved. */
      alternateProfileSha256s?: readonly string[];
      sessionId: string;
      /** As for requestCheckpoint: the caller's fenced snapshot, when it has one. */
      pointer?: CheckpointPointer | null;
    }): Promise<RestorePlanResult> {
      const pointer: CheckpointPointer | null =
        input.pointer === undefined
          ? await store.readPointer(input.sessionId)
          : input.pointer;
      if (pointer === null) return { status: "none" };
      const asked: RestoreRuntime = {
        runtime: input.runtime,
        alternates: input.alternateProfileSha256s ?? [],
      };
      const pinned = pinnedVersions();
      const verdict = await judgeManifest({
        pinned,
        checkpoint: checkpointRefOf(pointer),
        sessionId: input.sessionId,
        // These are the objects finalize already hashed on the way in, and the
        // worker hashes them again as it downloads them. Re-reading the whole
        // transcript here would only add a round trip between the two.
        verified: await verifiedRefs(input.sessionId),
      });
      if (verdict.status === "verified") {
        // A no-op for a checkpoint a locked finalize committed. Any other was
        // just hashed version by version above, since `verifiedRefs` trusts
        // none of it, and is held before any worker is told to download it.
        // The pointer keeps saying it was not, so the next restore hashes it
        // again: restore does not write the pointer.
        return restoreFrom(verdict.manifest, pointer, asked, () =>
          protection === "locked" ? holdAll(pinned.unheld()) : undefined,
        );
      }
      const unavailable = (reason: string): RestorePlanResult => ({
        status: "unavailable",
        code: "CHECKPOINT_UNAVAILABLE",
        reason,
      });
      if (!("damaged" in verdict) || maxRestoreFallbacks === 0) {
        return unavailable(verdict.reason);
      }
      const skipped: RestoreFallbackSkip[] = [
        { revision: pointer.revision, reason: verdict.reason },
      ];
      // The walk follows the state each checkpoint was built on, not the
      // revision numbers: after a fallback the next checkpoint's parent is the
      // revision restored, and the ones skipped then belong to a history the
      // session abandoned, however healthy they look later.
      let tried = 0;
      for (
        let parent = parentOf(pointer);
        parent !== null && tried < maxRestoreFallbacks;
        tried += 1
      ) {
        const [candidate] = await store.listCheckpoints(input.sessionId, {
          belowRevision: parent + 1,
          limit: 1,
        });
        if (candidate?.revision !== parent) {
          throw new Error(
            `Session ${input.sessionId} has no checkpoint row for revision ${parent}, which a later one was built on`,
          );
        }
        const judged = await judgeEarlier(candidate, input.sessionId);
        switch (judged.verdict) {
          case "damaged":
            skipped.push({
              revision: candidate.revision,
              reason: judged.reason,
            });
            parent = parentOf(candidate);
            continue;
          case "refused":
            return unavailable(
              `${verdict.reason}; earlier revision ${candidate.revision} is refused, and a refusal is not damage to walk past: ${judged.reason}`,
            );
          default:
            return restoreFrom(judged.manifest, candidate, asked, noop, {
              pointerRevision: pointer.revision,
              skipped,
            });
        }
      }
      return unavailable(
        tried === 0
          ? verdict.reason
          : `${verdict.reason}; none of the ${tried} earlier revisions tried verified either`,
      );
    },
  };
}

function noop() {
  return undefined;
}

type RestoreRuntime = {
  runtime: RuntimeFingerprint;
  alternates: readonly string[];
};

type Problem = {
  damaged: boolean;
  limit?: TranscriptSizeProblem["reason"];
  reason: string;
};

function broken(reason: string): Problem {
  return { damaged: true, reason };
}

function refused(reason: string): Problem {
  return { damaged: false, reason };
}

type Judgement =
  | ManifestVerdict
  | { damaged: true; reason: string; status: "rejected" };

function damaged(reason: string): Judgement {
  return { damaged: true, reason, status: "rejected" };
}

function rejected(reason: string): ManifestVerdict {
  return { reason, status: "rejected" };
}

/**
 * The pointer row copies `runtime` so a launch can pick an image without the
 * object store. A codec is the engine's own, so the platform does not trust
 * it to have refused a fingerprint naming another engine or an empty field:
 * the row would then send the session to an image for something else.
 */
function runtimeProblem(
  runtime: RuntimeFingerprint,
  engine: string,
): string | undefined {
  if (runtime.engine !== engine) {
    return `manifest runtime engine ${runtime.engine} is not ${engine}`;
  }
  for (const field of ["cliVersion", "profileSha256", "sdkVersion"] as const) {
    if (typeof runtime[field] !== "string" || runtime[field] === "") {
      return `manifest runtime ${field} is empty`;
    }
  }
  return undefined;
}

function checkpointRefOf(checkpoint: CheckpointPointer): CheckpointRef {
  return {
    manifest_ref: checkpoint.manifestRef,
    manifest_sha256: checkpoint.manifestSha256,
    ...(checkpoint.manifestVersion == null
      ? {}
      : { manifest_version: checkpoint.manifestVersion }),
    revision: checkpoint.revision,
  };
}

export type CheckpointService = ReturnType<typeof createCheckpointService>;

function planOf(
  manifest: CheckpointManifest,
  manifestRef: string,
  manifestSha256: string,
  manifestVersion: string | undefined,
): RestorePlan {
  const artifacts: RestoreArtifact[] = [
    {
      kind: "transcript_root",
      label: "",
      objects: manifest.transcripts.root.parts,
    },
    ...Object.entries(manifest.transcripts.subagents)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([subpath, revision]): RestoreArtifact => {
        return {
          kind: "transcript_subagent",
          label: subpath,
          objects: revision.parts,
        };
      }),
  ];
  // Before the untracked files: they are restored on top of the checkout, and
  // an ordered download list is the only thing telling a worker so.
  artifacts.push({
    kind: "workspace_bundle",
    label: "",
    objects: chainOf(manifest.workspace),
  });
  if (manifest.workspace.untracked.length > 0) {
    artifacts.push({
      kind: "workspace_untracked",
      label: "",
      objects: manifest.workspace.untracked,
    });
  }
  return {
    artifacts,
    cwd: manifest.cwd,
    engine: manifest.engine,
    gitCommit: manifest.workspace.gitCommit,
    manifestRef,
    manifestSha256,
    ...(manifestVersion === undefined ? {} : { manifestVersion }),
    objectKeys: [
      ...new Set(
        artifacts.flatMap((artifact) =>
          artifact.objects.map((object) => object.key),
        ),
      ),
    ],
    resume: manifest.resume,
    revision: manifest.revision,
  };
}

/**
 * Reads one object through once, hashing it as it arrives and handing each
 * chunk to `sink` before asking for the next; nothing is kept. Undefined for
 * an absent object. Stops at the first chunk that takes the total past
 * `limit`, so an object that is larger than it claimed costs at most that
 * much to find out.
 */
async function digestObject(
  objects: CheckpointObjectStore,
  key: string,
  version: string | undefined,
  limit: number,
  sink?: (chunk: Uint8Array) => Promise<void>,
): Promise<
  | { bytes: number; sha256: string; status: "read" }
  | { status: "over" }
  | undefined
> {
  const chunks = await objects.stream(key, version);
  if (chunks === undefined) return undefined;
  const hash = createHash("sha256");
  let bytes = 0;
  // Returning from inside the loop ends the iteration, which lets go of the
  // store's connection.
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > limit) return { status: "over" };
    hash.update(chunk);
    await sink?.(chunk);
  }
  return { bytes, sha256: hash.digest("hex"), status: "read" };
}

/** An object's bytes, or "over" as soon as it passes `limit`. */
async function readBounded(
  objects: CheckpointObjectStore,
  key: string,
  version: string | undefined,
  limit: number,
): Promise<Uint8Array | "over" | undefined> {
  const chunks = await objects.stream(key, version);
  if (chunks === undefined) return undefined;
  // Copied into one buffer of our own as it arrives: a store may refill the
  // chunk it handed over, and keeping chunk after chunk would let a body
  // split into tiny pieces cost far more than its bytes.
  let kept = new Uint8Array(Math.min(limit, 64 * 1024));
  let bytes = 0;
  for await (const chunk of chunks) {
    if (bytes + chunk.byteLength > limit) return "over";
    if (bytes + chunk.byteLength > kept.byteLength) {
      const grown = new Uint8Array(
        Math.min(
          limit,
          Math.max(kept.byteLength * 2, bytes + chunk.byteLength),
        ),
      );
      grown.set(kept.subarray(0, bytes));
      kept = grown;
    }
    kept.set(chunk, bytes);
    bytes += chunk.byteLength;
  }
  return kept.subarray(0, bytes);
}

/**
 * Passes `chunks` through while holding them to `ref`'s size and digest.
 * The last chunk is held back until the digest matches, so a reader counting
 * on `Content-Length` never receives a complete body of the wrong bytes: a
 * mismatch ends the stream with an error one chunk short. In `locked` the
 * pinned version cannot differ; an `unversioned` key can be overwritten.
 */
async function* verifiedBody(
  chunks: AsyncIterable<Uint8Array>,
  ref: ObjectRef,
): AsyncGenerator<Uint8Array> {
  const hash = createHash("sha256");
  let bytes = 0;
  let held: Uint8Array | undefined;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > ref.bytes) {
      throw new Error(`${ref.key} holds more than its ${ref.bytes} bytes`);
    }
    hash.update(chunk);
    if (held !== undefined) yield held;
    held = chunk;
  }
  const digest = hash.digest("hex");
  if (bytes !== ref.bytes || digest !== ref.sha256) {
    throw new Error(
      `${ref.key} holds ${bytes} bytes hashing to ${digest}, not ${ref.bytes} hashing to ${ref.sha256}`,
    );
  }
  if (held !== undefined) yield held;
}

/** `FileHandle.write` may take less than it was handed. */
async function writeFully(
  file: Awaited<ReturnType<typeof open>>,
  chunk: Uint8Array,
): Promise<void> {
  for (let offset = 0; offset < chunk.byteLength; ) {
    const { bytesWritten } = await file.write(chunk, offset);
    offset += bytesWritten;
  }
}

// Only a versioned ref has one. Key and digest alone are not enough: an
// unversioned key can be overwritten with different bytes of the same length,
// which passes the HEAD that still runs and would then skip the hash. A
// version cannot be rewritten, so its token stays true. The size is in it
// because a finalize that matches the token skips the HEAD that checks it.
function refToken(ref: ObjectRef): string | undefined {
  return ref.version === undefined
    ? undefined
    : JSON.stringify([ref.key, ref.sha256, ref.version, ref.bytes]);
}

function versionSuffix(version: string | undefined): string {
  return version === undefined ? "" : ` (version ${version})`;
}

type PinnedVersions = ReturnType<typeof pinnedVersions>;

/**
 * The manifest as an `unversioned` deployment reads it: by key alone. The
 * versions are dropped rather than honoured because a store that is not
 * versioned the same way cannot answer them — a bucket restored from a backup
 * gives every object a new version id — and a plan naming them would send the
 * worker after versions that are not there.
 */
function withoutVersions(manifest: CheckpointManifest): CheckpointManifest {
  const strip = <T extends ObjectRef>(ref: T): T => {
    const { version: _version, ...rest } = ref;
    return rest as T;
  };
  const revision = (value: CheckpointManifest["transcripts"]["root"]) => ({
    ...value,
    parts: value.parts.map(strip),
  });
  return {
    ...manifest,
    ...(manifest.outputs === undefined
      ? {}
      : {
          outputs: manifest.outputs.map((output) =>
            "omitted" in output ? output : strip(output),
          ),
        }),
    transcripts: {
      root: revision(manifest.transcripts.root),
      subagents: Object.fromEntries(
        Object.entries(manifest.transcripts.subagents).map(([label, value]) => [
          label,
          revision(value),
        ]),
      ),
    },
    workspace: {
      ...manifest.workspace,
      ...(manifest.workspace.baseBundles === undefined
        ? {}
        : { baseBundles: manifest.workspace.baseBundles.map(strip) }),
      bundle: strip(manifest.workspace.bundle),
      untracked: manifest.workspace.untracked.map(strip),
    },
  };
}

/** The versions one validation read, deduplicated, and which are held. */
function pinnedVersions() {
  const seen = new Map<
    string,
    { held: boolean; key: string; version: string }
  >();
  return {
    note(key: string, version: string, head: { held?: boolean }) {
      const id = JSON.stringify([key, version]);
      const held = (seen.get(id)?.held ?? false) || head.held === true;
      seen.set(id, { held, key, version });
    },
    unheld() {
      return [...seen.values()]
        .filter((entry) => !entry.held)
        .map(({ key, version }) => ({ key, version }));
    },
  };
}
