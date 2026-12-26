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
