import type { SessionId } from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import {
  type OwnerFacts,
  type PlannedLaunch,
  planLaunches,
  type WaitingSession,
} from "./launch-order.ts";

/** A turn that runs in a held slot, as a pass reads it. */
export type RunningTurn = {
  sessionId: SessionId;
  /** The turn's own owner and source. */
  owner: QueueOwnerKey;
  source: QueueSourceKey;
  /** How long the turn has run. */
  ranMs: number;
  /** Asked to yield already, and neither stopped nor declined since. */
  asked: boolean;
  /**
   * When its work was asked for: a turn that carries a yielded one on has
   * the first turn's of the chain, not the moment it was carried.
   */
  requestedAt: Date;
  /** Its session yielded a turn less than `yieldedRecentlyMs` ago. */
  yieldedRecently: boolean;
};

export type YieldFacts = {
  enabled: boolean;
  /** A turn is asked only once it ran past this: long work's turn time. */
  afterMs: number;
  /** A short session asks only once it waited past this. */
  askAfterWaitMs: number;
  holdMs: number;
  slotLimit: number;
  ownerSharePercent: number;
  /** Slots nobody holds. */
  free: number;
  /** Held slots already on their way back. */
  returning: number;
  owners: readonly OwnerFacts[];
  /** Sessions that would launch had a slot been free. */
  waiting: readonly WaitingSession[];
  turns: readonly RunningTurn[];
  now: Date;
};

export type YieldVerdict = {
  /** Sessions whose running turn is newly asked to yield. */
  ask: SessionId[];
  /** Sessions whose turn was asked and is no longer wanted to. */
  withdraw: SessionId[];
  /**
   * The waiting sessions the verdict gave a slot: a free one, one on its
   * way back, or one a turn is asked for. Whether each would launch is the
   * caller's to check; one that would not is left out and the verdict asked
   * again.
   */
  takers: SessionId[];
};

/**
 * Which running turns are asked to give their slot up. It asks the launch
 * order, and judges nothing of its own: the free slots and the ones on their
 * way back go to the front of the line first, and then, for each short
 * session still left waiting, a turn is asked whose slot the order would
 * give to another owner's were it free; the slot is that session's (see
 * `planLaunches`'s `entrusted`). A turn its own owner's session would take
 * the slot of is not asked: that is a turn's end's to settle. Turns asked
 * before are judged first, so an ask stands while it is still wanted; then
 * the owner running most gives a turn, one whose session did not yield
 * just now before one that did, and of those the work asked for last.
 * As many turns as short sessions left waiting, and never more. A short
 * session asks only once it waited past
 * `askAfterWaitMs`. Long work and turns carried back ask no turn: that
 * would trade one long turn for another. Nor does a session whose last
 * launch gave its slot back for room (`returnedForRoom`), as it asks no
 * idle worker to stop.
 */
export function yieldsWanted(facts: YieldFacts): YieldVerdict {
  const { slotLimit, ownerSharePercent, now } = facts;
  const asked = facts.turns.filter((turn) => turn.asked);
  const none = (takers: SessionId[] = []): YieldVerdict => ({
    ask: [],
    withdraw: asked.map((turn) => turn.sessionId),
    takers,
  });
  if (!facts.enabled || slotLimit === 0) return none();
  const { launches: ahead } = planLaunches({
    seats: facts.free + facts.returning,
    slotLimit,
    ownerSharePercent,
    owners: facts.owners,
    waiting: facts.waiting,
    now,
  });
  const served = new Set<string>(ahead.map((launch) => launch.sessionId));
  // Only a short session asks: a turn carried back or long work would trade
  // one long turn for another, and the slot a yield gives up is the short
  // session's it was asked for. A session that gave its slot back for room
  // just now takes a slot nobody holds, but no running turn is stopped for a
  // launch that likely waits for the same room again. Its wait is counted
  // from its place in line, as the line orders it, on the storage clock its
  // place in line was written on.
  const waitedEnough = (waits: WaitingSession) =>
    waits.waitedMs > facts.askAfterWaitMs;
  let left = facts.waiting.filter(
    (waits) =>
      !served.has(waits.sessionId) &&
      !waits.long &&
      waits.carriesYield !== true &&
      !waits.returnedForRoom &&
      waitedEnough(waits),
  );
  const takers = ahead.map((launch) => launch.sessionId);
  if (left.length === 0) return none(takers);
  const owners = new Map(facts.owners.map((o) => [o.owner, { ...o }]));
  const ownerOf = (owner: QueueOwnerKey) => {
    let found = owners.get(owner);
    if (found === undefined) {
      found = { owner, running: 0, releasedAt: null, lastSource: null };
      owners.set(owner, found);
    }
    return found;
  };
  const takes = (launch: PlannedLaunch) => {
    const owner = ownerOf(launch.owner);
    owner.running += 1;
    owner.lastSource = launch.source;
  };
  for (const launch of ahead) takes(launch);

  // A slot held under the hold time is not taken from anyone either way.
  const candidates = facts.turns.filter(
    (turn) => turn.ranMs > facts.afterMs && turn.ranMs >= facts.holdMs,
  );
  // Of two turns of one owner, only the owner's run count differs between
  // passes of the loop below, and it is the same for both. So each owner's
  // turns are sorted once, asked ones apart, and the loop compares the heads.
  const byAge = (a: RunningTurn, b: RunningTurn) =>
    Number(a.yieldedRecently) - Number(b.yieldedRecently) ||
    b.requestedAt.getTime() - a.requestedAt.getTime() ||
    (a.sessionId < b.sessionId ? -1 : 1);
  const byAgeFirst = [...candidates].sort(byAge);
  const lines: { turns: RunningTurn[]; at: number }[] = [];
  for (const wasAsked of [true, false]) {
    const ofOwner = new Map<QueueOwnerKey, RunningTurn[]>();
    for (const turn of byAgeFirst) {
      if (turn.asked !== wasAsked) continue;
      const line = ofOwner.get(turn.owner) ?? [];
      line.push(turn);
      ofOwner.set(turn.owner, line);
    }
    for (const turns of ofOwner.values()) lines.push({ turns, at: 0 });
  }
  const before = (a: RunningTurn, b: RunningTurn) =>
    Number(b.asked) - Number(a.asked) ||
    ownerOf(b.owner).running - ownerOf(a.owner).running ||
    byAge(a, b);
  // What `planLaunches` answers for a turn depends on its owner and source,
  // and on its session only when that session waits too; a turn turned down
  // stays so until a turn is chosen and the owners' counts move.
  const leftIds = new Set<string>(left.map((waits) => waits.sessionId));
  let turnedDown = new Map<QueueOwnerKey, Set<QueueSourceKey>>();
  const chosen: RunningTurn[] = [];
  while (left.length > 0) {
    let next: RunningTurn | undefined;
    let from: (typeof lines)[number] | undefined;
    for (const line of lines) {
      const head = line.turns[line.at];
      if (head === undefined) continue;
      if (next === undefined || before(head, next) < 0) {
        next = head;
        from = line;
      }
    }
    if (next === undefined || from === undefined) break;
    from.at += 1;
    const waitsToo = leftIds.has(next.sessionId);
    if (!waitsToo && turnedDown.get(next.owner)?.has(next.source) === true) {
      continue;
    }
    const {
      launches: [picked],
    } = planLaunches({
      seats: 1,
      slotLimit,
      ownerSharePercent,
      owners: [...owners.values()],
      waiting: left,
      vacate: {
        sessionId: next.sessionId,
        owner: next.owner,
        source: next.source,
        long: false,
        at: now,
        holdMs: facts.holdMs,
      },
    });
    if (
      picked === undefined ||
      picked.sessionId === next.sessionId ||
      picked.owner === next.owner
    ) {
      if (!waitsToo) {
        const sources = turnedDown.get(next.owner) ?? new Set<QueueSourceKey>();
        sources.add(next.source);
        turnedDown.set(next.owner, sources);
      }
      continue;
    }
    turnedDown = new Map();
    leftIds.delete(picked.sessionId);
    chosen.push(next);
    const gives = ownerOf(next.owner);
    gives.running = Math.max(0, gives.running - 1);
    gives.releasedAt = now;
    takes(picked);
    takers.push(picked.sessionId);
    left = left.filter((waits) => waits.sessionId !== picked.sessionId);
  }
  const wasChosen = new Set(chosen);
  return {
    ask: chosen.filter((turn) => !turn.asked).map((turn) => turn.sessionId),
    withdraw: asked
      .filter((turn) => !wasChosen.has(turn))
      .map((turn) => turn.sessionId),
    takers,
  };
}
