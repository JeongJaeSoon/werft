import type {
  LookAroundItem,
  LookAroundTargetKey,
  TaskProposalState,
} from "@werft-ai/contracts";

// What a look-around run may propose: one proposal per target at a time.
// Pure; times are epoch ms. Like a thread's proposals, but compared by target
// rather than by thread.

/**
 * The key of `item` in the place `sourceId`. The same issue number in two
 * places is two targets; an issue and a pull request of one place with the
 * same number are one, as a repository numbers them from one counter.
 */
export function lookAroundTargetKey(
  sourceId: string,
  item: LookAroundItem,
): LookAroundTargetKey {
  if (sourceId.length === 0) {
    throw new Error("look-around target: sourceId must not be empty");
  }
  const parts = itemParts(item);
  const [, value] = parts;
  if (
    typeof value === "number" &&
    !(Number.isSafeInteger(value) && value > 0)
  ) {
    throw new Error(
      "look-around target: an issue or pull request number must be a whole number above zero",
    );
  }
  if (typeof value === "string" && value.length === 0) {
    throw new Error("look-around target: an item name or id must not be empty");
  }
  return JSON.stringify([sourceId, ...parts]) as LookAroundTargetKey;
}

function itemParts(item: LookAroundItem): [string, string | number] {
  switch (item.kind) {
    case "issue":
    case "pull_request":
      return ["number", item.number];
    case "workflow":
      return ["workflow", item.name];
    case "task":
      return ["task", item.taskId];
    case "connector_item":
      return ["connector_item", item.id];
    case "message":
      return ["message", item.ts];
  }
}

export type LookAroundProposal = {
  target: LookAroundTargetKey;
  state: TaskProposalState;
  expiresAt: number;
  /** When a person started its task; null when none opened. */
  startedAt: number | null;
};

/** Work a look-around target led to, not closed yet. */
export type LookAroundOpenWork = { target: LookAroundTargetKey };

export type LookAroundProposalSkip =
  | "open_proposal"
  | "open_work"
  | "expired_without_change"
  | "started_without_change"
  | "change_unread";

/**
 * Why not to propose `target` now, or null to go ahead. `changedAt` is when
 * the target last changed, null when that could not be read; after a proposal
 * that expired or was started, only a change known to be made later than that
 * is a reason to propose again. A row still `open` past its time counts as
 * expired, before any pass closes it.
 */
export function lookAroundProposalSkip(input: {
  target: LookAroundTargetKey;
  changedAt: number | null;
  now: number;
  proposals: readonly LookAroundProposal[];
  openWork: readonly LookAroundOpenWork[];
}): LookAroundProposalSkip | null {
  if (input.openWork.some((w) => w.target === input.target)) {
    return "open_work";
  }
  let lastExpiry = Number.NEGATIVE_INFINITY;
  let lastStart = Number.NEGATIVE_INFINITY;
  for (const proposal of input.proposals) {
    if (proposal.target !== input.target) continue;
    const expired =
      proposal.state === "expired" ||
      (proposal.state === "open" && input.now >= proposal.expiresAt);
    if (proposal.state === "open" && !expired) return "open_proposal";
    if (expired) lastExpiry = Math.max(lastExpiry, proposal.expiresAt);
    if (proposal.startedAt !== null) {
      lastStart = Math.max(lastStart, proposal.startedAt);
    }
  }
  if (input.changedAt === null) {
    return Math.max(lastStart, lastExpiry) === Number.NEGATIVE_INFINITY
      ? null
      : "change_unread";
  }
  if (input.changedAt <= lastStart) return "started_without_change";
  return input.changedAt <= lastExpiry ? "expired_without_change" : null;
}
