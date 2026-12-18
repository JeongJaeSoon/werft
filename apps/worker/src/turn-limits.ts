import {
  TURN_STALLED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
} from "@werft-ai/contracts";

/** A limit the worker keeps: a turn it ends fails with this as its reason. */
export type TurnLimit =
  | typeof TURN_WORKSPACE_QUOTA_EXCEEDED_REASON
  | typeof TURN_STALLED_REASON
  | typeof TURN_STORAGE_UNAVAILABLE_REASON;

/** What a limit's cut says to the requests it voids, and when it goes unanswered. */
export const LIMIT_CUTS: Record<
  TurnLimit,
  { pending: string; unanswered: string; unknown: string }
> = {
  [TURN_WORKSPACE_QUOTA_EXCEEDED_REASON]: {
    pending: "The workspace exceeded its quota",
    unanswered:
      "The engine did not settle after the workspace exceeded its quota",
    unknown: "workspace_quota_interrupt_unanswered",
  },
  [TURN_STALLED_REASON]: {
    pending: "The turn went too long with no activity",
    unanswered:
      "The engine did not settle after the turn went too long with no activity",
    unknown: "turn_stalled_interrupt_unanswered",
  },
  [TURN_STORAGE_UNAVAILABLE_REASON]: {
    pending: "The object store stayed unreachable",
    unanswered:
      "The engine did not settle after the object store stayed unreachable",
    unknown: "storage_unavailable_interrupt_unanswered",
  },
};
