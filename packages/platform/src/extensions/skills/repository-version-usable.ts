import type { ExtensionBundle } from "../ports/extension-bundle-store.ts";

/**
 * Whether a registered repository's version may be handed to an agent. One a
 * manager approved over a pass of the gate kept with it may, wherever it
 * stands. One current before a manager's approval was asked stays in use only
 * while it is the current version, and never becomes one to go back to. A pin
 * made before then (`pinnedBeforeApproval`, which only a session start reads)
 * keeps the content it was made to, the same bytes whatever else waits for a
 * manager, until a manager rejects or archives it.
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
  if (bundle.archivedAt !== null) return false;
  if (pin.pinnedBeforeApproval) return bundle.review !== "rejected";
  if (bundle.review !== "approved") return false;
  if (bundle.reviewedBy !== null && bundle.gate !== null) return true;
  return bundle.gateAutoApproved && bundle.current;
}
