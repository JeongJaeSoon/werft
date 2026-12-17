import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type {
  BootstrapClaimResponse,
  CheckpointRef,
  RestorePlanWire,
  WorkerScope,
} from "@werft-ai/contracts";
import {
  type CheckpointObjectStore,
  type ObjectRef,
  openWorkspaceFile,
  type RejectedCheckpoint,
  sha256Hex,
  type TranscriptSizeProblem,
  type UntrackedFile,
  untrackedFiles,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
  type WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import { isObjectStoreOutage } from "./object-store.ts";
import type { UntrackedCapture } from "./workspace-capture.ts";

/** One read of an untracked part on its way to the store. */
const PART_READ_BYTES = 1024 * 1024;
/** Objects a restore downloads at once, each streamed and verified to disk. */
const DOWNLOAD_CONCURRENCY = 8;

/**
 * A checkpoint this worker will not resume from. The claim fails on it, as on
 * any restore that cannot finish: starting a fresh engine session on top of a
 * session that has a checkpoint is what the pointer exists to stop. `code` is
 * the restore plan's, when the gateway gave one.
 */
export class RestoreRefused extends Error {
  constructor(
    readonly code: "CHECKPOINT_UNAVAILABLE" | "INCOMPATIBLE_CHECKPOINT",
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
export class PublishFailure extends Error {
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
export class MirrorLost extends PublishFailure {
  constructor(reason: string) {
    super("transcript", reason);
  }
}

/**
 * The workspace is over what one checkpoint may pin. Reported under its own
 * reason, which the session's thread hears once, rather than as
 * `publish_failed`; the worker keeps the session until a capture fits.
 */
export class WorkspaceLimitReached extends PublishFailure {
  constructor(reason: string) {
    super("workspace", reason);
  }
}

/**
 * The transcript is past `TRANSCRIPT_LIMITS`. It only grows, so this too
 * outlives the publish: it is reported under its own reason, which keeps the
 * session from taking new turns, rather than as `publish_failed`.
 */
export class TranscriptLimitReached extends PublishFailure {
  readonly reason: TranscriptSizeProblem["reason"];
  constructor(problem: TranscriptSizeProblem) {
    super("transcript", problem.detail);
    this.reason = problem.reason;
  }
}

export function isTranscriptLimit(
  reason: RejectedCheckpoint["reason"],
): boolean {
  return (
    reason === "transcript_too_large" || reason === "transcript_part_too_large"
  );
}

/** The fenced identity a claim runs under, before any turn. */
export function claimScope(claim: BootstrapClaimResponse): WorkerScope {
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
export function planFor(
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
 * Streams `ref` into a new file at `path`, held to the manifest's size and
 * digest as it arrives: a body longer than pinned stops at the first byte
 * past it.
 */
async function download(
  objects: CheckpointObjectStore,
  ref: ObjectRef,
  path: string,
  signal: AbortSignal,
): Promise<void> {
  const damaged = () =>
    new RestoreRefused(
      "CHECKPOINT_UNAVAILABLE",
      `${ref.key} is missing or not the bytes the manifest pinned`,
    );
  const body = await objects.stream(ref.key, ref.version);
  if (body === undefined) throw damaged();
  const hash = createHash("sha256");
  let bytes = 0;
  await pipeline(
    Readable.from(
      (async function* () {
        for await (const chunk of body) {
          bytes += chunk.byteLength;
          if (bytes > ref.bytes) throw damaged();
          hash.update(chunk);
          // Copied: the store may refill the chunk before the file takes it.
          yield Buffer.from(chunk);
        }
      })(),
    ),
    createWriteStream(path, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  if (bytes !== ref.bytes || hash.digest("hex") !== ref.sha256) {
    throw damaged();
  }
}

/**
 * The object store failing to answer, or the gateway failing to plan for the
 * same reason (it reads the checkpoint's objects too, and answers a
 * retryable error then). Everything else fails the claim as before.
 */
export function isRestoreOutage(error: unknown): boolean {
  return (
    (error instanceof WorkerGatewayRequestError && error.retryable) ||
    isObjectStoreOutage(error)
  );
}

/**
 * Every artifact into `spool`, `DOWNLOAD_CONCURRENCY` at a time. The first
 * failure stops the rest and they are waited out before it is thrown, so a
 * restore redone after it never shares the volume with this one's streams.
 */
export async function downloadAll(
  objects: CheckpointObjectStore,
  artifacts: readonly { name: string; ref: ObjectRef }[],
  spool: string,
  signal: AbortSignal,
): Promise<void> {
  const round = new AbortController();
  const stop = () => round.abort(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  let failure: { error: unknown } | undefined;
  try {
    for (
      let start = 0;
      start < artifacts.length;
      start += DOWNLOAD_CONCURRENCY
    ) {
      await Promise.allSettled(
        artifacts
          .slice(start, start + DOWNLOAD_CONCURRENCY)
          .map(({ name, ref }) =>
            download(objects, ref, join(spool, name), round.signal).catch(
              (error: unknown) => {
                failure ??= { error };
                round.abort(error);
              },
            ),
          ),
      );
      if (failure !== undefined) throw failure.error;
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** `untracked` as files; `#refuseManifest` has already refused any other. */
export function restoredFiles(
  untracked: readonly WorkspaceArtifact[],
): readonly UntrackedFile[] {
  const files = untrackedFiles(untracked);
  if ("problem" in files) {
    throw new RestoreRefused("CHECKPOINT_UNAVAILABLE", files.problem);
  }
  return files.files;
}

export async function* spooledParts(
  spool: string,
  spooled: ReadonlyMap<string, string>,
  parts: readonly ObjectRef[],
): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    yield* createReadStream(join(spool, spooled.get(part.key) as string));
  }
}

/** What the captured untracked files store, one part's digest counted once. */
export function distinctUntrackedBytes(
  files: readonly UntrackedCapture[],
): number {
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
export async function* untrackedPart(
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

export function refOf(key: string, bytes: Uint8Array): ObjectRef {
  return { bytes: bytes.byteLength, key, sha256: sha256Hex(bytes) };
}
