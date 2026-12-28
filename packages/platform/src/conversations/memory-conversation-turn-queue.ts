import {
  type ConversationRuntimeId,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  type ConversationTurnResult,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import type {
  ConversationRuntimeReport,
  ConversationTurnOutcome,
  ConversationTurnQueue,
  EnqueueConversationTurn,
  QueuedConversationTurn,
} from "../ports/conversation-turn-queue.ts";
import {
  PERSON_TURN_TAKE_MS,
  PERSON_TURN_WAIT_RENEW_MS,
} from "./mention-turn-retry-store.ts";
import {
  type ConversationRuntimeToken,
  type ConversationRuntimeTokenStore,
  holdsLease,
  succeedsHolder,
} from "./ports/runtime-token-store.ts";
import {
  holderGoesFirst,
  type LeaseCandidate,
  leaseClassRank,
  leaseOrder,
  leaseRequester,
  type TopicHolder,
} from "./turn-lease-order.ts";

// A lease taken now would come after the turn's `leaseBy`.
const tooLate = (leaseBy: Date | null, now: Date) =>
  leaseBy !== null && now.getTime() > leaseBy.getTime();

// How long an ended turn is kept, so a repeated report is still told apart
// from an unknown one and whoever queued the turn can read how it ended.
export const ENDED_TURN_KEPT_MS = 10 * 60_000;

type Lease = {
  id: ConversationTurnLeaseId;
  runtimeId: ConversationRuntimeId;
  /** The token it was taken under; null when the caller named none. */
  token: Pick<ConversationRuntimeToken, "id" | "seat"> | null;
  expiresAt: Date;
  /**
   * The end it was given, kept from its first beat on, or from the start when
   * it is cut short until that beat; null while `expiresAt` is that end.
   */
  endsBy: Date | null;
};

type Entry = {
  turn: QueuedConversationTurn;
  /** Who waits on it, who it is for and when it was queued. */
  order: LeaseCandidate;
} & (
  | {
      state: "queued";
      takeBy: Date;
      /** How long it may wait from its topic's last turn's end, behind which it queued. */
      takeMs: number;
      leaseBy: Date | null;
      origin: NonNullable<EnqueueConversationTurn["origin"]>;
      queuedAt: Date;
    }
  | { state: "leased"; lease: Lease }
  | {
      state: "ended";
      lease: Lease | null;
      outcome: ConversationTurnOutcome;
      at: Date;
    }
);

/**
 * The turn queue in this process's memory: empty after a restart, and seen by
 * this API process alone. For tests; the API serves the queue in the
 * database, which keeps the same rules.
 */
export function createMemoryConversationTurnQueue(
  options: {
    /**
     * The runtime tokens, as the table beside the database's queue holds them.
     * Absent, every token stands and no runtime gets a head start.
     */
    tokens?: Pick<ConversationRuntimeTokenStore, "list">;
  } = {},
): ConversationTurnQueue {
  const entries = new Map<ConversationTurnId, Entry>();
  // Each input's attempt queued, kept after its turn is forgotten.
  const attempts = new Set<string>();
  const attemptKey = (inputId: string, attempt: number) =>
    `${inputId}:${attempt}`;
  // When each topic's last turn out ended: a turn queued behind it waits from then.
  const topicFreedAt = new Map<string, number>();
  // How many turns were queued: the next one's place in the order queued.
  let queued = 0;
  let lastRuntimeReport: ConversationRuntimeReport | null = null;

  const topicBusy = (topicId: string) =>
    [...entries.values()].some(
      (entry) =>
        entry.state === "leased" && entry.turn.scope.topic_id === topicId,
    );
  // Kept only while a turn of the topic waits: a later one waits from its own enqueue.
  const waiting = (topicId: string) =>
    [...entries.values()].some(
      (other) =>
        other.state === "queued" && other.turn.scope.topic_id === topicId,
    );
  const freed = (entry: Entry, at: Date) => {
    const topicId = entry.turn.scope.topic_id;
    if (waiting(topicId)) topicFreedAt.set(topicId, at.getTime());
    else topicFreedAt.delete(topicId);
  };

  // Who ran the topic's last turn handed out, if that ended completed.
  const holderOf = (
    topicId: string,
    tokens: Awaited<ReturnType<ConversationRuntimeTokenStore["list"]>>,
  ): TopicHolder | null => {
    let last: Extract<Entry, { state: "ended" }> | undefined;
    for (const entry of entries.values()) {
      if (
        entry.state === "ended" &&
        entry.lease !== null &&
        entry.turn.scope.topic_id === topicId &&
        (last === undefined || entry.at >= last.at)
      ) {
        last = entry;
      }
    }
    const token = tokens.find((row) => row.id === last?.lease?.token?.id);
    if (last?.outcome.outcome !== "completed" || token === undefined) {
      return null;
    }
    const leasesHeld = [...entries.values()].filter(
      (entry) => entry.state === "leased" && entry.lease.token?.id === token.id,
    ).length;
    return { token, leasesHeld, endedAt: last.at };
  };

  // A runtime that asks for a turn (`asked`) is there, and so is one that
  // holds a turn (one with no room asks for none; one that reports still
  // holds its turn): a waiting m2 turn waits a take time from now once its
  // wait started half a take time ago, or, of a `PERSON_TURN_TAKE_MS` wait or
  // shorter, `PERSON_TURN_WAIT_RENEW_MS` ago where that is sooner. A turn of
  // any other origin is no runtime's to take, so a runtime being there leaves
  // its wait as it is.
  function restartWaits(now: Date, asked: boolean): void {
    const out = [...entries.values()].some(
      (entry) => entry.state === "leased" && now < entry.lease.expiresAt,
    );
    if (!asked && !out) return;
    for (const [id, entry] of entries) {
      if (
        entry.state === "queued" &&
        entry.origin === "m2" &&
        entry.takeBy.getTime() - now.getTime() <
          (entry.takeMs > PERSON_TURN_TAKE_MS
            ? entry.takeMs / 2
            : Math.max(
                entry.takeMs / 2,
                entry.takeMs - PERSON_TURN_WAIT_RENEW_MS,
              ))
      ) {
        entries.set(id, {
          ...entry,
          takeBy: new Date(now.getTime() + entry.takeMs),
        });
      }
    }
  }

  // A turn no runtime was there to take, one too late to hand out, or one
  // whose holder went quiet, ends here: never requeued, since its one-call
  // permit may already be spent.
  // No runtime takes a turn of any other origin than m2, so the turns ahead
  // of it hold its clock: it waits its take time from when it came to the
  // front of its topic's line, and only there. A turn ahead of it already
  // forgotten counts no more.
  function frontWaitOver(
    entry: Extract<Entry, { state: "queued" }>,
    now: Date,
  ): boolean {
    let front = entry.queuedAt.getTime();
    for (const other of entries.values()) {
      if (
        other.turn.scope.topic_id !== entry.turn.scope.topic_id ||
        other.order.seq >= entry.order.seq
      ) {
        continue;
      }
      if (other.state !== "ended") return false;
      front = Math.max(front, other.at.getTime());
    }
    return (
      now.getTime() >= Math.max(entry.takeBy.getTime(), front + entry.takeMs)
    );
  }

  function settle(id: ConversationTurnId, entry: Entry, now: Date): Entry {
    let ended: Entry | undefined;
    const topicId = entry.turn.scope.topic_id;
    const late = entry.state === "queued" && tooLate(entry.leaseBy, now);
    if (
      entry.state === "queued" &&
      (late ||
        (entry.origin === "m2"
          ? !topicBusy(topicId) &&
            now.getTime() >=
              Math.max(
                entry.takeBy.getTime(),
                (topicFreedAt.get(topicId) ?? 0) + entry.takeMs,
              )
          : frontWaitOver(entry, now)))
    ) {
      ended = {
        turn: entry.turn,
        order: entry.order,
        state: "ended",
        lease: null,
        outcome: { outcome: "failed", reason: late ? "stale" : "not_taken" },
        at: now,
      };
    } else if (entry.state === "leased" && now >= entry.lease.expiresAt) {
      ended = {
        turn: entry.turn,
        order: entry.order,
        state: "ended",
        lease: entry.lease,
        outcome: { outcome: "failed", reason: "lease_expired" },
        at: now,
      };
      freed(entry, now);
    }
    if (ended === undefined) return entry;
    entries.set(id, ended);
    if (!waiting(topicId)) topicFreedAt.delete(topicId);
    return ended;
  }

  function sweep(now: Date): void {
    for (const [id, entry] of entries) {
      const current = settle(id, entry, now);
      if (
        current.state === "ended" &&
        now.getTime() - current.at.getTime() >= ENDED_TURN_KEPT_MS
      ) {
        entries.delete(id);
      }
    }
  }

  return {
    durable: false,

    async reportRuntime(report) {
      lastRuntimeReport = report;
    },
    runtimeReport: async () => lastRuntimeReport && { ...lastRuntimeReport },

    async enqueue(
      turn,
      {
        inputId,
        attempt,
        priorityClass,
        requester,
        takeBy,
        now = new Date(),
        leaseBy,
        origin = "m2",
      },
    ) {
      assertAttempt(attempt);
      if (entries.has(turn.turn_id)) {
        throw new Error(`Conversation turn ${turn.turn_id} is already queued`);
      }
      const key = attemptKey(inputId, attempt);
      if (attempts.has(key)) return "duplicate";
      attempts.add(key);
      queued += 1;
      entries.set(turn.turn_id, {
        turn,
        order: {
          priorityClass,
          requester: leaseRequester(requester.kind, requester.id),
          seq: queued,
        },
        state: "queued",
        takeBy,
        takeMs: Math.max(0, takeBy.getTime() - now.getTime()),
        leaseBy: leaseBy ?? null,
        origin,
        queuedAt: now,
      });
      return "queued";
    },

    async lease({ runtimeId, now, leaseMs, firstBeatMs, token }) {
      // A token taken back since its caller was let in leases nothing, and
      // is no runtime being there.
      const tokens = await options.tokens?.list();
      if (
        token !== undefined &&
        tokens !== undefined &&
        !tokens.some((row) => row.id === token.id && row.revokedAt === null)
      ) {
        return null;
      }
      restartWaits(now, true);
      sweep(now);
      // One turn of a topic at a time: the next waits for the one out to end.
      const busy = new Set<string>();
      // Each requester's turns out now.
      const out = new Map<string, number>();
      for (const entry of entries.values()) {
        if (entry.state !== "leased") continue;
        busy.add(entry.turn.scope.topic_id);
        const { requester } = entry.order;
        if (requester !== null)
          out.set(requester, (out.get(requester) ?? 0) + 1);
      }
      // Each free topic's first waiting turn: the sweep ended those too late
      // to hand out. A Map keeps insertion order: a topic's first queued
      // entry is its oldest. One of any other origin than m2 is the
      // server's: its topic hands out none until it ends.
      const fronts = new Set<string>();
      const heads: (LeaseCandidate & {
        id: ConversationTurnId;
        waits: boolean;
      })[] = [];
      for (const [id, entry] of entries) {
        const topicId = entry.turn.scope.topic_id;
        if (entry.state !== "queued") continue;
        if (busy.has(topicId) || fronts.has(topicId)) continue;
        fronts.add(topicId);
        if (entry.origin === "m2") {
          heads.push({
            ...entry.order,
            id,
            waits: holderGoesFirst({
              holder: holderOf(topicId, tokens ?? []),
              asker: token,
              queuedAt: entry.queuedAt,
              now,
            }),
          });
        }
      }
      // One left to its topic's holder is passed over for its own class alone.
      const order = leaseOrder(heads, out);
      const kept = order.find((head) => head.waits);
      const first = order.find((head) => !head.waits);
      if (
        kept !== undefined &&
        first !== undefined &&
        leaseClassRank(first) > leaseClassRank(kept)
      ) {
        return null;
      }
      const entry = first === undefined ? undefined : entries.get(first.id);
      if (first === undefined || entry === undefined) return null;
      const givenEnd = new Date(now.getTime() + leaseMs);
      const lease: Lease = {
        id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
        runtimeId,
        token: token === undefined ? null : { id: token.id, seat: token.seat },
        expiresAt:
          firstBeatMs === undefined
            ? givenEnd
            : new Date(now.getTime() + Math.min(firstBeatMs, leaseMs)),
        endsBy: firstBeatMs === undefined ? null : givenEnd,
      };
      entries.set(first.id, {
        turn: entry.turn,
        order: entry.order,
        state: "leased",
        lease,
      });
      return {
        ...entry.turn,
        lease_id: lease.id,
        lease_expires_at: givenEnd.toISOString(),
      };
    },

    async endHeldByOthers({ runtimeId, now, token }) {
      const holders: string[] = [];
      for (const [id, entry] of entries) {
        if (
          entry.state !== "leased" ||
          entry.lease.runtimeId === runtimeId ||
          !succeedsHolder(entry.lease.token, token)
        )
          continue;
        holders.push(entry.lease.runtimeId);
        settle(
          id,
          { ...entry, lease: { ...entry.lease, expiresAt: now } },
          now,
        );
      }
      return holders;
    },

    async endHeldByToken({ tokenId, now }) {
      const ended: ConversationTurnId[] = [];
      for (const [id, entry] of entries) {
        if (entry.state !== "leased" || entry.lease.token?.id !== tokenId) {
          continue;
        }
        ended.push(id);
        settle(
          id,
          { ...entry, lease: { ...entry.lease, expiresAt: now } },
          now,
        );
      }
      return ended;
    },

    async heldByToken(liveAt) {
      const held = new Map<string, number>();
      for (const entry of entries.values()) {
        const tokenId =
          entry.state === "leased" &&
          (liveAt === undefined || liveAt < entry.lease.expiresAt)
            ? entry.lease.token?.id
            : null;
        if (tokenId != null) held.set(tokenId, (held.get(tokenId) ?? 0) + 1);
      }
      return held;
    },

    async beat({ runtimeId, leases, now, beatLeaseMs, token }) {
      const lost: ConversationTurnId[] = [];
      const expired: ConversationTurnId[] = [];
      const mine = (lease: Lease) =>
        lease.runtimeId === runtimeId &&
        holdsLease(lease.token?.id ?? null, token);
      for (const { turnId, leaseId } of leases) {
        const entry = entries.get(turnId);
        if (
          entry?.state === "leased" &&
          entry.lease.id === leaseId &&
          mine(entry.lease) &&
          now < entry.lease.expiresAt
        ) {
          const endsBy = entry.lease.endsBy ?? entry.lease.expiresAt;
          const expiresAt = new Date(
            Math.min(endsBy.getTime(), now.getTime() + beatLeaseMs),
          );
          entries.set(turnId, {
            ...entry,
            lease: { ...entry.lease, endsBy, expiresAt },
          });
          continue;
        }
        lost.push(turnId);
        const held =
          entry !== undefined &&
          entry.state !== "queued" &&
          entry.lease?.id === leaseId &&
          mine(entry.lease);
        if (
          held &&
          (entry.state === "leased" ||
            ("reason" in entry.outcome &&
              entry.outcome.reason === "lease_expired"))
        ) {
          expired.push(turnId);
        }
      }
      return { lost, expired };
    },

    async report({ turnId, leaseId, runtimeId, result, now, token }) {
      restartWaits(now, false);
      const found = entries.get(turnId);
      if (found === undefined) return "unknown_turn";
      const entry = settle(turnId, found, now);
      const holds = (lease: Lease | null) =>
        lease !== null &&
        lease.id === leaseId &&
        lease.runtimeId === runtimeId &&
        holdsLease(lease.token?.id ?? null, token);
      if (entry.state === "queued") return "not_holder";
      if (!holds(entry.lease)) return "not_holder";
      if (entry.state === "leased") {
        freed(entry, now);
        entries.set(turnId, {
          turn: entry.turn,
          order: entry.order,
          state: "ended",
          lease: entry.lease,
          outcome: result,
          at: now,
        });
        return "recorded";
      }
      if (
        "reason" in entry.outcome &&
        entry.outcome.reason === "lease_expired"
      ) {
        return "lease_expired";
      }
      return sameResult(entry.outcome, result) ? "duplicate" : "conflict";
    },

    async outcome(turnId, now) {
      restartWaits(now, false);
      const found = entries.get(turnId);
      if (found === undefined) return null;
      const entry = settle(turnId, found, now);
      return entry.state === "ended" ? entry.outcome : "pending";
    },
  };
}

/** An input's attempts count from 1. */
export function assertAttempt(attempt: number): void {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(
      `A turn's attempt is a whole number from 1, not ${attempt}`,
    );
  }
}

/** Whether a repeated report says what the recorded outcome says. */
export function sameResult(
  outcome: ConversationTurnOutcome,
  result: ConversationTurnResult,
): boolean {
  if (outcome.outcome !== result.outcome) return false;
  if (outcome.outcome === "completed" && result.outcome === "completed") {
    return (
      outcome.text === result.text &&
      JSON.stringify(outcome.decision) === JSON.stringify(result.decision)
    );
  }
  if (outcome.outcome === "failed" && result.outcome === "failed") {
    return (
      outcome.reason === result.reason &&
      ("detail" in outcome ? outcome.detail : undefined) === result.detail
    );
  }
  return false;
}
