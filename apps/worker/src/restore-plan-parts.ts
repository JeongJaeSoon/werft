import { readdir } from "node:fs/promises";
import type { CheckpointRef, RestorePlanWire } from "@werft-ai/contracts";
import {
  type CheckpointTranscripts,
  CodedError,
  type ObjectRef,
  type RestoreRefusal,
  type RestoreRefusalCode,
  restoreRefusedReason,
  type TranscriptRevision,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
  type WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import type { WorkerLogger } from "./console-logger.ts";
import {
  loggedAs,
  loggedMessageOf,
  loggedOf,
  type Quoting,
  textOf,
} from "./message-of.ts";
import { isObjectStoreOutage } from "./object-store.ts";
import { RemoteBaseUnreachable } from "./remote-base.ts";

/**
 * A checkpoint this worker will not resume from. The claim fails on it, as on
 * any restore that cannot finish: starting a fresh engine session on top of a
 * session that has a checkpoint is what the pointer exists to stop. `code` is
 * the restore plan's, when the gateway gave one.
 */
export class RestoreRefused extends CodedError<RestoreRefusalCode> {
  constructor(
    code: RestoreRefusalCode,
    reason: string | Quoting,
    /** The attached repository a `REMOTE_BASE_REFUSED` is of. */
    readonly attachedId?: string,
  ) {
    super(code, restoreRefusedReason(code, textOf(reason)));
    loggedAs(this, restoreRefusedReason(code, loggedOf(reason)));
  }
}

/** Of an `unavailable` answer, the gateway's or the workspace writer's. */
export function unavailableAs(
  answer: Omit<RestoreRefusal, "reason"> & { reason: string | Quoting },
): RestoreRefused {
  return new RestoreRefused(
    answer.damaged ? "CHECKPOINT_DAMAGED" : answer.code,
    answer.reason,
  );
}

/** The workspace writer's refusal, which names the file it did not write. */
export const unwritten = (reason: string): Quoting => ({
  text: reason,
  logged: "a file could not be put back in the workspace",
});

export const unwrittenAs = (refusal: RestoreRefusal): RestoreRefused =>
  unavailableAs({ ...refusal, reason: unwritten(refusal.reason) });

export const damaged = (reason: string | Quoting): RestoreRefused =>
  new RestoreRefused("CHECKPOINT_DAMAGED", reason);

/** Of the manifest's own files, one of which no restore writes. */
export const damagedFiles = (problem: string): RestoreRefused =>
  damaged({
    text: `untracked files: ${problem}`,
    logged: "untracked files: the manifest names one no restore writes",
  });

/**
 * The object store failing to answer, or the gateway failing to plan for the
 * same reason (it reads the checkpoint's objects too, and answers a
 * retryable error then). Everything else fails the claim as before.
 */
export function isRestoreOutage(error: unknown): boolean {
  return (
    (error instanceof WorkerGatewayRequestError && error.retryable) ||
    isObjectStoreOutage(error) ||
    error instanceof RemoteBaseUnreachable
  );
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
      throw unavailableAs(answer);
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

/** The version of each object a restore plan pins, by key. */
export function versionsOf(plan: RestorePlanWire): Map<string, string> {
  const versions = new Map<string, string>();
  for (const artifact of plan.artifacts) {
    for (const object of artifact.objects) {
      if (object.version !== undefined)
        versions.set(object.key, object.version);
    }
  }
  return versions;
}

export function transcriptsWith(
  transcripts: CheckpointTranscripts,
  pinned: (ref: ObjectRef) => ObjectRef,
): CheckpointTranscripts {
  const revision = (value: TranscriptRevision): TranscriptRevision => ({
    ...value,
    parts: value.parts.map(pinned),
  });
  return {
    root: revision(transcripts.root),
    subagents: Object.fromEntries(
      Object.entries(transcripts.subagents).map(([subpath, value]) => [
        subpath,
        revision(value),
      ]),
    ),
  };
}

/** One download per stored object, however many paths share its bytes. */
export function distinctRefs(
  untracked: readonly WorkspaceArtifact[],
): ObjectRef[] {
  const byKey = new Map<string, ObjectRef>();
  for (const file of untracked) byKey.set(file.key, file);
  return [...byKey.values()];
}

/** A 503: the store, or the proxy in front of it, had no room for the body. */
export function answeredBusy(error: unknown): boolean {
  return (
    (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata
      ?.httpStatusCode === 503
  );
}

/**
 * One wait before the object store is asked again, after `retries` earlier
 * ones. A wait that the startup budget or a stop ended, not an answer, is
 * said once with what the store last answered, since the stop itself names
 * only the budget; then it throws as the signal does. Nothing is said while
 * the worker goes on.
 */
export async function storeWait(
  options: {
    logger: Pick<WorkerLogger, "error">;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
  ms: number,
  signal: AbortSignal,
  caught: unknown,
  retries: number,
): Promise<void> {
  await (options.sleep ?? sleepUnlessAborted)(ms, signal);
  if (!signal.aborted) return;
  options.logger.error("worker.checkpoint.store_wait_ended", {
    reason: loggedMessageOf(caught),
    tries: retries + 1,
  });
  signal.throwIfAborted();
}

export function sleepUnlessAborted(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** What a restore spools into before it writes the tree (`mkdtemp`'s prefix). */
export const RESTORE_SPOOL_PREFIX = ".werft-restore-";

/**
 * Whether the workspace root holds nothing a worker would keep: it is missing
 * or empty, or a restore that cleared it was stopped before it finished (its
 * spool is still at the root). Anything else is the workspace preparer's to
 * judge, a checkout to reuse included.
 */
export async function workspaceIsGone(root: string): Promise<boolean> {
  const entries = await readdir(root).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return [];
    throw error;
  });
  return (
    entries.length === 0 ||
    entries.some((entry) => entry.startsWith(RESTORE_SPOOL_PREFIX))
  );
}
