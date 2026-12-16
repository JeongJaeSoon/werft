import type { SessionId } from "@werft-ai/contracts";
import {
  type OwnerFacts,
  planLaunches,
  type WaitingSession,
} from "./launch-order.ts";

/** A worker whose session left background work running, as a pass reads it. */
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
};

/** A seat handover asked of a worker and not taken back since. */
export type AskedHandover = {
  executionId: string;
  sessionId: SessionId;
  /** A poll told its worker: it stops, captures, and goes or stays. */
  told: boolean;
  /** How long ago it was asked, on the storage clock. */
  askedForMs: number;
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
  owners: readonly OwnerFacts[];
  /** Sessions that would launch had a slot been free. */
  waiting: readonly WaitingSession[];
  /** A worker idle for less still talks with its person, and is not asked. */
  idleMs: number;
  /** A waiting person asks only once they waited past this. */
  askAfterWaitMs: number;
  /** An ask no poll told its worker of counts as on its way this long. */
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
 * The workers a handover may be asked of, the longest idle first: no turn
 * open or queued, idle for `idleMs` at least, and not one that stayed.
 */
export function handoverCandidates<W extends BackgroundWorker>(
  workers: readonly W[],
  idleMs: number,
): W[] {
  return workers
    .filter((w) => !w.busy && !w.stayed && w.idleForMs >= idleMs)
    .sort(longestFirst((w) => w.idleForMs));
}

/**
 * Which idle workers are asked to stop their background work and give
 * their slot up. Only once no slot is free, and only for a session a person
 * waits on (`WaitingSession.personWaits`): the slots already on their way
 * back go to the front of the line first, as `planLaunches` orders it, and
 * each such session still left waiting past `askAfterWaitMs` asks one
 * worker, the longest idle first. An ask that stands counts as its slot
 * coming — one a poll told, and one not told yet for `untoldMs` — so no
 * second worker is asked for the same person. Sessions nobody waits on ask
 * nothing, however many stand in line, and neither does one whose last
 * launch gave its slot back for room (`returnedForRoom`). An ask not told
 * yet is taken back once it is wanted no more; one told is the worker's to
 * finish.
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
  const { launches: ahead } = planLaunches({
    seats: facts.returning,
    slotLimit: facts.slotLimit,
    ownerSharePercent: facts.ownerSharePercent,
    owners: facts.owners,
    waiting: facts.waiting,
    now: facts.now,
  });
  const served = new Set<string>(ahead.map((launch) => launch.sessionId));
  const left = facts.waiting.filter(
    (waits) =>
      waits.personWaits === true &&
      !served.has(waits.sessionId) &&
      !waits.returnedForRoom &&
      waits.waitedMs > facts.askAfterWaitMs,
  );
  const takers = [
    ...ahead.map((launch) => launch.sessionId),
    ...left.map((waits) => waits.sessionId),
  ];
  const told = facts.asked.length - untold.length;
  const need = Math.max(0, left.length - told);
  if (need === 0) return none(takers);
  // An ask older than `untoldMs` is left as it is: no slot is counted on
  // from it, and it is not asked again while it stands.
  const standing = untold
    .filter((ask) => ask.askedForMs <= facts.untoldMs)
    .sort(longestFirst((ask) => ask.askedForMs));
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
