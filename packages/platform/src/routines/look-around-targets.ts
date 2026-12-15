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
  }
}

export type LookAroundProposal = {
  target: LookAroundTargetKey;
  state: TaskProposalState;
  expiresAt: number;
};

/** Work running now that a look-around target led to. */
export type LookAroundOpenWork = { target: LookAroundTargetKey };

export type LookAroundProposalSkip =
  | "open_proposal"
  | "open_work"
  | "expired_without_change";

/**
 * Why not to propose `target` now, or null to go ahead. `changedAt` is when
 * the target last changed, as its place reports it; after an expired proposal
 * only a change made later than it expired is a reason to propose again. A
 * row still `open` past its time counts as expired, before any pass closes it.
 */
export function lookAroundProposalSkip(input: {
  target: LookAroundTargetKey;
  changedAt: number;
  now: number;
  proposals: readonly LookAroundProposal[];
  openWork: readonly LookAroundOpenWork[];
}): LookAroundProposalSkip | null {
  if (input.openWork.some((w) => w.target === input.target)) {
    return "open_work";
  }
  let lastExpiry: number | null = null;
  for (const proposal of input.proposals) {
    if (proposal.target !== input.target) continue;
    const expired =
      proposal.state === "expired" ||
      (proposal.state === "open" && input.now >= proposal.expiresAt);
    if (proposal.state === "open" && !expired) return "open_proposal";
    if (expired && (lastExpiry === null || proposal.expiresAt > lastExpiry)) {
      lastExpiry = proposal.expiresAt;
    }
  }
  return lastExpiry !== null && input.changedAt <= lastExpiry
    ? "expired_without_change"
    : null;
}
