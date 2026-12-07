import type { SessionId } from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import type { SeatSettings } from "../workers/ports/worker-unit-of-work.ts";
import {
  entrustedSeats,
  type OwnerFacts,
  ownerThreshold,
  planLaunches,
  type WaitingSession,
} from "./launch-order.ts";

/**
 * How long a session keeps its slot before a turn's end may take it: the
 * one place the hold time is read. Today the installation's setting as it
 * is; the setting is the most it will ever be.
 */
export function holdSecondsFor(
  settings: Pick<SeatSettings, "slotHoldSec">,
): number {
  return settings.slotHoldSec;
}

/** What a turn's end knows when its session asks to keep its slot. */
export type TurnEndFacts = {
  slotLimit: number;
  ownerSharePercent: number;
  longSharePercent: number;
  /**
   * Long work the line counts: held slots that are long work, this one
   * included when it is, and yielded turns not yet back.
   */
  longRunning: number;
  /** Of `longRunning`, the held slots; left out, as `planLaunches` has it. */
  longHeld?: number;
  /** Slots nobody holds. */
  free: number;
  /** Held slots already on their way back: workers going with no turn open. */
  returning: number;
  owners: readonly OwnerFacts[];
  waiting: readonly WaitingSession[];
  /** The session asking, as its next queued turn has it. */
  session: {
    sessionId: SessionId;
    owner: QueueOwnerKey;
    source: QueueSourceKey;
    long: boolean;
  };
  /** How long the session has held its slot. */
  heldMs: number;
  holdMs: number;
  now: Date;
  /** A checkpoint covers every turn the session ran. */
  covered: boolean;
};

/**
 * What can be told before the line is read: a slot held under the hold
 * time goes back only from an owner that runs many. `running` is what the
 * session's owner runs, this slot included.
 */
export function slotMayGoBack(
  facts: Pick<
    TurnEndFacts,
    "heldMs" | "holdMs" | "slotLimit" | "ownerSharePercent"
  > & { running: number },
): boolean {
  return (
    facts.heldMs >= facts.holdMs ||
    facts.running > ownerThreshold(facts.slotLimit, facts.ownerSharePercent)
  );
}

/**
 * Whether a session whose turn just ended gives its slot back instead of
 * taking its next turn. It asks the launch order, and judges nothing of its
 * own: the free slots and the ones on their way back go to the front of the
 * line first, and then, as if this slot were free too, whoever the order
 * picks takes it. Picked itself, or no one, the session keeps the slot.
 * Another owner running fewer than `ownerThreshold` takes it at once from
 * an owner that runs many; anyone else only once the slot was held the
 * hold time. Long work
 * the long share holds back is a candidate only for a long session's slot,
 * and a session whose last launch gave its slot back after waiting for room
 * is none until `ROOM_WAIT_BEFORE_SLOT_RETURN_MS` has passed since.
 */
export function returnsSlotAtTurnEnd(facts: TurnEndFacts): boolean {
  const { session, slotLimit, ownerSharePercent, longSharePercent } = facts;
  const running =
    facts.owners.find((o) => o.owner === session.owner)?.running ?? 0;
  if (!facts.covered || !slotMayGoBack({ ...facts, running })) return false;
  const entrusted = entrustedSeats(facts.waiting, facts.now);
  const { launches: ahead } = planLaunches({
    seats: facts.free + facts.returning,
    slotLimit,
    ownerSharePercent,
    longSharePercent,
    longRunning: facts.longRunning,
    ...(facts.longHeld === undefined ? {} : { longHeld: facts.longHeld }),
    owners: facts.owners,
    waiting: facts.waiting,
    now: facts.now,
    entrusted,
  });
  const served = new Set<string>(ahead.map((launch) => launch.sessionId));
  const owners = new Map(facts.owners.map((o) => [o.owner, { ...o }]));
  for (const launch of ahead) {
    const owner = owners.get(launch.owner) ?? {
      owner: launch.owner,
      running: 0,
      releasedAt: null,
      lastSource: null,
    };
    owner.running += 1;
    owner.lastSource = launch.source;
    owners.set(launch.owner, owner);
  }
  const {
    launches: [picked],
  } = planLaunches({
    seats: 1,
    slotLimit,
    ownerSharePercent,
    longSharePercent,
    longRunning:
      facts.longRunning + ahead.filter((launch) => launch.long).length,
    ...(facts.longHeld === undefined
      ? {}
      : {
          longHeld:
            facts.longHeld +
            ahead.filter((launch) => launch.long || launch.carriesYield).length,
        }),
    owners: [...owners.values()],
    // One whose last launch waited out its time for room takes only a slot
    // nobody holds: given this one, it would likely hold it waiting again
    // while this session's next input waits.
    waiting: facts.waiting.filter(
      (waits) => !served.has(waits.sessionId) && !waits.returnedForRoom,
    ),
    vacate: { ...session, at: facts.now, holdMs: facts.holdMs },
    now: facts.now,
    entrusted: Math.max(0, entrusted - ahead.length),
  });
  if (picked === undefined || picked.sessionId === session.sessionId) {
    return false;
  }
  // Under the hold time only an owner that runs many got this far.
  return (
    facts.heldMs >= facts.holdMs ||
    (picked.owner !== session.owner && !picked.ownerRunsMany)
  );
}
