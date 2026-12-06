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
  const rank = (candidate: C) =>
    candidate.priorityClass === null
      ? CLASS_RANK.called
      : // A class this image does not know goes last.
        (CLASS_RANK[candidate.priorityClass] ?? Number.MAX_SAFE_INTEGER);
  const turnsOut = (candidate: C) =>
    candidate.requester === null ? 0 : (out.get(candidate.requester) ?? 0);
  return [...candidates].sort(
    (a, b) => rank(a) - rank(b) || turnsOut(a) - turnsOut(b) || a.seq - b.seq,
  );
}

/**
 * The slots of the installation's `slots` that turns no person called and
 * every judgment may fill together. The rest, a quarter and at least one, is
 * kept for called turns: a running turn is never cut, so without a slot kept
 * a mention would wait behind turns of up to two minutes.
 */
export const uncalledSlots = (slots: number) => Math.floor((slots * 3) / 4);

/** The slots taken now: running turns, judging batches and judged threads. */
export type SlotsInUse = {
  total: number;
  /** Of `total`, those not of a called turn: judgments included. */
  uncalled: number;
};

/** What asks for a slot: a turn by its class, or a judgment. */
export type SlotWork =
  | { kind: "turn"; priorityClass: ConversationTurnPriorityClass | null }
  | {
      kind: "judgment";
      /** Called turns that could be handed out now, still waiting. */
      calledWaiting: number;
    };

const called = (priorityClass: ConversationTurnPriorityClass | null) =>
  priorityClass === null || priorityClass === "called";

/**
 * Whether `work` may take a slot now. A called turn takes any free slot;
 * other turns and judgments only within `uncalledSlots`; and a judgment, taken
 * apart from the turns' lease, leaves the free slots to the called turns
 * waiting for them, as a lease would hand those out first.
 */
export function slotFree(
  work: SlotWork,
  inUse: SlotsInUse,
  slots: number,
): boolean {
  if (inUse.total >= slots) return false;
  if (work.kind === "turn" && called(work.priorityClass)) return true;
  if (inUse.uncalled >= uncalledSlots(slots)) return false;
  return work.kind === "turn" || inUse.total + work.calledWaiting < slots;
}

/**
 * The candidates a lease may hand out now, in `leaseOrder`: those with a slot
 * free for their class. However many turns a requester has out, with slots
 * free all their turns go, and with too few the order decides who waits.
 */
export function leaseChoices<C extends LeaseCandidate>(
  candidates: readonly C[],
  out: ReadonlyMap<string, number>,
  inUse: SlotsInUse,
  slots: number,
): C[] {
  return leaseOrder(
    candidates.filter((candidate) =>
      slotFree(
        { kind: "turn", priorityClass: candidate.priorityClass },
        inUse,
        slots,
      ),
    ),
    out,
  );
}
