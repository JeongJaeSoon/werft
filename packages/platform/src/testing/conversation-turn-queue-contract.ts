import { beforeEach, describe, expect, test } from "bun:test";
import {
  CONVERSATION_RUNTIME_STALE_MS,
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_FIRST_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationInputId,
  type ConversationRuntimeTurn,
  type ConversationTurnPriorityClass,
  type ConversationTurnResult,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  createConversationRuntimeTurns,
  ENDED_TURN_KEPT_MS,
} from "../conversations/conversation-turns.ts";
import { PERSON_TURN_TAKE_MS } from "../conversations/mention-turn-retry-store.ts";
import type { ConversationRuntimeToken } from "../conversations/ports/runtime-token-store.ts";
import {
  CONVERSATION_TOPIC_HOLDER_HEAD_START_MS,
  type LeaseCandidate,
  leaseOrder,
  leaseRequester,
} from "../conversations/turn-lease-order.ts";
import type {
  ConversationTurnQueue,
  EnqueueConversationTurn,
  QueuedConversationTurn,
} from "../ports/conversation-turn-queue.ts";

/** What the queue contract runs against. */
export type ConversationTurnQueueSubject = {
  queue: ConversationTurnQueue;
  /**
   * A new turn the queue may hold: of `sameTopicAs`'s topic when given, its
   * row written by `origin` (`m2` when left out).
   */
  turn(
    sameTopicAs?: QueuedConversationTurn,
    origin?: NonNullable<EnqueueConversationTurn["origin"]>,
  ): Promise<QueuedConversationTurn>;
  /**
   * A live runtime token of `seat` the queue can name. A seat has one live
   * enrolled token: the one it had is taken back, the turns under it still
   * held, as a seat that enrolled again would leave it were they not ended.
   */
  token(
    seat: string,
    origin: ConversationRuntimeToken["origin"],
  ): Promise<ConversationRuntimeToken>;
  /** Notes that the token's runtime asked for a turn at `at`, as the API does. */
  asked(token: ConversationRuntimeToken, at: Date): Promise<void>;
  /** Takes the token back, its turns still held. */
  takeBack(token: ConversationRuntimeToken): Promise<void>;
};

const START = new Date("2026-11-24T00:00:00.000Z");
const runtimeA = conversationRuntimeIdSchema.parse(crypto.randomUUID());
const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
const runtimeC = conversationRuntimeIdSchema.parse(crypto.randomUUID());
const done: ConversationTurnResult = { outcome: "completed", text: "answer" };
// A seat no other test names: a database queue may be shared.
const seatOf = () => `runtime-${crypto.randomUUID()}`;

/** The runtime's side over the subject's queue, on a clock the test moves. */
function harness(subject: ConversationTurnQueueSubject) {
  let clock = START.getTime();
  const turns = createConversationRuntimeTurns({
    queue: subject.queue,
    now: () => new Date(clock),
    // A waiting poll moves the clock instead of the test's time.
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const at = () => new Date(clock);
  return {
    turns,
    at,
    advance(ms: number) {
      clock += ms;
    },
    async enqueue(
      options: {
        sameTopicAs?: QueuedConversationTurn;
        takeInMs?: number;
        leaseBy?: Date;
        priorityClass?: ConversationTurnPriorityClass;
        requester?: EnqueueConversationTurn["requester"];
        /** A routine's run: the server's to run, never a runtime's. */
        routine?: true;
      } = {},
    ) {
      const routine = options.routine === true;
      const turn = await subject.turn(
        options.sameTopicAs,
        routine ? "routine_run" : "m2",
      );
      const queued = await turns.queue.enqueue(turn, {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: routine
          ? "scheduled"
          : (options.priorityClass ?? "called"),
        requester: routine
          ? { kind: "routine", id: crypto.randomUUID() }
          : (options.requester ?? { kind: "user", id: "U0QUEUE" }),
        takeBy: new Date(clock + (options.takeInMs ?? 30_000)),
        now: at(),
        ...(options.leaseBy === undefined ? {} : { leaseBy: options.leaseBy }),
        ...(routine ? { origin: "routine_run" as const } : {}),
      });
      expect(queued).toBe("queued");
      return turn;
    },
    /** A runtime's ask under its token: the turn it gets now, if any. */
    async ask(runtimeId: typeof runtimeA, token: ConversationRuntimeToken) {
      await subject.asked(token, at());
      return turns.nextTurn({ runtimeId, token, waitMs: 0 });
    },
    /** The next turn, which the test expects there to be. */
    async take(
      runtimeId = runtimeA,
      token?: ConversationRuntimeToken,
    ): Promise<ConversationRuntimeTurn> {
      const turn = await turns.nextTurn({
        runtimeId,
        waitMs: 0,
        ...(token === undefined ? {} : { token }),
      });
      if (turn === null) throw new Error("no turn was taken");
      return turn;
    },
    /** The queue's answer to a runtime's beat for these leases, at the clock's time. */
    beat(
      held: readonly Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">[],
      runtimeId = runtimeA,
      token?: ConversationRuntimeToken,
    ) {
      return turns.queue.beat({
        runtimeId,
        leases: held.map((turn) => ({
          turnId: turn.turn_id,
          leaseId: turn.lease_id,
        })),
        now: at(),
        beatLeaseMs: CONVERSATION_TURN_BEAT_LEASE_MS,
        ...(token === undefined ? {} : { token }),
      });
    },
    report(
      taken: ConversationRuntimeTurn,
      result = done,
      runtimeId = runtimeA,
      token?: ConversationRuntimeToken,
    ) {
      return turns.turnResult({
        runtimeId,
        turnId: taken.turn_id,
        leaseId: taken.lease_id,
        result,
        ...(token === undefined ? {} : { token }),
      });
    },
    /** A runtime process's first poll, under `token`: the turns it ended, by their runtime. */
    firstPoll(runtimeId: typeof runtimeA, token?: ConversationRuntimeToken) {
      return turns.queue.endHeldByOthers({
        runtimeId,
        now: at(),
        ...(token === undefined ? {} : { token }),
      });
    },
  };
}

/**
 * The turn queue's rules, whichever queue holds the turns: the one in memory
 * and the one in the database answer each of these the same.
 */
export function conversationTurnQueueContract(
  name: string,
  subjectOf: () => Promise<ConversationTurnQueueSubject>,
): void {
  describe(`conversation turn queue contract: ${name}`, () => {
    let subject: ConversationTurnQueueSubject;
    beforeEach(async () => {
      subject = await subjectOf();
    }, 60_000);

    test("what the runtime last said is kept with when it said it, unknown until one asks, and still shown while all its turns run long", async () => {
      const h = harness(subject);
      // Another API process: the runtime asks the first, an owner asks this.
      const other = harness(subject);
      expect(await other.turns.runtimeReport()).toBeNull();

      await h.enqueue();
      await h.enqueue();
      await h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        turnsAtOnce: 2,
      });
      h.advance(1_000);
      await h.turns.nextTurn({
        runtimeId: runtimeA,
        waitMs: 0,
        turnsAtOnce: 2,
      });
      // Both its turns run past any wait for the next poll: it asks for none.
      h.advance(100_000);
      expect(await other.turns.runtimeReport()).toEqual({
        turnsAtOnce: 2,
        reportedAt: new Date("2026-11-24T00:00:01.000Z"),
      });
      expect(await h.turns.runtimeReport()).toEqual(
        await other.turns.runtimeReport(),
      );

      // A runtime older than the field: unknown, not the last one's answer.
      await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 });
      expect(await other.turns.runtimeReport()).toEqual({
        turnsAtOnce: null,
        reportedAt: new Date("2026-11-24T00:01:41.000Z"),
      });
    });

    test("a runtime takes the oldest waiting turn with a lease, its scope and its one-call permit", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      const second = await h.enqueue();

      const taken = await h.take();

      expect(taken).toMatchObject({
        turn_id: first.turn_id,
        scope: first.scope,
        provider: first.provider,
        call: first.call,
        input: first.input,
        fresh_input: first.fresh_input,
        lease_expires_at: new Date(
          START.getTime() + CONVERSATION_TURN_LEASE_MS,
        ).toISOString(),
      });
      expect(taken.lease_id).toMatch(/^[0-9a-f-]{36}$/);
      // The first is held, so the next poll gets the second and a third nothing.
      expect((await h.take(runtimeB)).turn_id).toBe(second.turn_id);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 }),
      ).toBeNull();
    });

    test("the holder's report ends the turn, and the same report again changes nothing", async () => {
      const h = harness(subject);
      const turn = await h.enqueue();
      const taken = await h.take();

      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      expect(await h.report(taken)).toBe("recorded");
      expect(await h.report(taken)).toBe("duplicate");
      expect(
        await h.report(taken, { outcome: "completed", text: "another" }),
      ).toBe("conflict");
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toEqual(done);
    });

    test("a report under another lease or from another runtime is refused, and the holder's still lands", async () => {
      const h = harness(subject);
      const turn = await h.enqueue();
      const taken = await h.take();

      expect(await h.report(taken, done, runtimeB)).toBe("not_holder");
      expect(
        await h.report({
          ...taken,
          lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
        }),
      ).toBe("not_holder");
      expect(
        await h.report({
          ...taken,
          turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
        }),
      ).toBe("unknown_turn");
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      expect(await h.report(taken)).toBe("recorded");
    });

    test("B1 a report under another runtime token than the lease's, or under none, is refused with the lease's own ids, and the holder's still lands", async () => {
      const h = harness(subject);
      const mine = await subject.token(seatOf(), "enrolled");
      const other = await subject.token(seatOf(), "enrolled");
      const env = await subject.token(seatOf(), "env");
      const turn = await h.enqueue();
      const taken = await h.take(runtimeA, mine);

      expect([
        await h.report(taken, done, runtimeA, other),
        await h.report(taken, done, runtimeA, env),
        await h.report(taken, done, runtimeA),
      ]).toEqual(["not_holder", "not_holder", "not_holder"]);
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      expect(await h.report(taken, done, runtimeA, mine)).toBe("recorded");
    });

    test("B4 a beat under another runtime token than the lease's is lost and moves no lease's end", async () => {
      const h = harness(subject);
      const mine = await subject.token(seatOf(), "enrolled");
      const other = await subject.token(seatOf(), "enrolled");
      const turn = await h.enqueue();
      const taken = await h.take(runtimeA, mine);

      h.advance(1_000);
      expect(await h.beat([taken], runtimeA, other)).toEqual({
        lost: [taken.turn_id],
        expired: [],
      });
      // Taken, that beat would have ended the lease 30 s on.
      h.advance(CONVERSATION_TURN_BEAT_LEASE_MS);
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      expect(await h.beat([taken], runtimeA, mine)).toEqual({
        lost: [],
        expired: [],
      });
    });

    test("B6 a first poll ends what its own seat's earlier processes hold, under an earlier token of the seat, and no other seat's turn", async () => {
      const h = harness(subject);
      const seat = seatOf();
      const earlier = await subject.token(seat, "enrolled");
      const elsewhere = await subject.token(seatOf(), "enrolled");
      const expired = { outcome: "failed", reason: "lease_expired" } as const;
      const gone = await h.enqueue();
      const other = await h.enqueue();
      const a = await h.take(runtimeA, earlier);
      const b = await h.take(runtimeB, elsewhere);
      expect([a.turn_id, b.turn_id]).toEqual([gone.turn_id, other.turn_id]);
      // The seat's next token, while the one before still holds its turn.
      const now = await subject.token(seat, "enrolled");

      expect(await h.firstPoll(runtimeC, now)).toEqual([runtimeA]);
      expect(await h.turns.queue.outcome(gone.turn_id, h.at())).toEqual(
        expired,
      );
      expect(await h.turns.queue.outcome(other.turn_id, h.at())).toBe(
        "pending",
      );
      expect(await h.report(b, done, runtimeB, elsewhere)).toBe("recorded");
    });

    test("B14 a lease that names no token is no token's: none reports it or ends it on a first poll", async () => {
      const h = harness(subject);
      const tokens = [
        await subject.token(seatOf(), "enrolled"),
        await subject.token(seatOf(), "env"),
      ];
      const first = await h.enqueue();
      const second = await h.enqueue();
      // Taken as an older API takes them: naming no token.
      const a = await h.take(runtimeA);
      const b = await h.take(runtimeB);
      expect([a.turn_id, b.turn_id]).toEqual([first.turn_id, second.turn_id]);

      for (const token of tokens) {
        expect(await h.report(a, done, runtimeA, token)).toBe("not_holder");
        expect(await h.firstPoll(runtimeC, token)).toEqual([]);
      }
      expect(await h.turns.queue.outcome(first.turn_id, h.at())).toBe(
        "pending",
      );
      expect(await h.report(a, done, runtimeA)).toBe("recorded");
    });

    test("a lease that ends closes the turn as failed: the late report is refused and the turn is never handed out again", async () => {
      const h = harness(subject);
      const turn = await h.enqueue();
      const taken = await h.take();

      h.advance(CONVERSATION_TURN_LEASE_MS - 1);
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      h.advance(1);

      const expired = { outcome: "failed", reason: "lease_expired" } as const;
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toEqual(
        expired,
      );
      expect(await h.report(taken)).toBe("lease_expired");
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 }),
      ).toBeNull();
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toEqual(
        expired,
      );
    });

    test("another runtime ending what a runtime holds closes both its topics' turns as lease expired: its late report is refused, the other's own turn runs on, the topic's next turn goes at once, and an ended turn never goes again", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      const behind = await h.enqueue({ sameTopicAs: first });
      const second = await h.enqueue();
      const own = await h.enqueue();
      const a1 = await h.take();
      const a2 = await h.take();
      const b = await h.take(runtimeB);
      expect([a1.turn_id, a2.turn_id, b.turn_id]).toEqual([
        first.turn_id,
        second.turn_id,
        own.turn_id,
      ]);

      h.advance(1_000);
      expect(
        await h.turns.queue.endHeldByOthers({
          runtimeId: runtimeB,
          now: h.at(),
        }),
      ).toEqual([runtimeA, runtimeA]);

      const expired = { outcome: "failed", reason: "lease_expired" } as const;
      expect(await h.turns.queue.outcome(first.turn_id, h.at())).toEqual(
        expired,
      );
      expect(await h.turns.queue.outcome(second.turn_id, h.at())).toEqual(
        expired,
      );
      expect(await h.report(a1)).toBe("lease_expired");
      expect(await h.report(a2)).toBe("lease_expired");
      expect(await h.turns.queue.outcome(own.turn_id, h.at())).toBe("pending");
      // Long before the ended leases would have run out.
      expect((await h.take(runtimeB)).turn_id).toBe(behind.turn_id);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 }),
      ).toBeNull();
      expect(
        await h.turns.queue.endHeldByOthers({
          runtimeId: runtimeB,
          now: h.at(),
        }),
      ).toEqual([]);
      expect(await h.report(b, done, runtimeB)).toBe("recorded");
    });

    test("a lease its runtime beat for ends 30 s after its last beat, and one never beaten for runs its whole length: the quiet turn's late report is refused, its topic's next turn goes, and it is never handed out again", async () => {
      expect(CONVERSATION_TURN_BEAT_LEASE_MS).toBe(30_000);
      const h = harness(subject);
      const beaten = await h.enqueue();
      const behind = await h.enqueue({ sameTopicAs: beaten });
      const unbeaten = await h.enqueue();
      const held = await h.take();
      const other = await h.take();
      expect([held.turn_id, other.turn_id]).toEqual([
        beaten.turn_id,
        unbeaten.turn_id,
      ]);
      const outcomeOf = (turn: { turn_id: typeof held.turn_id }) =>
        h.turns.queue.outcome(turn.turn_id, h.at());
      const expired = { outcome: "failed", reason: "lease_expired" } as const;

      h.advance(1_000);
      expect(await h.beat([held])).toEqual({ lost: [], expired: [] });
      h.advance(CONVERSATION_TURN_BEAT_LEASE_MS - 1);
      expect(await outcomeOf(beaten)).toBe("pending");
      h.advance(1);
      expect(await outcomeOf(beaten)).toEqual(expired);
      expect(await outcomeOf(unbeaten)).toBe("pending");
      expect(await h.report(held)).toBe("lease_expired");
      // Two minutes before the lease it was given would have run out.
      expect((await h.take(runtimeB)).turn_id).toBe(behind.turn_id);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeB, waitMs: 0 }),
      ).toBeNull();

      h.advance(CONVERSATION_TURN_LEASE_MS - 31_000 - 1);
      expect(await outcomeOf(unbeaten)).toBe("pending");
      h.advance(1);
      expect(await outcomeOf(unbeaten)).toEqual(expired);
    });

    test("a lease of a runtime that beats at once ends 10 s after it is given with no beat, its late beat and report refused; one beat before then and it goes on as any other, to the whole length it was told", async () => {
      expect(CONVERSATION_TURN_FIRST_BEAT_LEASE_MS).toBe(10_000);
      const h = harness(subject);
      const takes = ["beats_at_once"];
      const lost = await h.enqueue();
      const behind = await h.enqueue({ sameTopicAs: lost });
      const heard = await h.enqueue();
      const given = h.at().getTime();
      const taken: ConversationRuntimeTurn[] = [];
      for (const turn of [lost, heard]) {
        const next = await h.turns.nextTurn({
          runtimeId: runtimeA,
          waitMs: 0,
          takes,
        });
        if (next === null) throw new Error("no turn was taken");
        expect(next.turn_id).toBe(turn.turn_id);
        expect(Date.parse(next.lease_expires_at)).toBe(
          given + CONVERSATION_TURN_LEASE_MS,
        );
        taken.push(next);
      }
      const [a, b] = taken as [
        ConversationRuntimeTurn,
        ConversationRuntimeTurn,
      ];
      const outcomeOf = (turn: { turn_id: typeof a.turn_id }) =>
        h.turns.queue.outcome(turn.turn_id, h.at());
      const expired = { outcome: "failed", reason: "lease_expired" } as const;

      h.advance(CONVERSATION_TURN_FIRST_BEAT_LEASE_MS - 1);
      expect(await h.beat([b])).toEqual({ lost: [], expired: [] });
      expect(await outcomeOf(lost)).toBe("pending");
      h.advance(1);
      expect(await outcomeOf(lost)).toEqual(expired);
      // Its runtime had it after all: neither its beat nor its answer is taken.
      expect(await h.beat([a, b])).toEqual({
        lost: [a.turn_id],
        expired: [a.turn_id],
      });
      expect(await h.report(a)).toBe("lease_expired");
      expect(await outcomeOf(lost)).toEqual(expired);
      const next = await h.take(runtimeB);
      expect(next.turn_id).toBe(behind.turn_id);
      expect(await h.report(next, done, runtimeB)).toBe("recorded");

      while (h.at().getTime() + 20_000 < given + CONVERSATION_TURN_LEASE_MS) {
        h.advance(20_000);
        expect(await h.beat([b])).toEqual({ lost: [], expired: [] });
      }
      h.advance(given + CONVERSATION_TURN_LEASE_MS - 1 - h.at().getTime());
      expect(await outcomeOf(heard)).toBe("pending");
      h.advance(1);
      expect(await outcomeOf(heard)).toEqual(expired);
    });

    test("each beat moves a lease's end 30 s on, never past the end the lease was given; a beat at that end brings nothing back", async () => {
      const h = harness(subject);
      const turn = await h.enqueue();
      const taken = await h.take();
      const outcome = () => h.turns.queue.outcome(turn.turn_id, h.at());

      // Beats 20 s apart: each lands inside the 30 s the one before gave.
      for (let ms = 20_000; ms < CONVERSATION_TURN_LEASE_MS; ms += 20_000) {
        h.advance(20_000);
        expect([ms, await h.beat([taken])]).toEqual([
          ms,
          { lost: [], expired: [] },
        ]);
        expect([ms, await outcome()]).toEqual([ms, "pending"]);
      }
      // The last beat, at 140 s, gave it to 150 s and not to 170 s.
      h.advance(9_999);
      expect(await outcome()).toBe("pending");
      h.advance(1);
      // Before anything else looked at the queue: the lease is over all the same.
      expect(await h.beat([taken])).toEqual({
        lost: [taken.turn_id],
        expired: [taken.turn_id],
      });
      expect(await outcome()).toEqual({
        outcome: "failed",
        reason: "lease_expired",
      });
      expect(await h.report(taken)).toBe("lease_expired");
    });

    test("a beat keeps no lease but its runtime's own, and names what that runtime holds no longer: a turn reported, another's, one still waiting and one unknown are lost, and only a lease that ran out is expired", async () => {
      const h = harness(subject);
      const mine = await h.enqueue();
      const waiting = await h.enqueue({ sameTopicAs: mine });
      const reported = await h.enqueue();
      const others = await h.enqueue();
      const a = await h.take();
      const r = await h.take();
      const o = await h.take(runtimeB);
      expect([a.turn_id, r.turn_id, o.turn_id]).toEqual([
        mine.turn_id,
        reported.turn_id,
        others.turn_id,
      ]);
      expect(await h.report(r)).toBe("recorded");
      const lease = () =>
        conversationTurnLeaseIdSchema.parse(crypto.randomUUID());
      const unknown = {
        turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
        lease_id: lease(),
      };
      const outcomeOf = (turn: { turn_id: typeof a.turn_id }) =>
        h.turns.queue.outcome(turn.turn_id, h.at());

      h.advance(1_000);
      expect(
        await h.beat([
          a,
          r,
          o,
          { turn_id: waiting.turn_id, lease_id: lease() },
          unknown,
        ]),
      ).toEqual({
        lost: [r.turn_id, o.turn_id, waiting.turn_id, unknown.turn_id],
        expired: [],
      });
      // Its own turn under another lease, and another runtime under its lease.
      h.advance(19_000);
      expect(await h.beat([{ ...a, lease_id: lease() }])).toEqual({
        lost: [a.turn_id],
        expired: [],
      });
      expect(await h.beat([a], runtimeB)).toEqual({
        lost: [a.turn_id],
        expired: [],
      });

      // Neither of those kept it: it ends 30 s after its own beat, at 31 s.
      h.advance(10_999);
      expect(await outcomeOf(mine)).toBe("pending");
      h.advance(1);
      expect(await h.beat([a])).toEqual({
        lost: [a.turn_id],
        expired: [a.turn_id],
      });
      expect(await outcomeOf(mine)).toEqual({
        outcome: "failed",
        reason: "lease_expired",
      });
      // Ended, it stays lost and expired to its runtime, and its report is refused.
      expect(await h.beat([a])).toEqual({
        lost: [a.turn_id],
        expired: [a.turn_id],
      });
      expect(await h.report(a)).toBe("lease_expired");
      // The other runtime's lease, named in a beat not its own, was not shortened.
      h.advance(60_000);
      expect(await outcomeOf(others)).toBe("pending");
      expect(await h.report(o, done, runtimeB)).toBe("recorded");
    });

    test("a turn no runtime takes in time ends as not taken, and none takes it after", async () => {
      const h = harness(subject);
      const turn = await h.enqueue({ takeInMs: 30_000 });

      h.advance(29_999);
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      h.advance(1);

      // No runtime asked for a turn, held one or reported one all that time.
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
    });

    test("a turn queued to wait 2 min with no runtime there waits it out: not ended a second before, ended untaken at it, and none takes it after", async () => {
      expect(PERSON_TURN_TAKE_MS).toBe(2 * 60_000);
      const h = harness(subject);
      const turn = await h.enqueue({ takeInMs: PERSON_TURN_TAKE_MS });

      h.advance(PERSON_TURN_TAKE_MS - 1_000);
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe("pending");
      h.advance(1_000);

      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
    });

    // The runtime holds one turn and asks for none; a look at the queue while
    // it does finds it there.
    for (const [takeMs, since, waitsUntil] of [
      [PERSON_TURN_TAKE_MS, 29_999, PERSON_TURN_TAKE_MS],
      [PERSON_TURN_TAKE_MS, 30_001, 30_001 + PERSON_TURN_TAKE_MS],
      // A longer wait starts again at its half alone.
      // (Four minutes: its half comes while the held turn still has its lease.)
      [4 * 60_000, 90_000, 4 * 60_000],
      [4 * 60_000, 135_000, 135_000 + 4 * 60_000],
    ] as const) {
      test(`a turn queued to wait ${takeMs} ms, ${since} ms into its wait, seen by a runtime that is there, ends ${waitsUntil} ms after it was queued if the runtime then goes quiet`, async () => {
        const h = harness(subject);
        await h.enqueue();
        const held = await h.take();
        const waiting = await h.enqueue({ takeInMs: takeMs });

        // Beats alone keep the held turn's lease up to then.
        for (let left = since; left > 0; left -= 20_000) {
          h.advance(Math.min(left, 20_000));
          if (left > 20_000) await h.beat([held]);
        }
        // Its last beat: the lease ends 30 s on, with nothing left of the runtime.
        await h.beat([held]);
        await h.turns.queue.outcome(held.turn_id, h.at());
        h.advance(waitsUntil - since - 1);
        expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toBe(
          "pending",
        );
        h.advance(1);
        expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toEqual({
          outcome: "failed",
          reason: "not_taken",
        });
      });
    }

    test("a turn queued to wait 30 s beside one queued to wait 2 min ends at its own 30 s: the longer wait is not its", async () => {
      const h = harness(subject);
      const person = await h.enqueue({ takeInMs: PERSON_TURN_TAKE_MS });
      const operator = await h.enqueue({
        takeInMs: 30_000,
        requester: { kind: "operator", id: "ops@api-host" },
      });

      h.advance(30_000);

      expect(await h.turns.queue.outcome(operator.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
      expect(await h.turns.queue.outcome(person.turn_id, h.at())).toBe(
        "pending",
      );
    });

    test("mentions that waited with no runtime are handed out in the order they came in once one is back, each person's first before anyone's second", async () => {
      const h = harness(subject);
      const ann = { kind: "user", id: "U0ANN" } as const;
      const bob = { kind: "user", id: "U0BOB" } as const;
      const queued = [];
      for (const requester of [ann, ann, bob, bob]) {
        queued.push(
          await h.enqueue({ takeInMs: PERSON_TURN_TAKE_MS, requester }),
        );
        h.advance(10_000);
      }
      const [annFirst, annSecond, bobFirst, bobSecond] = queued;

      // No runtime for 1 min 50 s after the first came in: none has ended.
      h.advance(PERSON_TURN_TAKE_MS - 10_000 - queued.length * 10_000);
      for (const turn of queued) {
        expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe(
          "pending",
        );
      }

      const taken: (string | undefined)[] = [];
      for (let i = 0; i < queued.length; i += 1) {
        taken.push((await h.take()).turn_id);
      }
      expect(taken).toEqual([
        annFirst?.turn_id,
        bobFirst?.turn_id,
        annSecond?.turn_id,
        bobSecond?.turn_id,
      ]);
    });

    test("a turn that ended untaken is passed over: the ones behind it are handed out, oldest first", async () => {
      const h = harness(subject);
      const untaken = await h.enqueue({ takeInMs: 10_000 });
      const second = await h.enqueue({ takeInMs: 60_000 });
      const third = await h.enqueue({ takeInMs: 60_000 });

      h.advance(10_000);

      expect(await h.turns.queue.outcome(untaken.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
      expect((await h.take()).turn_id).toBe(second.turn_id);
      expect((await h.take(runtimeB)).turn_id).toBe(third.turn_id);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
    });

    test("a runtime that asks past a waiting turn's take time is handed it: nothing had ended it", async () => {
      const h = harness(subject);
      const turn = await h.enqueue({ takeInMs: 30_000 });

      h.advance(45_000);

      expect((await h.take()).turn_id).toBe(turn.turn_id);
    });

    test("while the runtime has no room to ask, a called turn waits past its take time, not ended, and goes ahead of an engaged one queued before it at the runtime's next ask", async () => {
      const h = harness(subject);
      const out = [
        await h.enqueue({ requester: { kind: "user", id: "U0OUT1" } }),
        await h.enqueue({ requester: { kind: "user", id: "U0OUT2" } }),
      ];
      const taken = [await h.take(), await h.take()];
      expect(taken.map((turn) => turn.turn_id)).toEqual(
        out.map((turn) => turn.turn_id),
      );
      const engaged = await h.enqueue({
        priorityClass: "engaged",
        requester: { kind: "agent", id: "agent-wait" },
      });
      const called = await h.enqueue({
        requester: { kind: "user", id: "U0WAIT" },
      });

      // Past both waits' take time, and again just before the leases end.
      for (const ms of [31_000, CONVERSATION_TURN_LEASE_MS - 31_001]) {
        h.advance(ms);
        expect(await h.turns.queue.outcome(called.turn_id, h.at())).toBe(
          "pending",
        );
        expect(await h.turns.queue.outcome(engaged.turn_id, h.at())).toBe(
          "pending",
        );
      }
      await h.report(taken[0] as ConversationRuntimeTurn);

      expect((await h.take()).turn_id).toBe(called.turn_id);
      await h.report(taken[1] as ConversationRuntimeTurn);
      expect((await h.take()).turn_id).toBe(engaged.turn_id);
    });

    test("a turn no person called waits while the runtime has no room to ask, as a called one does, and runs at its next ask", async () => {
      const h = harness(subject);
      const agent = { kind: "agent", id: "agent-uncalled" } as const;
      // The runtime's room: three turns no person called.
      for (let i = 0; i < 3; i += 1) {
        await h.enqueue({ priorityClass: "engaged", requester: agent });
      }
      const waiting = [
        await h.enqueue({ priorityClass: "engaged", requester: agent }),
        await h.enqueue({ priorityClass: "overheard", requester: agent }),
      ];
      const taken = [];
      for (let i = 0; i < 3; i += 1) taken.push(await h.take());

      h.advance(100_000);
      for (const turn of waiting) {
        expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBe(
          "pending",
        );
      }
      await h.report(taken[0] as ConversationRuntimeTurn);
      const first = await h.take();
      await h.report(taken[1] as ConversationRuntimeTurn);
      const second = await h.take();

      expect([first.turn_id, second.turn_id]).toEqual(
        waiting.map((turn) => turn.turn_id),
      );
    });

    test("a runtime that holds a turn and goes quiet: a waiting turn ends untaken only once that lease has run out and its take time after it", async () => {
      const h = harness(subject);
      const held = await h.enqueue();
      const waiting = await h.enqueue();
      // The runtime takes one turn and is never heard of again.
      expect((await h.take()).turn_id).toBe(held.turn_id);

      h.advance(31_000);
      expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toBe(
        "pending",
      );
      h.advance(CONVERSATION_TURN_LEASE_MS - 31_001);
      expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toBe(
        "pending",
      );
      h.advance(1);
      expect(await h.turns.queue.outcome(held.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "lease_expired",
      });
      h.advance(29_998);
      expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toBe(
        "pending",
      );
      h.advance(1);
      expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("a runtime that reports held its turn till then: a waiting turn's take time starts again from the report", async () => {
      const h = harness(subject);
      await h.enqueue({ requester: { kind: "user", id: "U0OUT1" } });
      await h.enqueue({ requester: { kind: "user", id: "U0OUT2" } });
      const taken = [await h.take(), await h.take()];
      const waiting = await h.enqueue({
        requester: { kind: "user", id: "U0WAIT" },
      });

      // Nothing looks at the queue until both report, long past its take time.
      h.advance(100_000);
      for (const turn of taken) await h.report(turn);
      h.advance(29_999);
      expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toBe(
        "pending",
      );
      h.advance(1);
      expect(await h.turns.queue.outcome(waiting.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("a topic's second turn waits while its first is out, and is taken once that one ends", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      const second = await h.enqueue({ sameTopicAs: first });
      const other = await h.enqueue();

      const a = await h.take();
      // The second is older than the other topic's, but its topic is busy.
      const b = await h.take();
      expect([a.turn_id, b.turn_id]).toEqual([first.turn_id, other.turn_id]);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();

      await h.report(a);
      expect((await h.take()).turn_id).toBe(second.turn_id);
    });

    test("a called turn goes before an engaged one, and an engaged one before an overheard one, whichever was queued first", async () => {
      const h = harness(subject);
      const agent = { kind: "agent", id: "agent-order" } as const;
      const overheard = await h.enqueue({
        priorityClass: "overheard",
        requester: agent,
      });
      const engaged = await h.enqueue({
        priorityClass: "engaged",
        requester: agent,
      });
      const called = await h.enqueue({
        priorityClass: "called",
        requester: { kind: "user", id: "U0CALLED" },
      });

      const taken = [
        (await h.take()).turn_id,
        (await h.take()).turn_id,
        (await h.take()).turn_id,
      ];

      expect(taken).toEqual([
        called.turn_id,
        engaged.turn_id,
        overheard.turn_id,
      ]);
    });

    test("among turns of one class the requester with fewer turns out goes first, and with as many the turn queued first", async () => {
      const h = harness(subject);
      const many = { kind: "user", id: "U0MANY" } as const;
      const few = { kind: "user", id: "U0FEW" } as const;
      const manyFirst = await h.enqueue({ requester: many });
      const manySecond = await h.enqueue({ requester: many });
      const manyThird = await h.enqueue({ requester: many });
      const fewFirst = await h.enqueue({ requester: few });
      const fewSecond = await h.enqueue({ requester: few });

      const taken = [];
      for (let i = 0; i < 5; i += 1) taken.push((await h.take()).turn_id);

      expect(taken).toEqual([
        // Neither has a turn out: the turn queued first.
        manyFirst.turn_id,
        // One out against none.
        fewFirst.turn_id,
        // One out each: the turn queued first again.
        manySecond.turn_id,
        // Two out against one.
        fewSecond.turn_id,
        manyThird.turn_id,
      ]);
    });

    test("a requester's turn that ended is no longer counted against them", async () => {
      const h = harness(subject);
      const many = { kind: "user", id: "U0MANY" } as const;
      const few = { kind: "user", id: "U0FEW" } as const;
      await h.enqueue({ requester: many });
      const manySecond = await h.enqueue({ requester: many });
      const fewFirst = await h.enqueue({ requester: few });

      // The first is out and ends: neither requester has a turn out again.
      await h.report(await h.take());

      expect((await h.take()).turn_id).toBe(manySecond.turn_id);
      expect((await h.take()).turn_id).toBe(fewFirst.turn_id);
    });

    test("with no called turn waiting, turns no person called are handed at every ask", async () => {
      const h = harness(subject);
      const agent = { kind: "agent", id: "agent-fill" } as const;
      const queued = [];
      for (const priorityClass of [
        "engaged",
        "overheard",
        "engaged",
        "overheard",
        "engaged",
      ] as const) {
        queued.push(await h.enqueue({ priorityClass, requester: agent }));
      }

      const taken = [];
      for (let i = 0; i < 5; i += 1) taken.push((await h.take()).turn_id);

      // Engaged turns before overheard ones, each class in the order queued.
      const byClass = [queued[0], queued[2], queued[4], queued[1], queued[3]];
      expect<(string | undefined)[]>(taken).toEqual(
        byClass.map((turn) => turn?.turn_id),
      );
    });

    test("while turns of each class wait, a called turn queued last is handed at the runtime's next ask", async () => {
      const h = harness(subject);
      const agent = { kind: "agent", id: "agent-full" } as const;
      for (let i = 0; i < 4; i += 1) {
        await h.enqueue({ priorityClass: "engaged", requester: agent });
      }
      const out = [];
      for (let i = 0; i < 4; i += 1) out.push(await h.take());
      // Requesters with no turn out, as the caller has none: only the class
      // puts the called turn first.
      await h.enqueue({
        priorityClass: "overheard",
        requester: { kind: "agent", id: "agent-idle-one" },
      });
      await h.enqueue({
        priorityClass: "engaged",
        requester: { kind: "agent", id: "agent-idle-two" },
      });
      const called = await h.enqueue({
        requester: { kind: "user", id: "U0LAST" },
      });

      await h.report(out[0] as ConversationRuntimeTurn);

      expect((await h.take()).turn_id).toBe(called.turn_id);
    });

    test("one person mentions in five threads at once: all five are handed out, the fifth too", async () => {
      const h = harness(subject);
      const one = { kind: "user", id: "U0FIVE" } as const;
      const topics = [];
      for (let i = 0; i < 5; i += 1) {
        topics.push(await h.enqueue({ requester: one }));
      }

      const taken = [];
      for (let i = 0; i < 5; i += 1) taken.push((await h.take()).turn_id);

      expect(taken).toEqual(topics.map((turn) => turn.turn_id));
    });

    test("a runtime with room for four: one person's next turn goes behind another person's who has run fewer, and at the ask after a turn ends", async () => {
      const h = harness(subject);
      const one = { kind: "user", id: "U0FIVE" } as const;
      const topics = [];
      for (let i = 0; i < 5; i += 1) {
        topics.push(await h.enqueue({ requester: one }));
      }
      const other = await h.enqueue({
        requester: { kind: "user", id: "U0OTHER" },
      });

      // The runtime asks four times, its room, and again once a turn ends.
      const taken = [];
      for (let i = 0; i < 4; i += 1) taken.push(await h.take());
      await h.report(taken[0] as ConversationRuntimeTurn);

      expect<(string | undefined)[]>(taken.map((turn) => turn.turn_id)).toEqual(
        [
          topics[0]?.turn_id,
          other.turn_id,
          topics[1]?.turn_id,
          topics[2]?.turn_id,
        ],
      );
      expect<string | undefined>((await h.take()).turn_id).toBe(
        topics[3]?.turn_id,
      );
    });

    /**
     * Two runtimes that ask, `a` the one that ran a topic's first turn and
     * reported it just now, and the topic's next turn, queued since.
     */
    async function held(
      options: {
        origin?: ConversationRuntimeToken["origin"];
        result?: ConversationTurnResult;
        priorityClass?: ConversationTurnPriorityClass;
      } = {},
    ) {
      const h = harness(subject);
      const seat = seatOf();
      const a = await subject.token(seat, options.origin ?? "enrolled");
      const b = await subject.token(seatOf(), "enrolled");
      const first = await h.enqueue();
      const taken = await h.ask(runtimeA, a);
      if (taken === null) throw new Error("no turn was taken");
      h.advance(5_000);
      await h.report(taken, options.result ?? done, runtimeA, a);
      const next = await h.enqueue({
        sameTopicAs: first,
        priorityClass: options.priorityClass ?? "called",
      });
      return {
        h,
        seat,
        next,
        a: () => h.ask(runtimeA, a).then((turn) => turn?.turn_id ?? null),
        b: () => h.ask(runtimeB, b).then((turn) => turn?.turn_id ?? null),
        tokens: { a, b },
      };
    }

    test("a topic's next turn goes to the runtime that ran its last one while that one is asking", async () => {
      const s = await held();
      // The other asks first.
      expect(await s.b()).toBeNull();
      expect(await s.a()).toBe(s.next.turn_id);
    });

    test("another runtime takes the turn once the head start is over, not a moment before", async () => {
      const s = await held();
      s.h.advance(CONVERSATION_TOPIC_HOLDER_HEAD_START_MS - 1);
      expect(await s.b()).toBeNull();
      if (subject.queue.nextTimedChange !== undefined) {
        const over = new Date(s.h.at().getTime() + 1);
        expect(await subject.queue.nextTimedChange(s.h.at())).toEqual(over);
        // Over, it is no change to come.
        expect(await subject.queue.nextTimedChange(over)).not.toEqual(over);
      }
      s.h.advance(1);
      expect(await s.b()).toBe(s.next.turn_id);
    });

    test("a turn queued before its topic's last one ended has its head start from that end, and one queued long after from its queueing", async () => {
      const h = harness(subject);
      const a = await subject.token(seatOf(), "enrolled");
      const b = await subject.token(seatOf(), "enrolled");
      const first = await h.enqueue();
      const second = await h.enqueue({ sameTopicAs: first });
      const one = await h.ask(runtimeA, a);
      if (one === null) throw new Error("no turn was taken");
      h.advance(20_000);
      await h.report(one, done, runtimeA, a);
      h.advance(CONVERSATION_TOPIC_HOLDER_HEAD_START_MS - 1);
      expect(await h.ask(runtimeB, b)).toBeNull();
      const two = await h.ask(runtimeA, a);
      expect(two?.turn_id).toBe(second.turn_id);
      if (two === null) throw new Error("no turn was taken");
      await h.report(two, done, runtimeA, a);

      h.advance(60_000);
      const third = await h.enqueue({ sameTopicAs: first });
      h.advance(CONVERSATION_TOPIC_HOLDER_HEAD_START_MS - 1);
      expect(await h.ask(runtimeB, b)).toBeNull();
      h.advance(1);
      expect((await h.ask(runtimeB, b))?.turn_id).toBe(third.turn_id);
    });

    test("a runtime waiting out a head start takes the turn as it ends, no later", async () => {
      const s = await held();
      const from = s.h.at().getTime();
      const taken = await s.h.turns.nextTurn({
        runtimeId: runtimeB,
        token: s.tokens.b,
        waitMs: 20_000,
      });
      expect(taken?.turn_id).toBe(s.next.turn_id);
      expect(s.h.at().getTime() - from).toBe(
        CONVERSATION_TOPIC_HOLDER_HEAD_START_MS,
      );
    });

    test("a holder gone, or one whose token was taken back, gives no head start", async () => {
      const revoked = await held();
      await subject.takeBack(revoked.tokens.a);
      expect(await revoked.b()).toBe(revoked.next.turn_id);

      // Silent since it took the turn, and the turn queued only now.
      const h = harness(subject);
      const a = await subject.token(seatOf(), "enrolled");
      const b = await subject.token(seatOf(), "enrolled");
      const first = await h.enqueue();
      const taken = await h.ask(runtimeA, a);
      if (taken === null) throw new Error("no turn was taken");
      h.advance(1_000);
      await h.report(taken, done, runtimeA, a);
      h.advance(CONVERSATION_RUNTIME_STALE_MS - 1_000);
      const next = await h.enqueue({ sameTopicAs: first });
      expect(await h.ask(runtimeB, b)).toBeNull();
      h.advance(1);
      expect((await h.ask(runtimeB, b))?.turn_id).toBe(next.turn_id);
    });

    test("a runtime whose last turn of the topic failed, or whose engine has idled out, gives no head start", async () => {
      const failed = await held({
        result: { outcome: "failed", reason: "engine_failed" },
      });
      expect(await failed.b()).toBe(failed.next.turn_id);

      const h = harness(subject);
      const a = await subject.token(seatOf(), "enrolled");
      const b = await subject.token(seatOf(), "enrolled");
      const first = await h.enqueue();
      const taken = await h.ask(runtimeA, a);
      if (taken === null) throw new Error("no turn was taken");
      await h.report(taken, done, runtimeA, a);
      h.advance(CONVERSATION_TOPIC_SESSION_IDLE_MS);
      // Still there: it asked just now.
      await subject.asked(a, h.at());
      const next = await h.enqueue({ sameTopicAs: first });
      expect((await h.ask(runtimeB, b))?.turn_id).toBe(next.turn_id);
    });

    test("a called turn inside its head start is not passed over for an engaged one", async () => {
      const s = await held();
      const agent = { kind: "agent", id: "agent-low" } as const;
      const engaged = await s.h.enqueue({
        priorityClass: "engaged",
        requester: agent,
      });
      expect(await s.b()).toBeNull();
      // One of its own class, no one's to keep, goes meanwhile.
      const called = await s.h.enqueue({
        requester: { kind: "user", id: "U0BESIDE" },
      });
      expect(await s.b()).toBe(called.turn_id);
      expect(await s.b()).toBeNull();
      s.h.advance(CONVERSATION_TOPIC_HOLDER_HEAD_START_MS);
      expect(await s.b()).toBe(s.next.turn_id);
      expect(await s.b()).toBe(engaged.turn_id);
    });

    test("a called turn goes ahead of an engaged one inside its head start", async () => {
      const s = await held({ priorityClass: "engaged" });
      const called = await s.h.enqueue();
      expect(await s.b()).toBe(called.turn_id);
      expect(await s.b()).toBeNull();
      expect(await s.a()).toBe(s.next.turn_id);
    });

    test("one runtime, and one that came back, never waits a head start", async () => {
      const one = await held();
      expect(await one.a()).toBe(one.next.turn_id);

      // The seat's next process, under the token it enrolled for, and one
      // that asks while the row of the token before still stands.
      const back = await held();
      const again = await subject.token(back.seat, "enrolled");
      const taken = await back.h.ask(runtimeC, again);
      expect(taken?.turn_id).toBe(back.next.turn_id);

      const h = harness(subject);
      const token = await subject.token(seatOf(), "enrolled");
      const first = await h.enqueue();
      const ran = await h.ask(runtimeA, token);
      if (ran === null) throw new Error("no turn was taken");
      await h.report(ran, done, runtimeA, token);
      const next = await h.enqueue({ sameTopicAs: first });
      expect((await h.ask(runtimeC, token))?.turn_id).toBe(next.turn_id);
    });

    test("a turn run under an env token, or under none, leaves no head start", async () => {
      const env = await held({ origin: "env" });
      expect(await env.b()).toBe(env.next.turn_id);

      const h = harness(subject);
      const b = await subject.token(seatOf(), "enrolled");
      const first = await h.enqueue();
      await h.report(await h.take());
      const next = await h.enqueue({ sameTopicAs: first });
      expect((await h.ask(runtimeB, b))?.turn_id).toBe(next.turn_id);
    });

    test("over seeded runs of enqueues, leases, beats, reports and leases running out, a topic never has two turns out, each lease hands out the first of the lease order, a beat loses only the leases that ran out, and every turn ends", async () => {
      for (const seed of [20261206, 7, 4620]) {
        // A fresh queue for each run.
        subject = await subjectOf();
        const h = harness(subject);
        // mulberry32: the same run for the same seed, on every queue.
        let state = seed;
        const random = () => {
          state = (state + 0x6d2b79f5) | 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = <T>(items: readonly T[]): T =>
          items[Math.floor(random() * items.length)] as T;
        const callers = ["U0ONE", "U0TWO", "U0THREE"].map(
          (id) => ({ kind: "user", id }) as const,
        );
        const agents = ["agent-one", "agent-two"].map(
          (id) => ({ kind: "agent", id }) as const,
        );
        type Modelled = LeaseCandidate & {
          turn: QueuedConversationTurn;
          state: "queued" | "leased" | "ended";
          taken?: ConversationRuntimeTurn;
          /** When its lease runs out, and the end it was given. */
          leaseEnds?: number;
          endsBy?: number;
        };
        const model: Modelled[] = [];
        const topicOf = (entry: Modelled) => entry.turn.scope.topic_id;
        const out = () => model.filter((entry) => entry.state === "leased");
        // What the queue's rules say goes next: the first, by the lease order, of each free topic's first waiting turn.
        const next = () => {
          const busy = new Set(out().map(topicOf));
          const heads = new Map<string, Modelled>();
          for (const entry of model) {
            if (entry.state !== "queued" || busy.has(topicOf(entry))) continue;
            if (!heads.has(topicOf(entry))) heads.set(topicOf(entry), entry);
          }
          const counts = new Map<string, number>();
          for (const entry of out()) {
            const requester = entry.requester ?? "";
            counts.set(requester, (counts.get(requester) ?? 0) + 1);
          }
          return leaseOrder([...heads.values()], counts)[0] ?? null;
        };
        const lease = async (step: string) => {
          const expected = next();
          const taken = await h.turns.nextTurn({
            runtimeId: runtimeA,
            waitMs: 0,
          });
          // No turn of a topic that has one out.
          expect([
            step,
            taken !== null &&
              out().some((entry) => topicOf(entry) === taken.scope.topic_id),
          ]).toEqual([step, false]);
          expect([step, taken?.turn_id ?? null]).toEqual([
            step,
            expected?.turn.turn_id ?? null,
          ]);
          if (taken === null || expected === null) return false;
          expected.state = "leased";
          expected.taken = taken;
          expected.endsBy = h.at().getTime() + CONVERSATION_TURN_LEASE_MS;
          expected.leaseEnds = expected.endsBy;
          return true;
        };
        // Time passes: the leases whose end has come are over.
        const pass = (ms: number) => {
          h.advance(ms);
          for (const entry of out()) {
            if ((entry.leaseEnds ?? 0) <= h.at().getTime()) {
              entry.state = "ended";
            }
          }
        };
        for (let event = 0; event < 60; event += 1) {
          const step = `seed ${seed}, event ${event}`;
          // Every third event the runtime beats for all it took and has not
          // reported: those still out are kept 30 s more, the rest are lost.
          if (event % 3 === 0) {
            const named = model.filter((entry) => entry.taken !== undefined);
            const held = out();
            const beat =
              named.length === 0
                ? { lost: [] }
                : await h.beat(named.flatMap((entry) => entry.taken ?? []));
            expect([step, beat.lost]).toEqual([
              step,
              named
                .filter((entry) => !held.includes(entry))
                .map((entry) => entry.turn.turn_id),
            ]);
            for (const entry of held) {
              entry.leaseEnds = Math.min(
                entry.endsBy ?? 0,
                h.at().getTime() + CONVERSATION_TURN_BEAT_LEASE_MS,
              );
            }
          }
          const roll = random();
          if (roll < 0.4) {
            const priorityClass = pick([
              "called",
              "called",
              "engaged",
              "overheard",
            ] as const);
            const requester =
              priorityClass === "called" ? pick(callers) : pick(agents);
            // Half the time behind another turn of a topic queued before.
            const behind =
              model.length > 0 && random() < 0.5 ? pick(model) : undefined;
            const turn = await h.enqueue({
              ...(behind === undefined ? {} : { sameTopicAs: behind.turn }),
              priorityClass,
              requester,
              // Longer than the run: no waiting turn ends untaken in it.
              takeInMs: 24 * 60 * 60_000,
            });
            model.push({
              turn,
              priorityClass,
              requester: leaseRequester(requester.kind, requester.id),
              seq: model.length,
              state: "queued",
            });
          } else if (roll < 0.75) {
            await lease(step);
          } else if (roll < 0.95) {
            const held = out();
            if (held.length === 0) continue;
            const entry = pick(held);
            if (entry.taken === undefined) throw new Error("no lease kept");
            expect([step, await h.report(entry.taken)]).toEqual([
              step,
              "recorded",
            ]);
            entry.state = "ended";
          } else {
            // The leases beaten for run out, or every lease out at once.
            pass(
              event % 2 === 0
                ? CONVERSATION_TURN_BEAT_LEASE_MS
                : CONVERSATION_TURN_LEASE_MS,
            );
          }
        }
        // Whatever still waits is handed out and reported, in the same order.
        for (let left = model.length; left >= 0; left -= 1) {
          while (await lease(`seed ${seed}, at the end`)) {}
          for (const entry of out()) {
            if (entry.taken === undefined) throw new Error("no lease kept");
            await h.report(entry.taken);
            entry.state = "ended";
          }
          if (model.every((entry) => entry.state === "ended")) break;
        }
        for (const entry of model) {
          const outcome = await h.turns.queue.outcome(
            entry.turn.turn_id,
            h.at(),
          );
          // Ended, or ended long enough ago in the run to be forgotten since.
          expect([seed, entry.seq, outcome === "pending"]).toEqual([
            seed,
            entry.seq,
            false,
          ]);
        }
      }
    }, 120_000);

    test("a turn queued behind its topic's turn waits its take time again from that turn's end", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      const second = await h.enqueue({ sameTopicAs: first });
      const a = await h.take();

      // Past the second's own take time, while the first is still out.
      h.advance(60_000);
      expect(await h.turns.queue.outcome(second.turn_id, h.at())).toBe(
        "pending",
      );
      await h.report(a);
      h.advance(29_000);
      expect((await h.take()).turn_id).toBe(second.turn_id);
    });

    test("one queued behind its topic's turn is not handed out past its leaseBy: it ends stale; freed in time, it is", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      const late = await h.enqueue({
        sameTopicAs: first,
        leaseBy: new Date(h.at().getTime() + 30_000),
      });
      const a = await h.take();
      h.advance(30_001);
      await h.report(a);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
      expect(await h.turns.queue.outcome(late.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "stale",
      });

      const second = await h.enqueue();
      const soon = await h.enqueue({
        sameTopicAs: second,
        leaseBy: new Date(h.at().getTime() + 30_000),
      });
      const b = await h.take();
      // At its leaseBy to the millisecond: still handed out.
      h.advance(30_000);
      await h.report(b);
      expect((await h.take()).turn_id).toBe(soon.turn_id);
    });

    test("while the runtime has no room to ask, an overheard turn past its leaseBy is dropped before it is handed out, while an engaged turn beside it waits on and runs", async () => {
      const h = harness(subject);
      const agent = { kind: "agent", id: "agent-fresh" } as const;
      // The runtime's room, taken by three turns no person called.
      for (let i = 0; i < 3; i += 1) {
        await h.enqueue({ priorityClass: "engaged", requester: agent });
      }
      const taken = [];
      for (let i = 0; i < 3; i += 1) taken.push(await h.take());
      const overheard = await h.enqueue({
        priorityClass: "overheard",
        requester: agent,
        leaseBy: new Date(h.at().getTime() + 100_000),
      });
      const engaged = await h.enqueue({
        priorityClass: "engaged",
        requester: agent,
      });

      h.advance(100_000);
      expect(await h.turns.queue.outcome(overheard.turn_id, h.at())).toBe(
        "pending",
      );
      h.advance(1);
      expect(await h.turns.queue.outcome(overheard.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "stale",
      });
      expect(await h.turns.queue.outcome(engaged.turn_id, h.at())).toBe(
        "pending",
      );
      await h.report(taken[0] as ConversationRuntimeTurn);
      await h.report(taken[1] as ConversationRuntimeTurn);

      expect((await h.take()).turn_id).toBe(engaged.turn_id);
      // The dropped one is never handed out, though the runtime asks again.
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
    });

    test("one queued behind a turn whose lease runs out waits from the lease's end", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      const second = await h.enqueue({ sameTopicAs: first });
      await h.take();
      h.advance(CONVERSATION_TURN_LEASE_MS);
      expect(await h.turns.queue.outcome(first.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "lease_expired",
      });
      h.advance(30_000);
      expect(await h.turns.queue.outcome(second.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("an input's attempt is queued once; a retry under the next number is a turn of its own, run after the first", async () => {
      const h = harness(subject);
      const inputId: ConversationInputId = conversationInputIdSchema.parse(
        crypto.randomUUID(),
      );
      const entry = (attempt: number) => ({
        inputId,
        attempt,
        priorityClass: "called" as const,
        requester: { kind: "user" as const, id: "U0QUEUE" },
        takeBy: new Date(h.at().getTime() + 30_000),
        now: h.at(),
      });
      const first = await subject.turn();
      // The same event again, as another turn of the same topic.
      const again = await subject.turn(first);
      const retry = await subject.turn(first);

      expect(await h.turns.queue.enqueue(first, entry(1))).toBe("queued");
      expect(await h.turns.queue.enqueue(again, entry(1))).toBe("duplicate");
      expect(await h.turns.queue.enqueue(retry, entry(2))).toBe("queued");
      await expect(h.turns.queue.enqueue(first, entry(3))).rejects.toThrow(
        /already queued/,
      );
      await expect(
        h.turns.queue.enqueue(await subject.turn(), entry(0)),
      ).rejects.toThrow(/attempt/);

      const a = await h.take();
      expect(a.turn_id).toBe(first.turn_id);
      // The retry is of the same topic: it waits for the first to end.
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
      await h.report(a, { outcome: "failed", reason: "engine_failed" });
      expect((await h.take()).turn_id).toBe(retry.turn_id);
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
      expect(await h.turns.queue.outcome(again.turn_id, h.at())).toBeNull();
    });

    test("ten minutes after its end a turn is forgotten, and its input's attempt is still not queued again", async () => {
      const h = harness(subject);
      const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
      const turn = await subject.turn();
      await h.turns.queue.enqueue(turn, {
        inputId,
        attempt: 1,
        priorityClass: "called" as const,
        requester: { kind: "user" as const, id: "U0QUEUE" },
        takeBy: new Date(h.at().getTime() + 30_000),
        now: h.at(),
      });
      const taken = await h.take();
      expect(await h.report(taken)).toBe("recorded");

      h.advance(ENDED_TURN_KEPT_MS - 1);
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toEqual(done);
      h.advance(1);
      // A poll sweeps the queue.
      expect(
        await h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 }),
      ).toBeNull();
      expect(await h.turns.queue.outcome(turn.turn_id, h.at())).toBeNull();
      expect(await h.report(taken)).toBe("unknown_turn");
      expect(
        await h.turns.queue.enqueue(await subject.turn(turn), {
          inputId,
          attempt: 1,
          priorityClass: "called" as const,
          requester: { kind: "user" as const, id: "U0QUEUE" },
          takeBy: new Date(h.at().getTime() + 30_000),
          now: h.at(),
        }),
      ).toBe("duplicate");
    });

    test("a turn behind one that is forgotten still waits from that one's end", async () => {
      const h = harness(subject);
      const first = await h.enqueue();
      // Its take time outlasts the first's being remembered.
      const second = await h.enqueue({
        sameTopicAs: first,
        takeInMs: 11 * 60_000,
      });
      const a = await h.take();
      h.advance(2 * 60_000);
      await h.report(a);

      h.advance(ENDED_TURN_KEPT_MS + 30_000);
      // Past its own take time, inside its take time again from the first's end.
      expect((await h.take()).turn_id).toBe(second.turn_id);
      expect(await h.turns.queue.outcome(first.turn_id, h.at())).toBeNull();
    });

    test("a routine's run at the front of its topic's line is never handed out and holds the turn behind it for its take time, however often a runtime asks; then it ends untaken and that turn goes", async () => {
      const h = harness(subject);
      const run = await h.enqueue({ routine: true, takeInMs: 30_000 });
      const mention = await h.enqueue({
        sameTopicAs: run,
        takeInMs: 120_000,
      });
      const ask = () => h.turns.nextTurn({ runtimeId: runtimeA, waitMs: 0 });
      const outcome = (turn: QueuedConversationTurn) =>
        h.turns.queue.outcome(turn.turn_id, h.at());
      // A runtime asking all along starts no wait of the run's again.
      for (let asked = 0; asked < 6; asked += 1) {
        expect(await ask()).toBeNull();
        h.advance(5_000);
      }
      h.advance(-1);
      expect(await ask()).toBeNull();
      expect(await outcome(run)).toBe("pending");
      expect(await outcome(mention)).toBe("pending");

      h.advance(1);
      expect((await ask())?.turn_id).toBe(mention.turn_id);
      expect(await outcome(run)).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("a routine's run behind a turn a runtime holds waits no take time while that turn runs: it counts from that turn's end", async () => {
      const h = harness(subject);
      const mention = await h.enqueue();
      const run = await h.enqueue({
        sameTopicAs: mention,
        routine: true,
        takeInMs: 30_000,
      });
      const outcome = () => h.turns.queue.outcome(run.turn_id, h.at());
      const taken = await h.take();
      expect(taken.turn_id).toBe(mention.turn_id);
      h.advance(2 * 60_000);
      expect(await outcome()).toBe("pending");
      await h.report(taken);

      h.advance(30_000 - 1);
      expect(await outcome()).toBe("pending");
      h.advance(1);
      expect(await outcome()).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("a routine's run past its leaseBy ends stale, wherever it stands in its topic's line", async () => {
      const h = harness(subject);
      const mention = await h.enqueue();
      const run = await h.enqueue({
        sameTopicAs: mention,
        routine: true,
        takeInMs: 30_000,
        leaseBy: new Date(h.at().getTime() + 10_000),
      });
      await h.take();
      h.advance(10_001);
      expect(await h.turns.queue.outcome(run.turn_id, h.at())).toEqual({
        outcome: "failed",
        reason: "stale",
      });
    });

    test("a routine's run behind a mention no runtime took waits its take time from that mention's end, not from its own queueing, and says so as its next timed change", async () => {
      const h = harness(subject);
      const mention = await h.enqueue({ takeInMs: 30_000 });
      const run = await h.enqueue({
        sameTopicAs: mention,
        routine: true,
        takeInMs: 30_000,
      });
      const outcome = (turn: QueuedConversationTurn) =>
        h.turns.queue.outcome(turn.turn_id, h.at());
      h.advance(30_000);
      expect(await outcome(mention)).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
      expect(await outcome(run)).toBe("pending");
      // Only the database's queue says when it next changes by time alone.
      if (subject.queue.nextTimedChange !== undefined) {
        expect(await subject.queue.nextTimedChange()).toEqual(
          new Date(h.at().getTime() + 30_000),
        );
      }

      h.advance(30_000 - 1);
      expect(await outcome(run)).toBe("pending");
      h.advance(1);
      expect(await outcome(run)).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("a turn behind a routine's run that ends leaves the run's take time as it was: it still counts from when the run came to the front", async () => {
      const h = harness(subject);
      const run = await h.enqueue({ routine: true, takeInMs: 30_000 });
      const mention = await h.enqueue({
        sameTopicAs: run,
        takeInMs: 60_000,
        leaseBy: new Date(h.at().getTime() + 1_000),
      });
      const outcome = (turn: QueuedConversationTurn) =>
        h.turns.queue.outcome(turn.turn_id, h.at());
      h.advance(2_000);
      expect(await outcome(mention)).toEqual({
        outcome: "failed",
        reason: "stale",
      });
      if (subject.queue.nextTimedChange !== undefined) {
        expect(await subject.queue.nextTimedChange()).toEqual(
          new Date(START.getTime() + 30_000),
        );
      }

      h.advance(28_000 - 1);
      expect(await outcome(run)).toBe("pending");
      h.advance(1);
      expect(await outcome(run)).toEqual({
        outcome: "failed",
        reason: "not_taken",
      });
    });

    test("a turn id is queued once, and an unknown one has no end", async () => {
      const h = harness(subject);
      const turn = await h.enqueue();
      await expect(
        h.turns.queue.enqueue(turn, {
          inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
          attempt: 1,
          priorityClass: "called" as const,
          requester: { kind: "user" as const, id: "U0QUEUE" },
          takeBy: new Date(h.at().getTime() + 30_000),
        }),
      ).rejects.toThrow(/already queued/);
      expect(
        await h.turns.queue.outcome(
          conversationTurnIdSchema.parse(crypto.randomUUID()),
          h.at(),
        ),
      ).toBeNull();
    });
  });
}
