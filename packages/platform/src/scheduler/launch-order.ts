import {
  QUEUE_LONG_SESSION_SEC_DEFAULT,
  QUEUE_LONG_SHARE_PERCENT_DEFAULT,
  QUEUE_LONG_TURN_SEC_DEFAULT,
  QUEUE_OWNER_SHARE_PERCENT_DEFAULT,
  QUEUE_SLOT_HOLD_SEC_DEFAULT,
  type SessionId,
  TURN_YIELD_AFTER_SEC_DEFAULT,
  TURN_YIELD_ENABLED_DEFAULT,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";

/**
 * The numbers the seat rules are tuned with, in one place: a measurement
 * that moves one changes its value here and nothing else.
 */
export const SEAT_RULES = {
  /**
   * How much earlier a person's line counts between owners who run the
   * same: a tie-break, not a rank, and bounded, so who it passes is finite.
   */
  humanTieAdvanceMs: 120_000,
  /**
   * The percent of the slots from which an owner counts as running many,
   * before the floor of one slot: what applies until an installation saves
   * its own.
   */
  ownerSharePercent: QUEUE_OWNER_SHARE_PERCENT_DEFAULT,
  /** How long a slot is kept before its session competes for it again. */
  slotHoldSec: QUEUE_SLOT_HOLD_SEC_DEFAULT,
  /** The part of the slots long work is newly given. */
  longSharePercent: QUEUE_LONG_SHARE_PERCENT_DEFAULT,
  /** A turn open this long holds its slot as long work. */
  longTurnSec: QUEUE_LONG_TURN_SEC_DEFAULT,
  /** A session whose turns ran this long in the window is long work. */
  longSessionSec: QUEUE_LONG_SESSION_SEC_DEFAULT,
  /** The window a session's run time is summed over. */
  longSessionWindowSec: 86_400,
  /** Whether a turn that ran long is asked to give its slot up. */
  turnYieldEnabled: TURN_YIELD_ENABLED_DEFAULT,
  /** How long a turn runs before it may be asked to. */
  turnYieldAfterSec: TURN_YIELD_AFTER_SEC_DEFAULT,
  /**
   * How long a slot a turn yielded is kept for the short session it was
   * asked for, and the turn keeps its place in the long share ahead of
   * those back over it: about one scheduler pass.
   */
  yieldEntrustMs: 30_000,
} as const;

const slotsOf = (slotLimit: number, percent: number) =>
  Math.max(1, Math.floor((slotLimit * percent) / 100));

/**
 * The slots from which an owner counts as running many: at a turn's end its
 * session hands its slot at once to an owner running fewer.
 */
export function ownerThreshold(
  slotLimit: number,
  percent: number = SEAT_RULES.ownerSharePercent,
): number {
  return slotsOf(slotLimit, percent);
}

/** The slots long work is newly given while it holds fewer. */
export function longShare(
  slotLimit: number,
  sharePercent: number = SEAT_RULES.longSharePercent,
): number {
  return slotsOf(slotLimit, sharePercent);
}

/** A session waiting for a slot, as the line reads it. */
export type WaitingSession = {
  sessionId: SessionId;
  /** Its first queued turn's owner and source. */
  owner: QueueOwnerKey;
  source: QueueSourceKey;
  /** Its first queued turn's place in line. */
  since: Date;
  /** When the session last gave a slot back; null when it never held one. */
  releasedAt: Date | null;
  /** Its turns ran past the long-session time in the window. */
  long: boolean;
  /**
   * Its last launch gave its slot back after waiting for room, less than
   * `ROOM_WAIT_BEFORE_SLOT_RETURN_MS` ago.
   */
  returnedForRoom?: boolean;
  /**
   * It waits to carry on a long turn that gave its slot up, and the line
   * counts it as long work while it waits. Such a turn keeps its place in
   * the long share until it is back: it is not held to the share and a pick
   * of it counts no new long work. Only as many keep a place as the long
   * slots held leave, first in line first: the rest, back into a share long
   * work filled while they were away, are long work like any other while
   * anyone else is in line (`yieldReturnWaits`). Not while
   * `returnedForRoom`.
   */
  carriesYield?: boolean;
  /**
   * The slot it last gave back was given up by the turn it carries on:
   * `releasedAt` is that yield's, not a later launch's (a restore that
   * failed and backed off).
   */
  gaveSlotByYield?: boolean;
};

/**
 * A session that gave its slot up by a yield within `yieldEntrustMs` of
 * `now`: the slot is still the short session's it was asked for.
 */
export function yieldedJustNow(session: WaitingSession, now: Date): boolean {
  return (
    session.carriesYield === true &&
    session.gaveSlotByYield === true &&
    session.releasedAt !== null &&
    now.getTime() - session.releasedAt.getTime() <= SEAT_RULES.yieldEntrustMs
  );
}

/** The seats a line's yields of the last `yieldEntrustMs` keep for short sessions. */
export function entrustedSeats(
  waiting: readonly WaitingSession[],
  now: Date,
): number {
  return waiting.filter((session) => yieldedJustNow(session, now)).length;
}

/**
 * Whether a turn back over the long share is passed over. Putting long work
 * back is an order among those that wait: with no one else in line it takes
 * a slot nobody holds. `othersInLine` is the sessions in line besides it,
 * whatever they wait to run. The line's order and a reservation under its
 * lock both ask this.
 */
export function yieldReturnWaits(othersInLine: number): boolean {
  return othersInLine === 0;
}

// A session that gave its slot back for room just now asked no turn to
// yield, so a slot a yield keeps is not its: in the long share's terms it
// may carry a yielded turn on that the mark stopped counting as one.
const isShort = (session: {
  long: boolean;
  carriesYield?: boolean;
  returnedForRoom?: boolean;
}) =>
  !session.long &&
  session.carriesYield !== true &&
  session.returnedForRoom !== true;

/** What the line knows of one owner that waits or runs. */
export type OwnerFacts = {
  owner: QueueOwnerKey;
  /** Slots held for sessions whose first unfinished turn is this owner's. */
  running: number;
  /** When a launch reserved for this owner last gave its slot back. */
  releasedAt: Date | null;
  /** The source this owner's latest launch was reserved for. */
  lastSource: QueueSourceKey | null;
};

/**
 * A session that holds a slot, asked about as if it gave it back at `at`:
 * its owner runs one fewer and is in line from `at`, and the session waits
 * from `at` behind every other. Within `holdMs` of `at` no seat is traded
 * between owners who would then run the same, and another session of the
 * same owner is a candidate only once it has waited `holdMs`. A long
 * session's slot is one fewer held by long work.
 */
export type Vacate = {
  sessionId: SessionId;
  owner: QueueOwnerKey;
  source: QueueSourceKey;
  at: Date;
  holdMs: number;
  long: boolean;
};

export type PlannedLaunch = {
  sessionId: SessionId;
  owner: QueueOwnerKey;
  source: QueueSourceKey;
  /** Its owner already ran `ownerThreshold` slots when it was picked. */
  ownerRunsMany: boolean;
  long: boolean;
  /** It carries on a yielded long turn back into the place it kept. */
  carriesYield?: boolean;
  /**
   * Its place is one no long slot left it (`yieldReturnWaits`): it takes a
   * slot nobody holds, and none is asked for on its account.
   */
  freeSlotOnly?: boolean;
};

export type LaunchPlan = {
  launches: PlannedLaunch[];
  /** Long work passed over because long work holds its share. */
  heldBack: SessionId[];
};

const isPerson = (owner: QueueOwnerKey) => owner.startsWith("user:");

const later = (a: Date, b: Date | null) => (b !== null && b > a ? b : a);

/**
 * The order free slots go in, up to `seats` of them. Each pick is the owner
 * running fewest, then the one in line longest — from its oldest wait or
 * the last time it gave a slot back, whichever is later, a person's earlier
 * by `SEAT_RULES.humanTieAdvanceMs` — then by key; within that owner the
 * source after the one it was last picked for, and in that source the
 * session in line longest. Every pick counts as one more run by its owner.
 * While long work holds its share, long sessions are passed over and hold
 * up no one behind them. The first `entrusted` seats are picked so among
 * the short sessions alone while any waits.
 */
export function planLaunches(input: {
  seats: number;
  slotLimit: number;
  /** The installation's percent for `ownerThreshold`; left out, `SEAT_RULES`'s. */
  ownerSharePercent?: number;
  /** As `ownerSharePercent`, for long work. */
  longSharePercent?: number;
  /** Long work held slots and yielded turns not yet back; left out, none. */
  longRunning?: number;
  /**
   * Of `longRunning`, the held slots. Left out, `longRunning` less the
   * sessions in `waiting` that carry a yielded turn on: a line read short
   * of some of them passes it.
   */
  longHeld?: number;
  owners: readonly OwnerFacts[];
  waiting: readonly WaitingSession[];
  /**
   * Sessions in line that `waiting` leaves out: those a pass read before
   * this page, or a read cut short. Left out, none.
   */
  othersInLine?: number;
  vacate?: Vacate;
  /**
   * The pass's clock, for the yields of the last `yieldEntrustMs`; left
   * out, no yield is that recent.
   */
  now?: Date;
  /**
   * The first seats, which go to short sessions while any waits; left out,
   * `entrustedSeats` of `waiting`.
   */
  entrusted?: number;
}): LaunchPlan {
  const threshold = ownerThreshold(input.slotLimit, input.ownerSharePercent);
  const longSlots = longShare(input.slotLimit, input.longSharePercent);
  let longRunning = input.longRunning ?? 0;
  const inLine = (
    a: { line: Date; sessionId: string },
    b: { line: Date; sessionId: string },
  ) =>
    a.line.getTime() - b.line.getTime() ||
    (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
  const { now } = input;
  const justNow = (session: WaitingSession) =>
    now !== undefined && yieldedJustNow(session, now);
  const entrusted =
    input.entrusted ??
    (now === undefined ? 0 : entrustedSeats(input.waiting, now));
  // A turn that yielded just now holds its place in the long share ahead
  // of every other: those back over a share long work filled while they
  // were away take no long slot its yield left.
  const carriers = input.waiting
    .filter((session) => session.carriesYield === true)
    .map((session) => ({
      sessionId: session.sessionId,
      line: later(session.since, session.releasedAt),
      justNow: justNow(session),
    }))
    .sort((a, b) => Number(b.justNow) - Number(a.justNow) || inLine(a, b));
  let longHeld = input.longHeld ?? Math.max(0, longRunning - carriers.length);
  const facts = new Map(
    input.owners.map((owner) => [owner.owner, { ...owner }]),
  );
  const factsOf = (owner: QueueOwnerKey) => {
    let found = facts.get(owner);
    if (found === undefined) {
      found = { owner, running: 0, releasedAt: null, lastSource: null };
      facts.set(owner, found);
    }
    return found;
  };
  const { vacate } = input;
  if (vacate?.long) {
    longRunning = Math.max(0, longRunning - 1);
    longHeld = Math.max(0, longHeld - 1);
  }
  // What the long share judges is new long work: not a turn coming back to
  // its place. A turn out of line (a restore backoff, a pause, its budget)
  // is not counted, and long work may fill its place meanwhile. The long
  // slots nobody holds are the places left, and the turns that yielded
  // first take them; the rest wait as long work. Counting a waiting turn as
  // holding its own place would leave no place to any once more yielded
  // than the share has slots. With no place left, the one turn in a line of
  // no one else comes back all the same: nothing waits that it is put
  // behind.
  const places = Math.max(0, longSlots - longHeld);
  // A session asking to keep its slot has its next turn waiting too.
  const alone =
    places === 0 &&
    !yieldReturnWaits(
      input.waiting.length -
        1 +
        (input.othersInLine ?? 0) +
        (vacate === undefined ? 0 : 1),
    );
  const kept = new Set(
    carriers.slice(0, alone ? 1 : places).map((carrier) => carrier.sessionId),
  );
  let waiting = input.waiting.map((session) => ({
    ...session,
    long:
      session.carriesYield === true
        ? !kept.has(session.sessionId)
        : session.long,
    line: later(session.since, session.releasedAt),
  }));
  if (vacate !== undefined) {
    const mine = factsOf(vacate.owner);
    mine.running = Math.max(0, mine.running - 1);
    mine.releasedAt = later(vacate.at, mine.releasedAt);
    const heldBack = vacate.at.getTime() - vacate.holdMs;
    waiting = waiting.filter((session) => {
      if (session.sessionId === vacate.sessionId) return false;
      if (session.owner === vacate.owner) {
        return session.line.getTime() <= heldBack;
      }
      const other = factsOf(session.owner);
      return !(
        other.running === mine.running &&
        other.releasedAt !== null &&
        other.releasedAt.getTime() > heldBack
      );
    });
    waiting.push({
      sessionId: vacate.sessionId,
      owner: vacate.owner,
      source: vacate.source,
      since: vacate.at,
      releasedAt: vacate.at,
      long: vacate.long,
      line: vacate.at,
    });
  }
  const byOwner = new Map<QueueOwnerKey, typeof waiting>();
  for (const session of waiting) {
    const line = byOwner.get(session.owner) ?? [];
    line.push(session);
    byOwner.set(session.owner, line);
  }
  const ownerLine = (owner: QueueOwnerKey, sessions: typeof waiting) => {
    let oldest = Number.POSITIVE_INFINITY;
    for (const session of sessions) {
      oldest = Math.min(oldest, session.line.getTime());
    }
    const released = factsOf(owner).releasedAt?.getTime() ?? oldest;
    return (
      Math.max(oldest, released) -
      (isPerson(owner) ? SEAT_RULES.humanTieAdvanceMs : 0)
    );
  };

  const planned: PlannedLaunch[] = [];
  const passedOver: SessionId[] = [];
  const holdBackLongWork = () => {
    if (longRunning < longSlots) return;
    for (const [key, sessions] of byOwner) {
      const short = sessions.filter((session) => !session.long);
      if (short.length === sessions.length) continue;
      for (const session of sessions) {
        if (session.long) passedOver.push(session.sessionId);
      }
      if (short.length === 0) byOwner.delete(key);
      else byOwner.set(key, short);
    }
  };
  // A slot a turn yielded is the short session's it was asked for: no turn
  // carried back and no long work takes it while a short session waits.
  const shortLine = () => {
    const short = new Map<QueueOwnerKey, typeof waiting>();
    for (const [owner, sessions] of byOwner) {
      const mine = sessions.filter(isShort);
      if (mine.length > 0) short.set(owner, mine);
    }
    return short;
  };
  while (planned.length < input.seats) {
    holdBackLongWork();
    if (byOwner.size === 0) break;
    const short = planned.length < entrusted ? shortLine() : null;
    const line = short !== null && short.size > 0 ? short : byOwner;
    let best: { owner: QueueOwnerKey; running: number; line: number } | null =
      null;
    for (const [owner, sessions] of line) {
      const candidate = {
        owner,
        running: factsOf(owner).running,
        line: ownerLine(owner, sessions),
      };
      if (
        best === null ||
        candidate.running < best.running ||
        (candidate.running === best.running &&
          (candidate.line < best.line ||
            (candidate.line === best.line && candidate.owner < best.owner)))
      ) {
        best = candidate;
      }
    }
    if (best === null) break;
    const owner = factsOf(best.owner);
    const sessions = line.get(best.owner) ?? [];
    const sources = [...new Set(sessions.map((s) => s.source))].sort();
    const last = owner.lastSource;
    const source =
      last === null
        ? ([...sessions].sort(inLine)[0]?.source ?? sources[0])
        : (sources.find((s) => s > last) ?? sources[0]);
    const [next] = sessions.filter((s) => s.source === source).sort(inLine);
    if (next === undefined) break;
    planned.push({
      sessionId: next.sessionId,
      owner: next.owner,
      source: next.source,
      ownerRunsMany: owner.running >= threshold,
      long: next.long,
      ...(kept.has(next.sessionId)
        ? { carriesYield: true, ...(alone ? { freeSlotOnly: true } : {}) }
        : {}),
    });
    if (next.long) longRunning += 1;
    owner.running += 1;
    owner.lastSource = next.source;
    const rest = (byOwner.get(best.owner) ?? []).filter((s) => s !== next);
    if (rest.length === 0) byOwner.delete(best.owner);
    else byOwner.set(best.owner, rest);
  }
  return { launches: planned, heldBack: passedOver };
}
