import type {
  ConversationInputId,
  ConversationRuntimeId,
  ConversationRuntimeTurn,
  ConversationTurnId,
  ConversationTurnLeaseId,
  ConversationTurnOrigin,
  ConversationTurnPriorityClass,
  ConversationTurnRequesterKind,
  ConversationTurnResult,
} from "@werft-ai/contracts";
import type { ConversationRuntimeToken } from "../conversations/ports/runtime-token-store.ts";

/**
 * The runtime token a runtime's call came with: a lease records it, and only
 * a call under it acts on that lease (`holdsLease`). Left out, the call names
 * none, and acts only on a lease that names none.
 */
export type ConversationRuntimeTokenCaller = {
  token?: ConversationRuntimeToken;
};

/** A turn waiting for a runtime: what the runtime is handed, short of its lease. */
export type QueuedConversationTurn = Omit<
  ConversationRuntimeTurn,
  "lease_id" | "lease_expires_at"
>;

/**
 * How a turn ended: as the runtime that held it reported, or closed here
 * because no runtime was there to take it (`not_taken`), it was not handed
 * out by its `leaseBy` (`stale`), the runtime that took it let its lease run
 * out (`lease_expired`), an owner stopped its channel (`emergency_stopped`)
 * or its agent's rollout left `on`, or guest use was closed to the guest who
 * asked for it, before it was taken (`rollout_lowered`),
 * or its agent's one-to-one conversations were turned off before a DM turn
 * was taken (`dm_turned_off`).
 */
export type ConversationTurnOutcome =
  | ConversationTurnResult
  | {
      outcome: "failed";
      reason:
        | "not_taken"
        | "stale"
        | "lease_expired"
        | "emergency_stopped"
        | "rollout_lowered"
        | "dm_turned_off";
    };

export type ConversationTurnReport =
  | "recorded"
  // This same report was recorded before.
  | "duplicate"
  | "unknown_turn"
  // Another lease holds the turn, or none ever did.
  | "not_holder"
  // The reporter's lease ended first: the turn is closed as failed.
  | "lease_expired"
  // The holder reported this turn before, with another result.
  | "conflict";

/** What the runtime that last asked for a turn said, and when it asked. */
export type ConversationRuntimeReport = {
  /** How many turns it runs at once; null when it did not say. */
  turnsAtOnce: number | null;
  reportedAt: Date;
};

export type EnqueueConversationTurn = {
  /**
   * The input the turn answers and which try at it this is, from 1: one
   * input's same attempt is queued once, so a repeated event adds no turn,
   * and a retry comes in under the next number.
   */
  inputId: ConversationInputId;
  attempt: number;
  /** Who waits on the turn; the queue keeps it beside the sealed turn. */
  priorityClass: ConversationTurnPriorityClass;
  /** Who the turn is for, as its `conversation_turns` row says. */
  requester: { kind: ConversationTurnRequesterKind; id: string };
  /**
   * What wrote its `conversation_turns` row; `m2` when left out. The queue in
   * the database reads that row instead.
   */
  origin?: Exclude<ConversationTurnOrigin, "web_input">;
  /** When it ends untaken, unless a runtime shows itself before. */
  takeBy: Date;
  now?: Date;
  /**
   * Past this it is no longer handed out, however long it waited for a
   * place: what it would say is too late by then. Left out, it waits.
   */
  leaseBy?: Date;
  /**
   * What the turn may search Slack with, sealed. Kept beside the turn until
   * it ends and never handed out with it: the server searches for it.
   */
  searchPass?: string;
};

/**
 * The conversation turns waiting for a runtime and held by one. A turn is
 * leased to one runtime at most once: it ends with that runtime's report or
 * with its lease, and is never handed out again. A lease its runtime beats
 * for ends sooner than its own end once the beats stop.
 */
export interface ConversationTurnQueue {
  /**
   * Whether a queued turn outlives this process and is seen by every API
   * process. A queue that is not serves a single API process only.
   */
  readonly durable: boolean;
  /**
   * Queues a turn, which waits until a runtime has a place for it. Its wait
   * ends untaken at `takeBy` only when no runtime is there: `takeBy` starts
   * again, a turn's take time from then, each time a runtime asks for a
   * turn, and each time the queue is looked at while a turn is out (a
   * report is such a time), for a waiting turn with less than half its take
   * time left. Queued
   * behind another turn of its topic, it waits as long again from that
   * turn's end. Past `leaseBy` it ends `stale`. `duplicate`: that input's
   * attempt is queued already, and this turn is not. `ended`: the turn was
   * ended before it was queued (an emergency stop between its permit and
   * here), and is not queued. A turn id queued before throws. A turn of any
   * other origin than `m2` is the server's to run, never a runtime's: a
   * runtime being there does not start its wait again, and it waits its
   * take time only at the front of its topic's line, from when it got there.
   */
  enqueue(
    turn: QueuedConversationTurn,
    entry: EnqueueConversationTurn,
  ): Promise<"queued" | "duplicate" | "ended">;
  /**
   * Leases a waiting turn to `runtimeId`, or null when none may go. A topic
   * has one turn out at a time, its own in the order queued; among topics
   * the first by `leaseOrder` goes. Only an `m2` turn goes: a topic whose
   * first open turn is of another origin hands out none until that one ends. How many turns are out at once is the
   * runtime's to say, by asking only while it has room for one; judgments
   * take none of it. A runtime may hold turns of several topics at once.
   * A turn whose topic's engine another runtime holds is left to that one for
   * its head start (`holderGoesFirst`), and no turn of a lower class goes in
   * its place meanwhile.
   * The turn's permit lasts from here to the lease's end, however long it
   * waited. The lease records the caller's token.
   * With `firstBeatMs` it runs out that soon unless a beat comes for it first;
   * the turn is told, and its beats keep to, its whole length all the same.
   */
  lease(
    input: {
      runtimeId: ConversationRuntimeId;
      now: Date;
      leaseMs: number;
      firstBeatMs?: number;
    } & ConversationRuntimeTokenCaller,
  ): Promise<ConversationRuntimeTurn | null>;
  /**
   * Ends every turn leased to a runtime other than `runtimeId` under a token
   * of the caller's seat (`succeedsHolder`) as `lease_expired`, as if its
   * lease ran out at `now`: asked on a runtime process's first poll, when the
   * process before it in that seat is gone and reports none of them. Another
   * seat's turns are not its to end. Answers the runtime each ended turn was
   * leased to.
   */
  endHeldByOthers(
    input: {
      runtimeId: ConversationRuntimeId;
      now: Date;
    } & ConversationRuntimeTokenCaller,
  ): Promise<string[]>;
  /**
   * Ends every turn leased under the token `tokenId` as `lease_expired`, as
   * if its lease ran out at `now`: asked when that token is taken back.
   * Turns leased under any other token stay. Answers the turns ended.
   */
  endHeldByToken(input: {
    tokenId: string;
    now: Date;
  }): Promise<ConversationTurnId[]>;
  /**
   * How many turns each token holds, by token id; none for a token holding
   * none. With `liveAt`, only the leases still running then: a lease that ran
   * out stays on its row until a sweep ends it.
   */
  heldByToken(liveAt?: Date): Promise<Map<string, number>>;
  /**
   * Takes a runtime's beat for the leases it says it holds: each it does hold,
   * its lease still running at `now`, ends `beatLeaseMs` after `now` from then
   * on, never past the end the lease was given (a lease never beaten for runs
   * to that end). A lease that ran out is not brought back. `lost`: the turns
   * named that this runtime holds no longer, or never did, under the
   * caller's token; `expired`: those of them whose lease ran out under it
   * (`lease_expired`), as a runtime that still beats does not expect.
   */
  beat(
    input: {
      runtimeId: ConversationRuntimeId;
      leases: readonly {
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
      }[];
      now: Date;
      beatLeaseMs: number;
    } & ConversationRuntimeTokenCaller,
  ): Promise<{ lost: ConversationTurnId[]; expired: ConversationTurnId[] }>;
  /** `not_holder` too for a call under another token than the lease's. */
  report(
    input: {
      turnId: ConversationTurnId;
      leaseId: ConversationTurnLeaseId;
      runtimeId: ConversationRuntimeId;
      result: ConversationTurnResult;
      now: Date;
    } & ConversationRuntimeTokenCaller,
  ): Promise<ConversationTurnReport>;
  /** Keeps what a runtime asking for a turn says, over what any said before. */
  reportRuntime(report: ConversationRuntimeReport): Promise<void>;
  /** The last runtime report kept; null when no runtime ever asked. */
  runtimeReport(): Promise<ConversationRuntimeReport | null>;
  /** How the turn ended, `pending` until it has, null for a turn never queued. */
  outcome(
    turnId: ConversationTurnId,
    now: Date,
  ): Promise<ConversationTurnOutcome | "pending" | null>;
  /**
   * When the queue next changes with time alone, were nothing else to happen:
   * the first lease to run out, or the first waiting turn to go untaken. Null
   * when nothing in it is timed. With `after`, when the caller last asked for
   * a lease, the end of a waiting turn's head start past that counts too. A
   * queue that cannot tell leaves this out.
   */
  nextTimedChange?(after?: Date): Promise<Date | null>;
}
