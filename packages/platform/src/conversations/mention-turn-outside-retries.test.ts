import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationInputId,
  type ConversationTurnCallRefusal,
  type ConversationTurnId,
  type ConversationTurnPriorityClass,
  type ConversationTurnState,
  conversationInputIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import type { ConversationTurnOutcome } from "../ports/conversation-turn-queue.ts";
import {
  endMentionTurns,
  type MentionTurnDue,
  type MentionTurnRetryStart,
  type UnaskedTurnRetryStart,
} from "./conversation-turns.ts";
import {
  MENTION_TURN_ATTEMPTS,
  MENTION_TURN_CALL_SETTLE_WAIT_MS,
  MENTION_TURN_OUTSIDE_RETRY,
  MENTION_TURN_PLACE_RETRY_MS,
  type MentionTurnAttempt,
} from "./mention-turn-retry-store.ts";
import { leaseOrder } from "./turn-lease-order.ts";

const quiet = { info: () => {}, warn: () => {} };
const T0 = new Date("2026-12-08T00:00:00.000Z").getTime();
const MIN = 60_000;

const engineFailed: ConversationTurnOutcome = {
  outcome: "failed",
  reason: "engine_failed",
};
const undecided: ConversationTurnOutcome = { outcome: "completed", text: "" };

/**
 * One pass at `at` over `due`, each turn's queue answering `queued`, its
 * permit's last refusal `refusal`, and its try standing as `attempt` says.
 */
function pass(options: {
  due: MentionTurnDue[];
  at: number;
  queued: ConversationTurnOutcome;
  refusal?: ConversationTurnCallRefusal;
  /** How the turn's row ended; undecided unless given. */
  state?: ConversationTurnState;
  /** Each answer posted is queued, and noted among the calls. */
  posts?: true;
  attempt: (turnId: ConversationTurnId) => Partial<MentionTurnAttempt>;
  /** Why no next try of a mention is written; written unless given. */
  notRetried?: MentionTurnRetryStart;
  retryUnasked?: (turnId: ConversationTurnId) => UnaskedTurnRetryStart;
}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const short = (turnId: ConversationTurnId) => turnId.slice(0, 8);
  const log = (name: string) => async (turnId: ConversationTurnId) => {
    calls.push(`${name} ${short(turnId)}`);
    return "none" as never;
  };
  const run = () =>
    endMentionTurns({
      statuses: {
        due: async () => options.due,
        claimReset: async () => "send",
        confirmReset: async (turnId) => {
          calls.push(`confirmReset ${short(turnId)}`);
          return false;
        },
        releaseReset: async () => {},
        claimThreads: async () => [],
        threadSent: async () => true,
        releaseThread: async () => {},
      },
      queue: { outcome: async () => options.queued },
      replies: {
        post: async (turnId) => {
          if (options.posts === undefined) return "none" as never;
          calls.push(`post ${short(turnId)}`);
          return "enqueued";
        },
      },
      tasks: {
        spawn: log("spawn"),
        spawnWeb: log("spawnWeb"),
        route: log("route"),
      },
      calls: {
        endTurn: async () => ({
          ended: "recorded",
          state: options.state ?? "no_decision",
          refusal: options.refusal ?? null,
        }),
      },
      retries: {
        attemptOf: async (turnId) => ({
          inputId: conversationInputIdSchema.parse(randomUUID()),
          attempt: 1,
          counted: 1,
          outsideTries: 0,
          firstTriedAt: new Date(T0),
          placeHeldMs: 0,
          endedAt: new Date(T0),
          wentOut: false,
          called: true,
          callInFlight: false,
          waitedOnProvider: false,
          callTooLarge: false,
          providerRefused: false,
          waitedOut: false,
          agentInactive: false,
          ...options.attempt(turnId),
        }),
        tell: async (turnId, line) => {
          calls.push(`tell ${line} ${short(turnId)}`);
          return "enqueued";
        },
        closeCalls: log("closeCalls"),
        letGo: log("letGo"),
        keepUnanswered: log("keepUnanswered"),
        forgetUnanswered: async () => 0,
        gaveUp: log("gaveUp"),
        providerRefused: log("providerRefused"),
        requesterRefused: log("requesterRefused"),
        waitedPast: async () => [],
        latePast: async () => [],
        takeLinesDown: log("takeLinesDown"),
      },
      answers: {
        ended: async (turnId) => {
          calls.push(`answer ${short(turnId)}`);
          return true;
        },
      },
      retry: async (turnId, queuing) => {
        if (options.notRetried) return options.notRetried;
        await queuing();
        calls.push(`retry ${short(turnId)}`);
        return {
          outcome: "queued",
          turnId: conversationTurnIdSchema.parse(randomUUID()),
        };
      },
      retryWeb: async () => ({ outcome: "rollout_off" }),
      requeueWeb: async () => ({ outcome: "rollout_off" }),
      retryUnasked: async (turnId) => {
        calls.push(`retryUnasked ${short(turnId)}`);
        return (
          options.retryUnasked?.(turnId) ?? {
            outcome: "queued",
            turnId: conversationTurnIdSchema.parse(randomUUID()),
          }
        );
      },
      setStatus: async () => true,
      takeMs: 30_000,
      claimMs: 60_000,
      limit: 10,
      deadline: Date.now() + 60_000,
      now: () => new Date(options.at),
      logger: { ...quiet, info: (message) => logs.push(message) },
    });
  return { run, calls, logs };
}

const dueOf = (unsolicited = false): MentionTurnDue => ({
  turnId: conversationTurnIdSchema.parse(randomUUID()),
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  createdAt: new Date(T0 - MIN),
  thread: { teamId: "T1", channelId: "C1", threadTs: "1.2" },
  appId: "A1",
  ...(unsolicited ? { unsolicited: true as const } : {}),
});

/**
 * A mention's tries ended each as `ends` says, one after another, each the
 * moment it was queued: the gap before each next try, read as the first pass
 * time that wrote it, and the pass that gave up.
 */
async function chainOf(ends: (tried: number) => ConversationTurnOutcome) {
  const gaps: number[] = [];
  let endedAt = T0;
  let outsideTries = 0;
  let counted = 0;
  for (let tried = 1; tried <= 40; tried += 1) {
    const queued = ends(tried);
    if ("reason" in queued) outsideTries += 1;
    else counted += 1;
    const attempt = () => ({
      attempt: tried,
      counted,
      outsideTries,
      endedAt: new Date(endedAt),
    });
    // Each pass a second apart from the end, until one writes or gives up.
    for (let at = endedAt; at <= endedAt + 10 * MIN; at += 1_000) {
      const { run, calls } = pass({ due: [dueOf()], at, queued, attempt });
      const result = await run();
      if (result.gaveUp === 1) {
        return { gaps, gaveUpAt: at - T0, calls };
      }
      if (result.retried === 1) {
        gaps.push(at - endedAt);
        endedAt = at;
        break;
      }
    }
  }
  throw new Error("never given up");
}

describe("a mention's tries that end outside the model", () => {
  test("engine_failed tries are tried again 10 s, 30 s, 1 min, 2 min, 5 min, then 5 min after each, and past 30 min from the first given up as gave_up_after_retries, the failure line said and the input kept unanswered", async () => {
    const chain = await chainOf(() => engineFailed);

    expect(chain.gaps).toEqual([
      10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000, 300_000,
      300_000,
    ]);
    // The tenth try ends at 28 min 40 s: the next would come at 33 min 40 s.
    expect(chain.gaveUpAt).toBe(28 * MIN + 40_000);
    expect(
      chain.calls.filter((call) =>
        /^(gaveUp|tell|letGo|keepUnanswered)/.test(call),
      ),
    ).toEqual([
      expect.stringMatching(/^gaveUp /),
      expect.stringMatching(/^tell failed /),
      expect.stringMatching(/^keepUnanswered /),
    ]);
  });

  test("a try whose agent was deleted under it ends there: no try follows, nothing is said in the thread, and its input is let go", async () => {
    const turn = dueOf();
    const { run, calls } = pass({
      due: [turn],
      at: T0 + 10_000,
      queued: engineFailed,
      attempt: () => ({ counted: 0, outsideTries: 1 }),
      notRetried: { outcome: "unknown_agent" },
    });
    expect(await run()).toMatchObject({ retried: 0, gaveUp: 0, reset: 1 });
    const id = turn.turnId.slice(0, 8);
    expect(calls).toEqual([
      `spawn ${id}`,
      `route ${id}`,
      `letGo ${id}`,
      `takeLinesDown ${id}`,
      `confirmReset ${id}`,
    ]);
  });

  test("the gaps and the time to give up by are the one table: giveUpAfterMs 30 min and retryGaps 10 s, 30 s, 1 min, 2 min, 5 min", () => {
    expect(MENTION_TURN_OUTSIDE_RETRY).toEqual({
      retryGaps: [10_000, 30_000, 60_000, 120_000, 300_000],
      giveUpAfterMs: 30 * MIN,
    });
  });

  test("not_taken and lease_expired go as engine_failed does: by time, not by their tries", async () => {
    for (const reason of ["not_taken", "lease_expired"] as const) {
      const chain = await chainOf(() => ({ outcome: "failed", reason }));
      expect([reason, chain.gaps.length, chain.gaveUpAt]).toEqual([
        reason,
        9,
        28 * MIN + 40_000,
      ]);
    }
  });

  test("a turn lost before it made a model call is tried again at once, its lease's end alone and the first such try alone", async () => {
    const retriedAt = async (
      reason: "lease_expired" | "engine_failed" | "not_taken",
      attempt: Partial<MentionTurnAttempt>,
    ) => {
      for (let at = T0; ; at += 1_000) {
        const { run } = pass({
          due: [dueOf()],
          at,
          queued: { outcome: "failed", reason },
          attempt: () => ({ counted: 0, outsideTries: 1, ...attempt }),
        });
        if ((await run()).retried === 1) return at - T0;
      }
    };
    expect(await retriedAt("lease_expired", { called: false })).toBe(0);
    expect(await retriedAt("lease_expired", { called: true })).toBe(10_000);
    expect(
      await retriedAt("lease_expired", { called: false, outsideTries: 2 }),
    ).toBe(30_000);
    for (const reason of ["engine_failed", "not_taken"] as const) {
      expect(await retriedAt(reason, { called: false })).toBe(10_000);
    }
  });

  test("a try with a call still out is waited for 30 s; then one whose engine failed has the call closed and is tried again at its gap, its own second call refused beside the first or not, and any other end gives up", async () => {
    const wait = MENTION_TURN_CALL_SETTLE_WAIT_MS;
    const passAt = async (
      ms: number,
      queued: ConversationTurnOutcome,
      more: { outsideTries?: number; refusal?: "concurrency" } = {},
    ) => {
      const { run, calls } = pass({
        due: [dueOf()],
        at: T0 + ms,
        queued,
        ...(more.refusal === undefined ? {} : { refusal: more.refusal }),
        attempt: () => ({
          counted: 0,
          outsideTries: more.outsideTries ?? 1,
          callInFlight: true,
        }),
      });
      const { retried, gaveUp } = await run();
      const closed = calls.findIndex((call) => call.startsWith("closeCalls"));
      const next = calls.findIndex((call) => call.startsWith("retry "));
      return {
        retried,
        gaveUp,
        closed: closed >= 0 && (next < 0 || closed < next),
      };
    };
    const waits = { retried: 0, gaveUp: 0, closed: false };
    const goes = { retried: 1, gaveUp: 0, closed: true };

    expect(await passAt(wait - 1, engineFailed)).toEqual(waits);
    expect(await passAt(wait, engineFailed)).toEqual(goes);
    const refused = { refusal: "concurrency" } as const;
    expect(await passAt(wait - 1, engineFailed, refused)).toEqual(waits);
    expect(await passAt(wait, engineFailed, refused)).toEqual(goes);
    // The third such try's gap, a minute, is longer than the wait.
    expect(await passAt(wait, engineFailed, { outsideTries: 3 })).toEqual({
      ...waits,
      closed: true,
    });
    expect(await passAt(MIN, engineFailed, { outsideTries: 3 })).toEqual(goes);
    for (const reason of ["time_limit", "runtime_failed"] as const) {
      const ended = { outcome: "failed", reason } as const;
      expect(await passAt(wait - 1, ended)).toEqual(waits);
      expect(await passAt(wait, ended)).toEqual({ ...waits, gaveUp: 1 });
    }
  });

  test("the model's own ends keep the old table: the second try at once, the third 10 s after, the third given up as gave_up_after_retries", async () => {
    const chain = await chainOf(() => undecided);

    expect(chain.gaps).toEqual([0, 10_000]);
    expect(chain.gaveUpAt).toBe(10_000);
    expect(chain.calls.filter((call) => /^(gaveUp|tell)/.test(call))).toEqual([
      expect.stringMatching(/^gaveUp /),
      expect.stringMatching(/^tell failed /),
    ]);
  });

  test("tries that ended outside the model are none of the model's three: two engine failures, then three undecided tries", async () => {
    const chain = await chainOf((tried) =>
      tried <= 2 ? engineFailed : undecided,
    );

    expect(chain.gaps).toEqual([10_000, 30_000, 0, 10_000]);
  });

  test("a try refused its topic's place is neither a try nor time: written again 5 s after however long since the first try", async () => {
    const { run, calls } = pass({
      due: [dueOf()],
      at: T0 + MENTION_TURN_PLACE_RETRY_MS,
      queued: engineFailed,
      refusal: "concurrency",
      attempt: () => ({
        attempt: 60,
        counted: MENTION_TURN_ATTEMPTS,
        outsideTries: 20,
        firstTriedAt: new Date(T0 - 2 * 60 * MIN),
      }),
    });

    const result = await run();

    expect(result).toMatchObject({ retried: 1, gaveUp: 0 });
    expect(calls.some((call) => call.startsWith("gaveUp"))).toBe(false);
  });

  test("what tries refused a place held is left out of the 30 min: 40 min since the first try, 35 of them held by refused tries, is tried again", async () => {
    const results = [];
    for (const placeHeldMs of [35 * MIN, 0]) {
      const { run } = pass({
        due: [dueOf()],
        at: T0 + 5 * MIN,
        queued: engineFailed,
        attempt: () => ({
          attempt: 30,
          counted: 0,
          outsideTries: 6,
          firstTriedAt: new Date(T0 - 35 * MIN),
          placeHeldMs,
        }),
      });
      const result = await run();
      results.push([placeHeldMs, result.retried, result.gaveUp]);
    }

    expect(results).toEqual([
      [35 * MIN, 1, 0],
      [0, 0, 1],
    ]);
  });

  test("a next try at 29:59 or at 30:00 from the first try is written, one at 30:01 given up, 7 min a refused place held left out the same", async () => {
    const results = [];
    for (const placeHeldMs of [0, 7 * MIN]) {
      for (const [nextAt, sinceFirst] of [
        ["29:59", 29 * MIN + 59_000],
        ["30:00", 30 * MIN],
        ["30:01", 30 * MIN + 1_000],
      ] as const) {
        // The eighth outside end's next try comes 5 min after it.
        const endedAt = T0 + sinceFirst - 5 * MIN + placeHeldMs;
        const { run } = pass({
          due: [dueOf()],
          at: endedAt + 5 * MIN,
          queued: engineFailed,
          attempt: () => ({
            attempt: 8,
            counted: 0,
            outsideTries: 8,
            firstTriedAt: new Date(T0),
            placeHeldMs,
            endedAt: new Date(endedAt),
          }),
        });
        const result = await run();
        results.push([placeHeldMs, nextAt, result.retried, result.gaveUp]);
      }
    }

    expect(results).toEqual([
      [0, "29:59", 1, 0],
      [0, "30:00", 1, 0],
      [0, "30:01", 0, 1],
      [7 * MIN, "29:59", 1, 0],
      [7 * MIN, "30:00", 1, 0],
      [7 * MIN, "30:01", 0, 1],
    ]);
  });
});

describe("a turn a new runtime's first poll ended, its own runtime gone", () => {
  const expired: ConversationTurnOutcome = {
    outcome: "failed",
    reason: "lease_expired",
  };

  test("decided, its answer goes and no try follows; a mention undecided has its second try 10 s after its end, the retry line said; an unasked one ends with nothing said and no try", async () => {
    const decided = dueOf();
    const attemptOfDecided = mock(() => ({}));
    const answered = pass({
      due: [decided],
      at: T0,
      queued: expired,
      state: "decided",
      posts: true,
      attempt: attemptOfDecided,
    });
    expect(await answered.run()).toMatchObject({
      ended: 1,
      replied: 1,
      retried: 0,
      gaveUp: 0,
    });
    expect(attemptOfDecided).not.toHaveBeenCalled();
    expect(
      answered.calls.filter((call) => /^(retry|tell|gaveUp)/.test(call)),
    ).toEqual([]);

    const mention = dueOf();
    const id = mention.turnId.slice(0, 8);
    const attempt = () => ({
      attempt: 1,
      counted: 0,
      outsideTries: 1,
      endedAt: new Date(T0),
    });
    const early = pass({
      due: [mention],
      at: T0 + 10_000 - 1,
      queued: expired,
      attempt,
    });
    expect(await early.run()).toMatchObject({ retried: 0, gaveUp: 0 });
    const due = pass({
      due: [mention],
      at: T0 + 10_000,
      queued: expired,
      attempt,
    });
    expect(await due.run()).toMatchObject({ retried: 1, gaveUp: 0 });
    expect(due.calls.filter((call) => /^(retry|tell)/.test(call))).toEqual([
      `tell retrying ${id}`,
      `retry ${id}`,
    ]);

    const unasked = dueOf(true);
    const unaskedId = unasked.turnId.slice(0, 8);
    const quietly = pass({
      due: [unasked],
      at: T0,
      queued: expired,
      attempt: () => ({}),
    });
    expect(await quietly.run()).toMatchObject({
      unasked: 1,
      retried: 0,
      placedAgain: 0,
    });
    expect(quietly.calls).toEqual([
      `answer ${unaskedId}`,
      `confirmReset ${unaskedId}`,
    ]);
  });
});

describe("an unasked turn refused its topic's place", () => {
  test("is placed again 5 s after it ended, uncounted however many times before, its judgment's end unwritten and nothing said", async () => {
    const turn = dueOf(true);
    const attempt = () => ({ attempt: 400, counted: 0 });
    const early = pass({
      due: [turn],
      at: T0 + MENTION_TURN_PLACE_RETRY_MS - 1,
      queued: engineFailed,
      refusal: "concurrency",
      attempt,
    });
    const due = pass({
      due: [turn],
      at: T0 + MENTION_TURN_PLACE_RETRY_MS,
      queued: engineFailed,
      refusal: "concurrency",
      attempt,
    });

    const waited = await early.run();
    const placed = await due.run();

    const id = turn.turnId.slice(0, 8);
    // Not due yet: left due, nothing written of it.
    expect(early.calls).toEqual([]);
    expect(waited.placedAgain).toBe(0);
    expect(due.calls).toEqual([
      `retryUnasked ${id}`,
      `letGo ${id}`,
      `confirmReset ${id}`,
    ]);
    expect(placed).toMatchObject({
      placedAgain: 1,
      unasked: 0,
      retried: 0,
      gaveUp: 0,
    });
    expect(due.logs).toContain("Unasked turn placed again");
  });

  test("whose next try is not written (no input kept, a By The Way question's, a stop, another pass's move) ends as before: its judgment's end written, nothing said, and no log that it was placed again", async () => {
    for (const outcome of [
      "input_gone",
      "duplicate",
      "channel_stopped",
      "source_deleted",
      "rollout_off",
    ] as const) {
      const turn = dueOf(true);
      const { run, calls, logs } = pass({
        due: [turn],
        at: T0 + MIN,
        queued: engineFailed,
        refusal: "concurrency",
        attempt: () => ({}),
        retryUnasked: () => ({ outcome }) as UnaskedTurnRetryStart,
      });
      const result = await run();
      const id = turn.turnId.slice(0, 8);
      expect([outcome, calls]).toEqual([
        outcome,
        [`retryUnasked ${id}`, `answer ${id}`, `confirmReset ${id}`],
      ]);
      expect(result).toMatchObject({ placedAgain: 0, unasked: 1 });
      expect([outcome, logs.includes("Unasked turn placed again")]).toEqual([
        outcome,
        false,
      ]);
    }
  });

  test("that ended for another reason, or that a stop ended, is not placed again", async () => {
    for (const [queued, refusal] of [
      [engineFailed, undefined],
      [{ outcome: "failed", reason: "emergency_stopped" }, "concurrency"],
    ] as const) {
      const turn = dueOf(true);
      const { run, calls } = pass({
        due: [turn],
        at: T0 + MIN,
        queued,
        ...(refusal === undefined ? {} : { refusal }),
        attempt: () => ({}),
      });
      const result = await run();
      expect(calls.some((call) => call.startsWith("retryUnasked"))).toBe(false);
      expect(result).toMatchObject({ placedAgain: 0, unasked: 1 });
    }
  });
});

type Waiting = {
  turnId: ConversationTurnId;
  inputId: ConversationInputId;
  attempt: number;
  priorityClass: ConversationTurnPriorityClass;
  requester: string;
  seq: number;
};

describe("unasked turns placed again, with the queue's order", () => {
  test("model check: a reply's or an overheard post's turn refused its place however often keeps its class and input, is placed again uncounted behind its class's line with nothing said and its judgment open, and starves no turn queued beside it: every turn is answered", async () => {
    await assertProperty(
      fc.asyncProperty(
        // How many of an input's tries are refused their place: a mention's
        // (called) none here, as its own retries are tested apart.
        fc.array(
          fc.oneof(
            fc.record({
              priorityClass:
                fc.constant<ConversationTurnPriorityClass>("called"),
              refusals: fc.constant(0),
              requester: fc.constantFrom("user:u1", "user:u2"),
            }),
            fc.record({
              priorityClass: fc.constantFrom<ConversationTurnPriorityClass>(
                "engaged",
                "overheard",
              ),
              refusals: fc.integer({ min: 0, max: 12 }),
              requester: fc.constant("agent:a"),
            }),
          ),
          { minLength: 1, maxLength: 8 },
        ),
        fc.array(fc.constantFrom("lease", "pass"), {
          minLength: 5,
          maxLength: 60,
        }),
        async (inputs, steps) => {
          let seq = 0;
          let clock = T0;
          const refusalsLeft = new Map<ConversationInputId, number>();
          const classOf = new Map<
            ConversationInputId,
            ConversationTurnPriorityClass
          >();
          const queue: Waiting[] = [];
          const ended: Waiting[] = [];
          const answered = new Map<ConversationInputId, number>();
          const said: string[] = [];
          const enqueue = (
            from: Omit<Waiting, "seq" | "turnId">,
          ): ConversationTurnId => {
            const turnId = conversationTurnIdSchema.parse(randomUUID());
            seq += 1;
            queue.push({ ...from, turnId, seq });
            return turnId;
          };
          for (const input of inputs) {
            const inputId = conversationInputIdSchema.parse(randomUUID());
            classOf.set(inputId, input.priorityClass);
            refusalsLeft.set(inputId, input.refusals);
            enqueue({
              inputId,
              attempt: 1,
              priorityClass: input.priorityClass,
              requester: input.requester,
            });
          }
          // One cell: the first in the queue's order goes, and ends at once.
          const lease = () => {
            const [next] = leaseOrder(queue, new Map());
            if (next === undefined) return;
            queue.splice(queue.indexOf(next), 1);
            const left = refusalsLeft.get(next.inputId) ?? 0;
            if (left > 0) {
              refusalsLeft.set(next.inputId, left - 1);
              ended.push(next);
            } else {
              answered.set(next.inputId, next.attempt);
            }
          };
          const endings = async () => {
            clock += MENTION_TURN_PLACE_RETRY_MS;
            const turns = ended.splice(0);
            const byId = new Map(turns.map((turn) => [turn.turnId, turn]));
            const result = await endMentionTurns({
              statuses: {
                due: async () =>
                  turns.map((turn) => ({
                    ...dueOf(true),
                    turnId: turn.turnId,
                  })),
                claimReset: async () => "send",
                confirmReset: async () => false,
                releaseReset: async () => {},
                claimThreads: async () => [],
                threadSent: async () => true,
                releaseThread: async () => {},
              },
              queue: { outcome: async () => engineFailed },
              replies: { post: async () => "none" as never },
              tasks: {
                spawn: async () => "none" as never,
                spawnWeb: async () => "none" as never,
                route: async () => "none" as never,
              },
              calls: {
                endTurn: async () => ({
                  ended: "recorded",
                  state: "no_decision",
                  refusal: "concurrency",
                }),
              },
              retries: {
                attemptOf: async (turnId) => {
                  const turn = byId.get(turnId);
                  if (turn === undefined) return null;
                  return {
                    inputId: turn.inputId,
                    attempt: turn.attempt,
                    counted: 0,
                    outsideTries: 0,
                    firstTriedAt: null,
                    placeHeldMs: 0,
                    endedAt: new Date(clock - MENTION_TURN_PLACE_RETRY_MS),
                    wentOut: false,
                    called: true,
                    callInFlight: false,
                    waitedOnProvider: false,
                    callTooLarge: false,
                    providerRefused: false,
                    waitedOut: false,
                    agentInactive: false,
                  };
                },
                tell: async (turnId, line) => {
                  said.push(`${line} ${turnId}`);
                  return "enqueued";
                },
                closeCalls: async () => {},
                letGo: async () => {},
                keepUnanswered: async () => {},
                forgetUnanswered: async () => 0,
                gaveUp: async (turnId) => {
                  said.push(`gaveUp ${turnId}`);
                },
                providerRefused: async () => {},
                requesterRefused: async () => {},
                waitedPast: async () => [],
                latePast: async () => [],
                takeLinesDown: async () => {},
              },
              answers: {
                ended: async (turnId) => {
                  said.push(`answer ${turnId}`);
                  return true;
                },
              },
              retry: async () => ({ outcome: "rollout_off" }),
              retryWeb: async () => ({ outcome: "rollout_off" }),
              requeueWeb: async () => ({ outcome: "rollout_off" }),
              retryUnasked: async (turnId) => {
                const turn = byId.get(turnId);
                if (turn === undefined) return { outcome: "input_gone" };
                // Behind every turn of its class waiting now.
                const before = queue.filter(
                  (other) => other.priorityClass === turn.priorityClass,
                );
                const next = enqueue({
                  inputId: turn.inputId,
                  attempt: turn.attempt + 1,
                  priorityClass: turn.priorityClass,
                  requester: turn.requester,
                });
                const order = leaseOrder(queue, new Map()).map(
                  (waiting) => waiting.turnId,
                );
                for (const other of before) {
                  expect(order.indexOf(other.turnId)).toBeLessThan(
                    order.indexOf(next),
                  );
                }
                return { outcome: "queued", turnId: next };
              },
              setStatus: async () => true,
              takeMs: 30_000,
              claimMs: 60_000,
              limit: 100,
              deadline: Date.now() + 60_000,
              now: () => new Date(clock),
              logger: quiet,
            });
            expect(result.placedAgain).toBe(turns.length);
          };
          for (const step of steps) {
            if (step === "lease") lease();
            else await endings();
          }
          // Then a lease and a pass for every try left: none is left behind.
          const tries = inputs.reduce((sum, input) => sum + input.refusals, 0);
          for (let round = 0; round <= tries + inputs.length; round += 1) {
            lease();
            await endings();
          }
          // Each input answered once, on the try after its last refusal, in
          // its own class: the placed tries were no tries of it.
          expect(queue).toEqual([]);
          expect([...answered.keys()].sort()).toEqual(
            [...classOf.keys()].sort(),
          );
          inputs.forEach((input, index) => {
            const inputId = [...classOf.keys()][index];
            if (inputId === undefined) throw new Error("no input");
            expect(answered.get(inputId)).toBe(input.refusals + 1);
          });
          expect(said).toEqual([]);
        },
      ),
    );
  });
});
