import type { SessionId } from "@werft-ai/contracts";
import {
  type OwnerFacts,
  planLaunches,
  type WaitingSession,
} from "./launch-order.ts";

/**
 * A worker that keeps its seat for a checkpoint it owes, as a pass reads it:
 * its session left background work running, or its saves keep failing.
 */
export type BackgroundWorker = {
  executionId: string;
  sessionId: SessionId;
  /** How long since its session's last turn ended, on the storage clock. */
  idleForMs: number;
  /** A turn is open or queued on its session. */
  busy: boolean;
  /**
   * It was told to stop since its last turn ended and stayed: its capture
   * failed, or it stops its background work for no one.
   */
  stayed: boolean;
  /**
   * It goes even without its last save, and may already: the store judges
   * when, by `UNSAVED_RULES`, so the idle time asked of the others is not
   * asked of it. Those that lose nothing are asked first.
   */
  unsaved: boolean;
};

/** A seat handover asked of a worker and not taken back since. */
export type AskedHandover = {
  executionId: string;
  sessionId: SessionId;
  /** A poll told its worker: it stops, captures, and goes or stays. */
  told: boolean;
  /**
   * How long ago it was last heard of, on the storage clock: since a poll
   * told its worker, and until then since it was asked.
   */
  heardForMs: number;
};

export type HandoverFacts<
  W extends BackgroundWorker = BackgroundWorker,
  A extends AskedHandover = AskedHandover,
> = {
  slotLimit: number;
  ownerSharePercent: number;
  /** Slots nobody holds. */
  free: number;
  /** Held slots on their way back by another way: workers going, turns parking. */
  returning: number;
  /**
   * Warm seats this pass could give: workers started ahead of any session.
   * They go to waiting people before any worker is asked, as `planLaunches`
   * gives them. Left out, none.
   */
  warm?: number;
  owners: readonly OwnerFacts[];
  /** Sessions that would launch had a slot been free. */
  waiting: readonly WaitingSession[];
  /** A worker idle for less still talks with its person, and is not asked. */
  idleMs: number;
  /** A waiting person asks only once they waited past this. */
  askAfterWaitMs: number;
  /** An ask counts as its slot on its way this long past when it was last heard of. */
  untoldMs: number;
  workers: readonly W[];
  asked: readonly A[];
  now: Date;
};

export type HandoverVerdict<
  W extends BackgroundWorker = BackgroundWorker,
  A extends AskedHandover = AskedHandover,
> = {
  /** The workers newly asked, the longest idle first. */
  ask: W[];
  /** The workers asked next, in order, when one of `ask` is refused. */
  spare: W[];
  /** Asks no poll has told yet that are no longer wanted. */
  withdraw: A[];
  /**
   * The waiting sessions the verdict gave a slot: one on its way back, or
   * one a worker is asked for. Whether each would launch is the caller's to
   * check; one that would not is left out and the verdict asked again.
   */
  takers: SessionId[];
};

const longestFirst = <T extends { executionId: string }>(
  ms: (item: T) => number,
) => {
  return (a: T, b: T) =>
    ms(b) - ms(a) ||
    (a.executionId < b.executionId
      ? -1
      : a.executionId > b.executionId
        ? 1
        : 0);
};

/**
 * The workers a handover may be asked of: no turn open or queued, idle for
 * `idleMs` at least, and not one that stayed. Those that would lose work
 * come last, and of each kind the longest idle first.
 */
export function handoverCandidates<W extends BackgroundWorker>(
  workers: readonly W[],
  idleMs: number,
): W[] {
  const longest = longestFirst((w: W) => w.idleForMs);
  return workers
    .filter((w) => !w.busy && !w.stayed)
    .filter((w) => w.unsaved || w.idleForMs >= idleMs)
    .sort((a, b) => Number(a.unsaved) - Number(b.unsaved) || longest(a, b));
}

/**
 * The warm seats a store said, as a count of seats: none for a value that is
 * not a finite number of zero or more, and whole seats only. A NaN or
 * negative count would leave the seats on their way back uncounted and ask
 * workers anyway, and an infinite one would seat every person and ask none.
 */
function warmSeats(warm: number | undefined): number {
  return warm !== undefined && Number.isFinite(warm) && warm > 0
    ? Math.floor(warm)
    : 0;
}

/**
 * Which idle workers are asked to stop their background work and give
 * their slot up. Only once no slot is free, and only for a session a person
 * waits on (`WaitingSession.awaitedByPerson`) or a routine's turn waits in
 * (`awaitedByRoutine`): the slots already on their way
 * back and the warm seats go to the front of the line first, as
 * `planLaunches` orders it (a warm seat to a person first, with no wait), and
 * each such session still left waiting past `askAfterWaitMs` asks one
 * worker, the longest idle first. An ask that stands counts as its slot
 * coming for `untoldMs` — from when it was asked, and again from when a
 * poll told its worker — so no second worker is asked for the same person
 * meanwhile. Past that the next worker is asked, so no one worker's capture
 * holds a person up for longer. Sessions nobody waits on ask nothing,
 * however many stand in line, and neither does one whose last launch gave
 * its slot back for room (`returnedForRoom`). An ask not told yet is taken
 * back once it is wanted no more; one told is the worker's to finish,
 * counted or not.
 */
export function seatHandoversWanted<
  W extends BackgroundWorker,
  A extends AskedHandover,
>(facts: HandoverFacts<W, A>): HandoverVerdict<W, A> {
  const untold = facts.asked.filter((ask) => !ask.told);
  const none = (takers: SessionId[] = []): HandoverVerdict<W, A> => ({
    ask: [],
    spare: [],
    withdraw: untold,
    takers,
  });
  if (facts.slotLimit === 0 || facts.free > 0) return none();
  const warm = warmSeats(facts.warm);
  const { launches: ahead } = planLaunches({
    seats: facts.returning + warm,
    slotLimit: facts.slotLimit,
    ownerSharePercent: facts.ownerSharePercent,
    owners: facts.owners,
    waiting: facts.waiting,
    now: facts.now,
    personFirst: warm,
  });
  const served = new Set<string>(ahead.map((launch) => launch.sessionId));
  const left = facts.waiting.filter(
    (waits) =>
      (waits.awaitedByPerson === true || waits.awaitedByRoutine === true) &&
      !served.has(waits.sessionId) &&
      !waits.returnedForRoom &&
      waits.waitedMs > facts.askAfterWaitMs,
  );
  const takers = [
    ...ahead.map((launch) => launch.sessionId),
    ...left.map((waits) => waits.sessionId),
  ];
  // An ask last heard of longer ago than `untoldMs` is left as it is: no
  // slot is counted on from it, and it is not asked again while it stands.
  const counted = facts.asked.filter((ask) => ask.heardForMs <= facts.untoldMs);
  const told = counted.filter((ask) => ask.told).length;
  const need = Math.max(0, left.length - told);
  if (need === 0) return none(takers);
  const standing = counted
    .filter((ask) => !ask.told)
    .sort(longestFirst((ask) => ask.heardForMs));
  const kept = new Set(standing.slice(0, need));
  const candidates = handoverCandidates(facts.workers, facts.idleMs);
  const count = Math.max(0, need - kept.size);
  return {
    ask: candidates.slice(0, count),
    spare: candidates.slice(count),
    withdraw: standing.filter((ask) => !kept.has(ask)),
    takers,
  };
}
