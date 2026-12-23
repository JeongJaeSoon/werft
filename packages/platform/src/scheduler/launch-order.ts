import {
  QUEUE_LONG_TURN_SEC_DEFAULT,
  QUEUE_OWNER_SHARE_PERCENT_DEFAULT,
  QUEUE_SLOT_HOLD_SEC_DEFAULT,
  type RequesterAuth,
  type RequesterKind,
  type SessionId,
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
  /**
   * A session whose last turn ran this long is long work, and a running
   * turn past it is one a yield may be asked of: the turn that yields is
   * then carried on as long work, never as short work that asks again.
   */
  longTurnSec: QUEUE_LONG_TURN_SEC_DEFAULT,
  /** A last turn that ended longer ago than this tells nothing. */
  longWorkWindowSec: 86_400,
  /** Whether a turn that ran long is asked to give its slot up. */
  turnYieldEnabled: TURN_YIELD_ENABLED_DEFAULT,
  /**
   * How long a short session waits before a running turn is asked for it:
   * a slot a turn's end gives back meanwhile stops no one.
   */
  yieldAskAfterWaitMs: 10_000,
  /**
   * How long a session that yielded stands behind the others a yield may
   * be asked of: a yield spread over owners' work, not piled on one.
   */
  yieldedRecentlyMs: 30 * 60_000,
  /**
   * How long a slot a turn yielded is kept for the short session it was
   * asked for, and one a seat handover gave back for a waiting person:
   * about one scheduler pass.
   */
  yieldEntrustMs: 30_000,
  /**
   * How long a seat handover counts as a slot on its way back with nothing
   * more heard of it: from the ask until a poll tells its worker, and from
   * then until the slot is back. A worker that does not poll, an older
   * gateway that knows no handover, or a capture that takes longer holds no
   * waiting person up past it: the next worker is asked.
   */
  handoverUntoldMs: 120_000,
  /**
   * How long a session nobody is marked as waiting on stands in line before
   * a seat kept for a person is its too: well past one handover's capture,
   * so a person still comes first while it runs, and work no person waits on
   * is not passed over for good while marked sessions keep coming.
   */
  personSeatOpensAfterMs: 5 * 60_000,
} as const;

/**
 * The requester kind of a turn another app's bot started. No person waits
 * on it, so its session stands in line as long work does: behind every turn
 * a person or a key waits on, asking no running turn to yield.
 */
export const BOT_STARTED_REQUESTER_KIND = "slack_bot" satisfies RequesterKind;

/**
 * The credential of a turn a wait woke. No person waits on it either, so
 * it stands in line as a bot's turn does.
 */
export const WAIT_WOKEN_REQUESTER_METHOD =
  "wait" satisfies RequesterAuth["method"];

/** Whether a turn's requester stands in line as long work however short. */
export function startedWithNoOneWaiting(turn: {
  requesterKind: string | null;
  requesterAuth: unknown;
}): boolean {
  const auth = turn.requesterAuth;
  return (
    turn.requesterKind === BOT_STARTED_REQUESTER_KIND ||
    (typeof auth === "object" &&
      auth !== null &&
      (auth as { method?: unknown }).method === WAIT_WOKEN_REQUESTER_METHOD)
  );
}

/**
 * The slots from which an owner counts as running many: at a turn's end its
 * session hands its slot at once to an owner running fewer.
 */
export function ownerThreshold(
  slotLimit: number,
  percent: number = SEAT_RULES.ownerSharePercent,
): number {
  return Math.max(1, Math.floor((slotLimit * percent) / 100));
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
  /**
   * How long it has waited from the later of `since` and `releasedAt`, on
   * the storage clock.
   */
  waitedMs: number;
  /**
   * Its last turn ran the long-turn time, within the window, or a bot or a
   * wait started its first queued turn (`startedWithNoOneWaiting`).
   */
  long: boolean;
  /**
   * Its last launch gave its slot back after waiting for room, less than
   * `ROOM_WAIT_BEFORE_SLOT_RETURN_MS` ago.
   */
  returnedForRoom?: boolean;
  /**
   * It waits to carry on a long turn that gave its slot up: back once no
   * short session waits, ahead of other long work (`lineOrderOf`). Not while
   * `returnedForRoom`.
   */
  carriesYield?: boolean;
  /**
   * The slot it last gave back was given up by the turn it carries on:
   * `releasedAt` is that yield's, not a later launch's (a restore that
   * failed and backed off).
   */
  gaveSlotByYield?: boolean;
  /**
   * A person waits on one of its queued turns: one they sent this session,
   * or one their own message handed on to it (`personWaitsOnTurn`). No key,
   * bot, routine or the agent's own work, and no turn carried on.
   */
  awaitedByPerson?: boolean;
  /**
   * A queued turn of it is a routine's, look-around runs aside: it asks an
   * idle worker for its seat as a person's does, and changes no order.
   */
  awaitedByRoutine?: boolean;
};

/**
 * Where a waiting session stands ahead of the line's own order, lowest
 * first: short work, then a session back to carry on a turn that gave its
 * slot up, then other long work. A session that carries one on is that
 * whatever else it has queued, a person's turn ahead of the carried one
 * included. A session whose last launch gave its slot back for room stands
 * behind all of them while `returnedForRoom`: its Pod just found no node,
 * and it must not take back the slot it gave up for the line. `planLaunches`
 * picks by it and the line is read by it (`readLineFacts`), so both go by
 * this one answer.
 */
export function lineOrderOf(session: {
  long: boolean;
  carriesYield?: boolean;
  returnedForRoom?: boolean;
}): number {
  if (session.returnedForRoom === true) return 3;
  if (session.carriesYield === true) return 1;
  return session.long ? 2 : 0;
}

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
 * session waits there as long work: behind every short session in line, and
 * behind every session back to carry a yielded turn on.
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
};

export type LaunchPlan = { launches: PlannedLaunch[] };

export const isPerson = (owner: QueueOwnerKey) => owner.startsWith("user:");

/**
 * Whether a launch's worker is a person's work: the owner it was reserved
 * for is a person, by the line's own `isPerson`. A launch reserved before
 * its owner was kept counts as a person's, so nothing a person may wait on
 * is put behind background work.
 */
export function launchForPerson(
  owner: QueueOwnerKey | null | undefined,
): boolean {
  return owner == null || isPerson(owner);
}

const later = (a: Date, b: Date | null) => (b !== null && b > a ? b : a);

/**
 * The order free slots go in, up to `seats` of them. Each pick is the owner
 * running fewest, then the one in line longest — from its oldest wait or
 * the last time it gave a slot back, whichever is later, a person's earlier
 * by `SEAT_RULES.humanTieAdvanceMs` — then by key; within that owner the
 * source after the one it was last picked for, and in that source the
 * session in line longest. Every pick counts as one more run by its owner.
 * Each pick is among the sessions `lineOrderOf` puts first of those left:
 * short work while any waits, then the sessions back to carry a yielded
 * turn on, and other long work takes the seats they leave; a session that
 * just gave its slot back for room takes only the seats all of them leave.
 * The first `entrusted` seats are picked among the short sessions that
 * could have asked for a yield while any waits, and the `personFirst` seats
 * after them among the sessions a person waits on, or that waited
 * `SEAT_RULES.personSeatOpensAfterMs`, while any waits, by the same order.
 * Neither keeps a seat empty: with none of those waiting, it goes by the
 * line.
 */
export function planLaunches(input: {
  seats: number;
  slotLimit: number;
  /** The installation's percent for `ownerThreshold`; left out, `SEAT_RULES`'s. */
  ownerSharePercent?: number;
  owners: readonly OwnerFacts[];
  waiting: readonly WaitingSession[];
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
  /**
   * The seats after the entrusted ones, which go to sessions a person waits
   * on while any waits: the slots a handover gave back and the warm seats.
   * Left out, none.
   */
  personFirst?: number;
}): LaunchPlan {
  const threshold = ownerThreshold(input.slotLimit, input.ownerSharePercent);
  const inLine = (
    a: { line: Date; sessionId: string },
    b: { line: Date; sessionId: string },
  ) =>
    a.line.getTime() - b.line.getTime() ||
    (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
  const { now } = input;
  const entrusted =
    input.entrusted ??
    (now === undefined ? 0 : entrustedSeats(input.waiting, now));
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
  let waiting = input.waiting.map((session) => ({
    ...session,
    order: lineOrderOf(session),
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
      waitedMs: 0,
      long: vacate.long,
      order: lineOrderOf(vacate),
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
  const SHORT = lineOrderOf({ long: false });
  const personFirst = input.personFirst ?? 0;
  type Waiting = (typeof waiting)[number];
  // Of the sessions `keep` takes, those `lineOrderOf` puts first.
  const lineOf = (keep: (session: Waiting) => boolean) => {
    let first = Number.POSITIVE_INFINITY;
    for (const sessions of byOwner.values()) {
      for (const session of sessions) {
        if (keep(session)) first = Math.min(first, session.order);
      }
    }
    const found = new Map<QueueOwnerKey, typeof waiting>();
    for (const [owner, sessions] of byOwner) {
      const mine = sessions.filter((s) => s.order === first && keep(s));
      if (mine.length > 0) found.set(owner, mine);
    }
    return found;
  };
  // A slot a turn yielded is the short session's it was asked for, and one
  // handed over is a waiting person's. A session that gave its slot back for
  // room just now asked for neither, and would wait for room again.
  const aheadFor = (seat: number): ((session: Waiting) => boolean) | null => {
    if (seat < entrusted) {
      return (s) => s.order === SHORT && s.returnedForRoom !== true;
    }
    if (seat < entrusted + personFirst) {
      return (s) =>
        (s.awaitedByPerson === true ||
          s.waitedMs >= SEAT_RULES.personSeatOpensAfterMs) &&
        s.returnedForRoom !== true;
    }
    return null;
  };
  while (planned.length < input.seats) {
    if (byOwner.size === 0) break;
    const ahead = aheadFor(planned.length);
    const asked = ahead === null ? null : lineOf(ahead);
    const line = asked !== null && asked.size > 0 ? asked : lineOf(() => true);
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
    });
    owner.running += 1;
    owner.lastSource = next.source;
    const rest = (byOwner.get(best.owner) ?? []).filter((s) => s !== next);
    if (rest.length === 0) byOwner.delete(best.owner);
    else byOwner.set(best.owner, rest);
  }
  return { launches: planned };
}
