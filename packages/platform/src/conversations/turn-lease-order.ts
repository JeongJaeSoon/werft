import type { ConversationTurnPriorityClass } from "@werft-ai/contracts";

/**
 * A waiting turn a lease may hand out now: the first one a whole lease still
 * fits, of a topic with no turn out.
 */
export type LeaseCandidate = {
  /**
   * Null on a turn an API image from before the class was kept queued: read
   * as `called`, so a person's mention is never put behind for it.
   */
  priorityClass: ConversationTurnPriorityClass | null;
  /** Who the turn is for, as `leaseRequester` names them; null on such a turn. */
  requester: string | null;
  /** The order queued: the smaller has waited longer. */
  seq: number;
};

/** One requester, as a lease counts their turns out. */
export const leaseRequester = (kind: string, id: string) => `${kind}:${id}`;

const CLASS_RANK: Record<ConversationTurnPriorityClass, number> = {
  called: 0,
  engaged: 1,
  overheard: 2,
  scheduled: 3,
};

/** Where a candidate's class goes in `leaseOrder`: the lower, the sooner. */
export const leaseClassRank = (candidate: LeaseCandidate): number =>
  candidate.priorityClass === null
    ? CLASS_RANK.called
    : // A class this image does not know goes last.
      (CLASS_RANK[candidate.priorityClass] ?? Number.MAX_SAFE_INTEGER);

/**
 * The candidates in the order a lease tries them: who waits on the turn
 * first (`called`, `engaged`, `overheard`), then the requester with the
 * fewest turns out now, then the turn queued first. `out` counts each
 * requester's turns out; one not in it, and a turn with no requester, has
 * none. The candidates are not changed.
 */
export function leaseOrder<C extends LeaseCandidate>(
  candidates: readonly C[],
  out: ReadonlyMap<string, number>,
): C[] {
  const turnsOut = (candidate: C) =>
    candidate.requester === null ? 0 : (out.get(candidate.requester) ?? 0);
  return [...candidates].sort(
    (a, b) =>
      leaseClassRank(a) - leaseClassRank(b) ||
      turnsOut(a) - turnsOut(b) ||
      a.seq - b.seq,
  );
}
