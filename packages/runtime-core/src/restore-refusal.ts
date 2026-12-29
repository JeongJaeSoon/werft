import { CATALOG_REPOSITORY_ID_PATTERN } from "@werft-ai/contracts";

/**
 * Why a worker will not restore the claim's checkpoint. `CHECKPOINT_DAMAGED`
 * is said of the checkpoint itself, once its bytes were asked for and are gone
 * or are not what it named, so every later restore ends the same way. What
 * settings or another worker may still change is `CHECKPOINT_UNAVAILABLE`.
 */
export type RestoreRefusalCode =
  | "CHECKPOINT_DAMAGED"
  | "CHECKPOINT_UNAVAILABLE"
  | "INCOMPATIBLE_CHECKPOINT"
  | "REMOTE_BASE_REFUSED";

/** What the worker releases with, and the attempt keeps as its end reason. */
export function restoreRefusedReason(
  code: RestoreRefusalCode,
  reason: string,
): string {
  return `${refusedWith(code)} ${reason}`;
}

/** Whether an end reason is `restoreRefusedReason`'s of that code, bounded or not. */
export function isRestoreRefusedReason(
  code: RestoreRefusalCode,
  reason: string,
): boolean {
  return reason.startsWith(refusedWith(code));
}

const refusedWith = (code: RestoreRefusalCode) =>
  `Checkpoint restore refused (${code}):`;

const REMOTE_BASE_REFUSED_REASON = "remote_base_refused";

/**
 * What a worker releases with when a repository refused the fetch its
 * checkpoint needs. `attachedId` names the repository when it is an attached
 * one, not the session's own.
 */
export const remoteBaseRefusedReason = (attachedId?: string): string =>
  attachedId === undefined
    ? REMOTE_BASE_REFUSED_REASON
    : `${REMOTE_BASE_REFUSED_REASON}:${attachedId}`;

/**
 * Reads `remoteBaseRefusedReason`; null for any other reason. The worker is
 * not trusted, so an id that is not shaped like one is left out.
 */
export function readRemoteBaseRefusal(
  reason: string,
): { attachedId?: string } | null {
  if (reason === REMOTE_BASE_REFUSED_REASON) return {};
  if (!reason.startsWith(`${REMOTE_BASE_REFUSED_REASON}:`)) return null;
  const attachedId = reason.slice(REMOTE_BASE_REFUSED_REASON.length + 1);
  return CATALOG_REPOSITORY_ID_PATTERN.test(attachedId) ? { attachedId } : {};
}
