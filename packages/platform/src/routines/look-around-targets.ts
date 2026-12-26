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

/**
 * What is known of the changes made to a target, each by anyone but the
 * workspace's own Apps. A change whose time or maker is not certain is told
 * in `undated`, never left out.
 */
export type LookAroundTargetChange = {
  /** When the last one of a certain time was made; 0 for none. */
  at: number;
  /**
   * One mark of every one of no certain time, which another such change
   * moves; "" for none. Null when something of the target was not read.
   */
  undated: string | null;
};

export const LOOK_AROUND_CHANGE_UNREAD: LookAroundTargetChange = {
  at: 0,
  undated: null,
};

export type LookAroundProposal = {
  target: LookAroundTargetKey;
  state: TaskProposalState;
  expiresAt: number;
  /** When a person started its task; null when none opened. */
  startedAt: number | null;
  /** The target's `undated` when it was proposed; null when not known. */
  undated: string | null;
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
 * Why not to propose `target` now, or null to go ahead. After a proposal that
 * expired or was started, a change made since is a reason to propose again,
 * and so is one that may have been: "without change" is said only when every
 * change is known to be older. One not read leaves the target to the next
 * run. A row still `open` past its time counts as expired, before any pass
 * closes it.
 */
export function lookAroundProposalSkip(input: {
  target: LookAroundTargetKey;
  change: LookAroundTargetChange;
  now: number;
  proposals: readonly LookAroundProposal[];
  openWork: readonly LookAroundOpenWork[];
}): LookAroundProposalSkip | null {
  if (input.openWork.some((w) => w.target === input.target)) {
    return "open_work";
  }
  const { at, undated } = input.change;
  let since = Number.NEGATIVE_INFINITY;
  let lastStart = Number.NEGATIVE_INFINITY;
  // What was undated in each proposal that ended last.
  let seen: (string | null)[] = [];
  const ended = (when: number, proposal: LookAroundProposal) => {
    if (when > since) seen = [];
    if (when >= since) seen.push(proposal.undated);
    since = Math.max(since, when);
  };
  for (const proposal of input.proposals) {
    if (proposal.target !== input.target) continue;
    const expired =
      proposal.state === "expired" ||
      (proposal.state === "open" && input.now >= proposal.expiresAt);
    if (proposal.state === "open" && !expired) return "open_proposal";
    if (expired) ended(proposal.expiresAt, proposal);
    if (proposal.startedAt !== null) {
      lastStart = Math.max(lastStart, proposal.startedAt);
      ended(proposal.startedAt, proposal);
    }
  }
  if (at > since) return null;
  if (undated === null) return "change_unread";
  if (undated !== "" && seen.some((then) => then !== undated)) return null;
  return at <= lastStart ? "started_without_change" : "expired_without_change";
}
