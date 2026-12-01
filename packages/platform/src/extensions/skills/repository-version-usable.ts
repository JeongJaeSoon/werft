import type { ExtensionBundle } from "../ports/extension-bundle-store.ts";

/**
 * Whether a registered repository's version may be handed to an agent. One a
 * manager approved over a pass of the gate kept with it may, wherever it
 * stands. One the gate approved alone, before a manager's approval was asked,
 * stays in use only as it was: while it is the current version, or for a pin
 * made to it then (`pinnedBeforeApproval`, which only a session start reads).
 * It never becomes one to go back to.
 */
export function repositoryVersionUsable(
  bundle: Pick<
    ExtensionBundle,
    | "review"
    | "archivedAt"
    | "reviewedBy"
    | "gate"
    | "gateAutoApproved"
    | "current"
  >,
  pin: { pinnedBeforeApproval: boolean } = { pinnedBeforeApproval: false },
): boolean {
  if (bundle.review !== "approved" || bundle.archivedAt !== null) return false;
  if (bundle.reviewedBy !== null && bundle.gate !== null) return true;
  return (
    bundle.gateAutoApproved && (bundle.current || pin.pinnedBeforeApproval)
  );
}
