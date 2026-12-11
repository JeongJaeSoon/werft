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

/** The cells taken now: running turns, judging batches and judged threads. */
export type CellsInUse = { total: number };

/** What asks for a cell: a turn, or a judgment. */
export type CellWork =
  | { kind: "turn" }
  | {
      kind: "judgment";
      /** Called and engaged turns a lease could hand out now, waiting. */
      waitingAhead: number;
    };

/**
 * Whether `work` may take a cell now. A turn of any class takes any free
 * cell: none is kept back, and who goes first when cells run short is
 * `leaseOrder`'s. A judgment, taken apart from the turns' lease, leaves the
 * free cells to the called and engaged turns waiting for them: a person who
 * called the agent, or replied in a thread it is in, goes before a judgment.
 * An overheard turn keeps none from it.
 */
export function cellFree(
  work: CellWork,
  inUse: CellsInUse,
  cells: number,
): boolean {
  const left = work.kind === "judgment" ? work.waitingAhead : 0;
  return inUse.total + left < cells;
}

/**
 * The candidates a lease may hand out now, in `leaseOrder`: all of them while
 * a cell is free, none while every cell is taken. However many turns a
 * requester has out, with cells free all their turns go, and with too few the
 * order decides who waits: a called turn takes the next free cell first.
 */
export function leaseChoices<C extends LeaseCandidate>(
  candidates: readonly C[],
  out: ReadonlyMap<string, number>,
  inUse: CellsInUse,
  cells: number,
): C[] {
  return cellFree({ kind: "turn" }, inUse, cells)
    ? leaseOrder(candidates, out)
    : [];
}
