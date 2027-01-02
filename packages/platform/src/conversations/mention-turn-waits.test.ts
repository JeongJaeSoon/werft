import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTurnCallRefusal,
  type ConversationTurnId,
  type ConversationTurnState,
  conversationInputIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import type { ConversationTurnOutcome } from "../ports/conversation-turn-queue.ts";
import {
  type ConversationReplyEffect,
  endMentionTurns,
  type MentionTurnDue,
  type WebInputTurnDue,
} from "./conversation-turns.ts";
import {
  MENTION_TURN_ATTEMPTS,
  MENTION_TURN_LATE_LINE_MS,
  MENTION_TURN_PLACE_RETRY_MS,
  type MentionTurnAttempt,
} from "./mention-turn-retry-store.ts";
import type { WebInputTurnRetryStart } from "./web-inputs.ts";

const HOUR_MS = 60 * 60_000;

/** One pass over `due`, each turn's queue answering `queued`. */
function pass(
  due: (MentionTurnDue | WebInputTurnDue)[],
  options: {
    queued: ConversationTurnOutcome | "pending" | null;
    refusal?: ConversationTurnCallRefusal;
    attempt?: Partial<MentionTurnAttempt>;
    /** The tries waitedPast() names. */
    waited?: ConversationTurnId[];
    /** The tries latePast() names. */
    late?: ConversationTurnId[];
    /** What a web turn's next try does. */
    retriedWeb?: WebInputTurnRetryStart["outcome"];
    /** What queuing again a web try its writer never queued does. */
    requeuedWeb?: WebInputTurnRetryStart["outcome"];
    /** Whether the pass ended it, or it had ended before; the pass unless said. */
    ended?: "recorded" | "already_ended";
    /** How the turn ended; no decision unless said. */
    state?: ConversationTurnState;
    /** What posting its answer does; nothing to post unless said. */
    replied?: ConversationReplyEffect;
    /** How many unanswered inputs the pass lets go; none unless said. */
    forgetUnanswered?: number | "throws";
  },
) {
  const calls: string[] = [];
  const lateAsked: number[] = [];
  const kept: Date[] = [];
  const forgetLimits: number[] = [];
  const logged: { level: string; message: string; fields: unknown }[] = [];
  const logger = {
    info: (message: string, fields?: Record<string, unknown>) => {
      logged.push({ level: "info", message, fields });
    },
    warn: (message: string, fields?: Record<string, unknown>) => {
      logged.push({ level: "warn", message, fields });
    },
  };
  // A web turn has no Slack thread, so its store says no line goes out.
  const web = new Set(
    due.filter((turn) => "web" in turn).map((turn) => turn.turnId),
  );
  const log =
    (name: string) =>
    async (turnId: ConversationTurnId): Promise<never> => {
      calls.push(`${name} ${turnId}`);
      return "none" as never;
    };
  const run = () =>
    endMentionTurns({
      statuses: {
        due: async () => due,
        claimReset: async (turnId) => {
          calls.push(`claimReset ${turnId}`);
          return "send";
        },
        confirmReset: async (turnId) => {
          calls.push(`confirmReset ${turnId}`);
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
          calls.push(`reply ${turnId}`);
          return options.replied ?? "none";
        },
      },
      tasks: {
        spawn: log("spawn"),
        route: log("route"),
      },
      calls: {
        endTurn: async (turnId) => {
          calls.push(`endTurn ${turnId}`);
          return {
            ended: options.ended ?? "recorded",
            state: options.state ?? "no_decision",
            refusal: options.refusal ?? null,
          };
        },
      },
      retries: {
        attemptOf: async () => ({
          inputId: conversationInputIdSchema.parse(randomUUID()),
          attempt: 1,
          counted: 1,
          outsideTries: 0,
          firstTriedAt: new Date(Date.now() - HOUR_MS),
          placeHeldMs: 0,
          // Ended long ago: no wait between tries is left.
          endedAt: new Date(Date.now() - HOUR_MS),
          wentOut: false,
          called: true,
          callInFlight: false,
          waitedOnProvider: false,
          callTooLarge: false,
          providerRefused: false,
          waitedOut: false,
          agentInactive: false,
          ...options.attempt,
        }),
        tell: async (turnId, line) => {
          calls.push(`tell ${line} ${turnId}`);
          return web.has(turnId) ? "no_thread" : "enqueued";
        },
        closeCalls: async (turnId) => {
          calls.push(`closeCalls ${turnId}`);
        },
        letGo: async (turnId) => {
          calls.push(`letGo ${turnId}`);
        },
        keepUnanswered: async (turnId, at) => {
          calls.push(`keepUnanswered ${turnId}`);
          kept.push(at);
        },
        forgetUnanswered: async (_at, limit) => {
          forgetLimits.push(limit);
          if (options.forgetUnanswered === "throws") throw new TypeError();
          return options.forgetUnanswered ?? 0;
        },
        gaveUp: async (turnId) => {
          calls.push(`gaveUp ${turnId}`);
        },
        providerRefused: async (turnId) => {
          calls.push(`providerRefused ${turnId}`);
        },
        requesterRefused: async (turnId, refusal) => {
          calls.push(`requesterRefused ${refusal} ${turnId}`);
        },
        waitedPast: async (waitMs) => {
          calls.push(`waitedPast ${waitMs}`);
          return options.waited ?? [];
        },
        latePast: async (waitMs) => {
          lateAsked.push(waitMs);
          return options.late ?? [];
        },
      },
      answers: {
        ended: async (turnId, stale) => {
          calls.push(`answer ${turnId} stale=${stale}`);
          return true;
        },
      },
      retry: async (turnId, queuing) => {
        await queuing();
        calls.push(`retry ${turnId}`);
        return {
          outcome: "queued",
          turnId: conversationTurnIdSchema.parse(randomUUID()),
        };
      },
      retryWeb: async (turnId, queuing) => {
        await queuing();
        calls.push(`retryWeb ${turnId}`);
        const outcome = options.retriedWeb ?? "queued";
        return outcome === "queued"
          ? {
              outcome,
              turnId: conversationTurnIdSchema.parse(randomUUID()),
            }
          : ({ outcome } as WebInputTurnRetryStart);
      },
      requeueWeb: async (turnId) => {
        calls.push(`requeueWeb ${turnId}`);
        const outcome = options.requeuedWeb ?? "queued";
        return outcome === "queued"
          ? { outcome, turnId }
          : ({ outcome } as WebInputTurnRetryStart);
      },
      retryUnasked: async (turnId) => {
        calls.push(`retryUnasked ${turnId}`);
        return { outcome: "rollout_off" };
      },
      setStatus: async (turn) => {
        calls.push(`setStatus ${turn.thread?.threadTs}`);
        return true;
      },
      takeMs: 30_000,
      claimMs: 60_000,
      limit: 10,
      deadline: Date.now() + 10_000,
      logger,
    });
  return { run, calls, lateAsked, kept, forgetLimits, logged };
}

const dueOf = (
  options: { unsolicited?: boolean; ageMs?: number } = {},
): MentionTurnDue => ({
  turnId: conversationTurnIdSchema.parse(randomUUID()),
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  createdAt: new Date(Date.now() - (options.ageMs ?? 60_000)),
  thread: { teamId: "T1", channelId: "C1", threadTs: "1.2" },
  appId: "A1",
  ...(options.unsolicited ? { unsolicited: true as const } : {}),
});

const untaken = { outcome: "failed", reason: "not_taken" } as const;

describe("endMentionTurns and a turn that waits for its place", () => {
  test("a turn still in its queue an hour after it was written is left there: not ended, nothing said, its thread still processing", async () => {
    for (const unsolicited of [false, true]) {
      const turn = dueOf({ unsolicited, ageMs: HOUR_MS });
      const { run, calls } = pass([turn], { queued: "pending" });

      const result = await run();

      // Only the look for tries to tell they wait: none here.
      expect([unsolicited, calls]).toEqual([unsolicited, ["waitedPast 10000"]]);
      expect(result).toMatchObject({ ended: 0, gaveUp: 0, reset: 0 });
    }
  });

  test("a mention's try waiting 10 s for its cell gets the waiting line, and nothing else: not ended, not tried again, its thread not set back", async () => {
    const turn = dueOf({ ageMs: 10_001 });
    const { run, calls } = pass([turn], {
      queued: "pending",
      waited: [turn.turnId],
    });

    const result = await run();

    expect(calls).toEqual(["waitedPast 10000", `tell waiting ${turn.turnId}`]);
    expect(result).toMatchObject({
      waiting: 1,
      ended: 0,
      retried: 0,
      reset: 0,
    });
  });

  test("a mention's try still waiting past the late line's time gets the late line: nothing ended, tried again, set back or taken down", async () => {
    const waiting = dueOf({ ageMs: MENTION_TURN_LATE_LINE_MS + 1 });
    const { run, calls, lateAsked } = pass([waiting], {
      queued: "pending",
      late: [waiting.turnId],
    });

    const result = await run();

    expect(lateAsked).toEqual([MENTION_TURN_LATE_LINE_MS]);
    expect(calls).toEqual(["waitedPast 10000", `tell late ${waiting.turnId}`]);
    expect(result).toMatchObject({
      waiting: 0,
      late: 1,
      ended: 0,
      retried: 0,
      reset: 0,
      gaveUp: 0,
    });
  });

  // The line on a mention's wait stands until its try's status is reset
  // (`mention_over`), so one that goes on must not be.
  test.each([
    ["answered", { state: "decided", replied: "enqueued" }, true],
    ["given up", { attempt: { waitedOut: true } }, true],
    ["told nothing", { state: "voided_by_delete" }, true],
    [
      "about to be tried again",
      { attempt: { endedAt: new Date(), firstTriedAt: new Date() } },
      false,
    ],
  ] as const)(
    "a mention is done with once no try of it is to come: %s",
    async (_how, options, done) => {
      const turn = dueOf();
      const { run, calls } = pass([turn], {
        queued: { outcome: "failed", reason: "engine_failed" },
        ...options,
      });
      await run();
      expect(calls.includes(`confirmReset ${turn.turnId}`)).toBe(done);
    },
  );

  test("the late line comes two minutes after a mention came in", () => {
    expect(MENTION_TURN_LATE_LINE_MS).toBe(120_000);
  });

  test("a try refused a place is written again, uncounted, whatever its number, and never ends on the failure line", async () => {
    const turn = dueOf({ ageMs: HOUR_MS });
    const { run, calls } = pass([turn], {
      queued: { outcome: "failed", reason: "engine_failed" },
      refusal: "concurrency",
      // Far more tries than a failed input gets, nearly all refused a place.
      attempt: { attempt: 40, counted: MENTION_TURN_ATTEMPTS - 1 },
    });

    const result = await run();

    expect(calls.filter((call) => call.startsWith("tell failed"))).toEqual([]);
    expect(calls).toContain(`retry ${turn.turnId}`);
    expect(result).toMatchObject({ retried: 1, gaveUp: 0, reset: 0 });
  });

  test("a try that ended waiting on its provider is written again after the wait for a place, uncounted, and never ends on the failure line", async () => {
    const cases = [
      // As many counted tries as end an input, were this one counted.
      [{ attempt: 40, counted: MENTION_TURN_ATTEMPTS }, HOUR_MS, 1],
      // The wait for a place, not the longer one between failed tries.
      [{ attempt: 3, counted: 2 }, MENTION_TURN_PLACE_RETRY_MS + 1_000, 1],
      [{ attempt: 3, counted: 2 }, MENTION_TURN_PLACE_RETRY_MS - 2_000, 0],
    ] as const;
    for (const [attempt, endedAgoMs, retried] of cases) {
      const turn = dueOf({ ageMs: HOUR_MS });
      const { run, calls } = pass([turn], {
        queued: { outcome: "failed", reason: "engine_failed" },
        attempt: {
          ...attempt,
          waitedOnProvider: true,
          endedAt: new Date(Date.now() - endedAgoMs),
        },
      });

      const result = await run();

      expect(calls.filter((call) => call.startsWith("tell failed"))).toEqual(
        [],
      );
      expect([endedAgoMs, result.retried, result.gaveUp]).toEqual([
        endedAgoMs,
        retried,
        0,
      ]);
    }
  });

  test("a first try whose call was larger than all its provider gives is told so and not tried again, though it also waited on the provider", async () => {
    const turn = dueOf();
    const { run, calls } = pass([turn], {
      queued: { outcome: "failed", reason: "engine_failed" },
      attempt: {
        attempt: 1,
        counted: 1,
        callTooLarge: true,
        waitedOnProvider: true,
      },
    });

    const result = await run();

    expect(calls).toContain(`tell too_large ${turn.turnId}`);
    expect(calls).not.toContain(`retry ${turn.turnId}`);
    expect(calls.filter((call) => call.startsWith("tell failed"))).toEqual([]);
    expect(result).toMatchObject({ retried: 0, gaveUp: 1, reset: 1 });
  });

  test("a first try whose provider refused the connection is told so at once and not tried again", async () => {
    const turn = dueOf();
    const { run, calls } = pass([turn], {
      queued: { outcome: "failed", reason: "engine_failed" },
      attempt: { attempt: 1, counted: 1, providerRefused: true },
    });

    const result = await run();

    // Kept on the turn first: a pass that fails at the line writes it again.
    expect(
      calls.filter((call) => /^(tell|providerRefused|gaveUp)/.test(call)),
    ).toEqual([
      `providerRefused ${turn.turnId}`,
      `tell provider_refused ${turn.turnId}`,
    ]);
    expect(calls).not.toContain(`retry ${turn.turnId}`);
    expect(result).toMatchObject({ retried: 0, gaveUp: 1, reset: 1 });
  });

  test.each([
    ["output_blocked", ["output_blocked"], 0],
    ["api_error", ["retrying"], 1],
  ] as const)(
    "a first try its engine ended on %s: only one the content filter stopped is told at once and not tried again",
    async (detail, lines, retried) => {
      const turn = dueOf();
      const { run, calls } = pass([turn], {
        queued: { outcome: "failed", reason: "engine_failed", detail },
        attempt: { attempt: 1, counted: 1, firstTriedAt: new Date() },
      });

      const result = await run();

      expect(calls.filter((call) => call.startsWith("tell"))).toEqual(
        lines.map((line) => `tell ${line} ${turn.turnId}`),
      );
      expect(calls.includes(`retry ${turn.turnId}`)).toBe(retried === 1);
      expect(result).toMatchObject({ retried, gaveUp: 1 - retried });
    },
  );

  test.each([
    ["too large", { callTooLarge: true }, null],
    ["waiting on its provider", { waitedOnProvider: true }, null],
    ["out of tries", { counted: 99 }, null],
    ["out already", { wentOut: true }, null],
    ["over its budget", {}, "budget"],
  ] as const)(
    "a try %s is not kept as one its provider refused",
    async (_what, attempt, refusal) => {
      const { run, calls } = pass([dueOf()], {
        queued: { outcome: "failed", reason: "engine_failed" },
        attempt: { attempt: 1, counted: 1, ...attempt },
        ...(refusal === null ? {} : { refusal }),
      });

      await run();

      expect(
        calls.filter((call) => call.startsWith("providerRefused")),
      ).toEqual([]);
    },
  );

  test("a try that waited out its take time untaken ends on the line to call again: no try after it, its input kept unanswered, its thread set back", async () => {
    // Its first try, and one its thread was told a line of while it waited
    // (under a key read as going out): neither is tried again.
    for (const attempt of [
      { attempt: 1, counted: 1 },
      { attempt: 2, counted: 2, wentOut: true },
    ]) {
      const turn = dueOf();
      const { run, calls } = pass([turn], {
        queued: untaken,
        attempt: { ...attempt, waitedOut: true },
      });

      const result = await run();

      expect(calls.filter((call) => call.startsWith("tell"))).toEqual([
        `tell expired ${turn.turnId}`,
      ]);
      expect(calls).not.toContain(`retry ${turn.turnId}`);
      expect(calls).toContain(`keepUnanswered ${turn.turnId}`);
      expect(calls).not.toContain(`letGo ${turn.turnId}`);
      expect(calls).toContain("setStatus 1.2");
      expect(result).toMatchObject({ retried: 0, gaveUp: 1, reset: 1 });
    }
  });

  test("a try that ended untaken before a mention's take time, as an older slack role queued it, is tried again by time, not by its tries: no line to call again", async () => {
    const tried = [];
    for (const [outsideTries, firstAgoMs] of [
      [1, 60_000],
      [MENTION_TURN_ATTEMPTS, 2 * 60_000],
      // Ended 5 min ago, its next 30 s after: 31 min 30 s from the first.
      [MENTION_TURN_ATTEMPTS, 36 * 60_000],
    ] as const) {
      const turn = dueOf();
      const { run, calls } = pass([turn], {
        queued: untaken,
        attempt: {
          attempt: outsideTries,
          counted: 0,
          outsideTries,
          firstTriedAt: new Date(Date.now() - firstAgoMs),
          endedAt: new Date(Date.now() - 5 * 60_000),
          waitedOut: false,
        },
      });
      await run();
      tried.push(
        calls
          .filter(
            (call) =>
              call.startsWith("tell") ||
              call.startsWith("retry") ||
              call.startsWith("gaveUp"),
          )
          .map((call) => call.replace(` ${turn.turnId}`, "")),
      );
    }

    expect(tried).toEqual([
      ["tell retrying", "retry"],
      ["tell retrying", "retry"],
      ["gaveUp", "tell failed"],
    ]);
  });

  test("an unasked turn dropped stale is counted as one; one that ended untaken is not", async () => {
    const cases = [
      [{ outcome: "failed", reason: "stale" }, true],
      [untaken, false],
    ] as const;
    for (const [queued, stale] of cases) {
      const turn = dueOf({ unsolicited: true });
      const { run, calls } = pass([turn], { queued });

      const result = await run();

      expect(calls).toContain(`answer ${turn.turnId} stale=${stale}`);
      // Nothing is said in Slack for it either way.
      expect(calls.filter((call) => call.startsWith("tell"))).toEqual([]);
      expect(result).toMatchObject({ unasked: 1, stale: stale ? 1 : 0 });
    }
  });
});

const webDueOf = (
  ageMs = 60_000,
  requeuedAgoMs: number | null = null,
  running = true,
): WebInputTurnDue => ({
  turnId: conversationTurnIdSchema.parse(randomUUID()),
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  createdAt: new Date(Date.now() - ageMs),
  web: true,
  requeuedAt:
    requeuedAgoMs === null ? null : new Date(Date.now() - requeuedAgoMs),
  running,
});

// What only a Slack turn does: its task, its thread's status.
const slackOnly = (calls: string[]) =>
  calls.filter((call) => /^(claimReset|setStatus|retry) /.test(call));

describe("endMentionTurns and a turn of a DM's own talk", () => {
  test("is ended as a mention's is, with no status sent to a thread there is none of", async () => {
    const turn = { ...dueOf(), thread: null };
    const { run, calls } = pass([turn], {
      queued: { outcome: "completed", text: "answer" },
      state: "decided",
    });

    const result = await run();

    expect(calls).toEqual([
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      `confirmReset ${turn.turnId}`,
      "waitedPast 10000",
    ]);
    expect(result).toMatchObject({ ended: 1, reset: 0 });
  });
});

describe("endMentionTurns and a web input's turn", () => {
  test("a web turn that ended is ended once: its permit closed, its answer posted where it can be, no thread status sent, marked done", async () => {
    const turn = webDueOf();
    const { run, calls } = pass([turn], {
      queued: { outcome: "completed", text: "answer" },
      state: "decided",
    });

    const result = await run();

    expect(calls).toEqual([
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      `confirmReset ${turn.turnId}`,
      "waitedPast 10000",
    ]);
    expect(result).toMatchObject({ ended: 1, reset: 0, retried: 0 });
  });

  test("a web turn whose answer waits for its topic's mirror is left due, unmarked; once the mirror is placed, the next pass posts it and marks it done", async () => {
    const turn = webDueOf();
    const decided = {
      queued: { outcome: "completed", text: "answer" },
      state: "decided",
    } as const;
    const waiting = pass([turn], { ...decided, replied: "mirror_pending" });

    const first = await waiting.run();

    expect(waiting.calls).toEqual([
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      "waitedPast 10000",
    ]);
    expect(first).toMatchObject({ replied: 0, retried: 0 });

    const placed = pass([turn], {
      ...decided,
      ended: "already_ended",
      replied: "enqueued",
    });
    expect(await placed.run()).toMatchObject({ replied: 1 });
    expect(placed.calls).toEqual([
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      `confirmReset ${turn.turnId}`,
      "waitedPast 10000",
    ]);
  });

  test("a web turn whose topic's mirror failed, or went nowhere, ends with no answer posted: marked done", async () => {
    const turn = webDueOf();
    const { run, calls } = pass([turn], {
      queued: { outcome: "completed", text: "answer" },
      state: "decided",
      replied: "no_thread",
    });
    expect(await run()).toMatchObject({ replied: 0 });
    expect(calls).toEqual([
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      `confirmReset ${turn.turnId}`,
      "waitedPast 10000",
    ]);
  });

  test("a web turn that ended with no decision is tried again with its input, the next attempt, and no line goes to Slack", async () => {
    const turn = webDueOf();
    const { run, calls } = pass([turn], {
      queued: { outcome: "failed", reason: "engine_failed" },
    });

    const result = await run();

    expect(calls).toContain(`retryWeb ${turn.turnId}`);
    // The retry line is asked of the store, which has no thread to say it in.
    expect(calls).toContain(`tell retrying ${turn.turnId}`);
    expect(slackOnly(calls)).toEqual([]);
    // Ended once its next try is written: not picked again.
    expect(calls).toContain(`confirmReset ${turn.turnId}`);
    expect(result).toMatchObject({ retried: 1, gaveUp: 0, reset: 0 });
  });

  test("a web turn's third try that ended with no decision is the last: no fourth, and it is marked done", async () => {
    const turn = webDueOf();
    const { run, calls } = pass([turn], {
      queued: { outcome: "completed", text: "" },
      attempt: { attempt: 3, counted: MENTION_TURN_ATTEMPTS },
    });

    const result = await run();

    expect(calls).not.toContain(`retryWeb ${turn.turnId}`);
    expect(slackOnly(calls)).toEqual([]);
    expect(calls).toContain(`confirmReset ${turn.turnId}`);
    // Its failure line has no thread: nothing is counted as said.
    expect(result).toMatchObject({ retried: 0, gaveUp: 0, ended: 1 });
  });

  test("a web turn a budget account refused, or one cancelled as the rollout left on, is not tried again", async () => {
    const cases = [
      [{ outcome: "failed", reason: "engine_failed" }, "budget"],
      [{ outcome: "failed", reason: "rollout_lowered" }, undefined],
    ] as const;
    for (const [queued, refusal] of cases) {
      const turn = webDueOf();
      const { run, calls } = pass([turn], {
        queued,
        ...(refusal === undefined ? {} : { refusal }),
      });

      const result = await run();

      expect([queued.reason, calls]).toEqual([
        queued.reason,
        expect.not.arrayContaining([`retryWeb ${turn.turnId}`]),
      ]);
      expect(slackOnly(calls)).toEqual([]);
      expect(calls).toContain(`confirmReset ${turn.turnId}`);
      expect(result).toMatchObject({ retried: 0, budgetRefused: 0 });
    }
  });

  test("a web turn still in its queue is left there, however long it waits", async () => {
    const turn = webDueOf(HOUR_MS);
    const { run, calls } = pass([turn], { queued: "pending" });

    const result = await run();

    expect(calls).toEqual(["waitedPast 10000"]);
    expect(result).toMatchObject({ ended: 0, retried: 0 });
  });
});

describe("a try its writer never queued", () => {
  test("a web try past its take time with no queue row is queued again, the same turn, not ended", async () => {
    const turn = webDueOf();
    const { run, calls } = pass([turn], { queued: null });

    const result = await run();

    expect(calls).toEqual([`requeueWeb ${turn.turnId}`, "waitedPast 10000"]);
    expect(result).toMatchObject({ requeued: 1, ended: 0, retried: 0 });
  });

  test("a web try queued again since by another pass, or by its writer, is left as it is", async () => {
    const turn = webDueOf();
    const { run, calls } = pass([turn], {
      queued: null,
      requeuedWeb: "duplicate",
    });

    const result = await run();

    expect(calls).toEqual([`requeueWeb ${turn.turnId}`, "waitedPast 10000"]);
    expect(result).toMatchObject({ requeued: 0, ended: 0 });
  });

  test("a web try its writer never queued that ended since, not running, is marked done when queuing it again says duplicate: not left due", async () => {
    const turn = webDueOf(60_000, null, false);
    const { run, calls } = pass([turn], {
      queued: null,
      requeuedWeb: "duplicate",
      ended: "already_ended",
    });

    const result = await run();

    expect(calls).toEqual([
      `requeueWeb ${turn.turnId}`,
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      `confirmReset ${turn.turnId}`,
      "waitedPast 10000",
    ]);
    expect(result).toMatchObject({ requeued: 0, ended: 1, retried: 0 });
  });

  test("a web try still within its take time, or within one since it was queued again, is waited for", async () => {
    for (const turn of [webDueOf(10_000), webDueOf(HOUR_MS, 10_000)]) {
      const { run, calls } = pass([turn], { queued: null });

      const result = await run();

      expect(calls).toEqual(["waitedPast 10000"]);
      expect(result).toMatchObject({ requeued: 0, ended: 0 });
    }
  });

  test("a web try missed again once queued again is ended with nothing tried and no line to Slack, as is one that cannot be queued again", async () => {
    const cases = [
      [webDueOf(HOUR_MS, 60_000), undefined],
      [webDueOf(), "rollout_off"],
      [webDueOf(), "input_gone"],
    ] as const;
    for (const [turn, requeued] of cases) {
      const { run, calls } = pass([turn], {
        queued: null,
        ...(requeued === undefined ? {} : { requeuedWeb: requeued }),
      });

      const result = await run();

      expect([requeued, calls]).toEqual([
        requeued,
        [
          ...(requeued === undefined ? [] : [`requeueWeb ${turn.turnId}`]),
          `endTurn ${turn.turnId}`,
          `spawn ${turn.turnId}`,
          `route ${turn.turnId}`,
          `reply ${turn.turnId}`,
          `confirmReset ${turn.turnId}`,
          "waitedPast 10000",
        ],
      ]);
      expect(result).toMatchObject({ requeued: 0, ended: 1, retried: 0 });
    }
  });

  test("a mention's try past its take time with no queue row ends on the line to send it again, once, then its thread is set back", async () => {
    const turn = dueOf();
    const { run, calls } = pass([turn], { queued: null });

    const result = await run();

    expect(calls).toEqual([
      `endTurn ${turn.turnId}`,
      `spawn ${turn.turnId}`,
      `route ${turn.turnId}`,
      `reply ${turn.turnId}`,
      `tell unfinished ${turn.turnId}`,
      `claimReset ${turn.turnId}`,
      `setStatus ${turn.thread?.threadTs}`,
      `confirmReset ${turn.turnId}`,
      "waitedPast 10000",
    ]);
    expect(result).toMatchObject({ unfinished: 1, retried: 0, gaveUp: 0 });
  });

  test("a mention's try that ended otherwise, or that a delete or a stop ended before its queue held it, gets no such line", async () => {
    const cases = [
      [
        { outcome: "failed", reason: "engine_failed" },
        "no_decision",
        "recorded",
      ],
      [null, "voided_by_delete", "already_ended"],
      [null, "no_decision", "already_ended"],
    ] as const;
    for (const [queued, state, ended] of cases) {
      const turn = dueOf();
      const { run, calls } = pass([turn], { queued, state, ended });

      const result = await run();

      expect([state, ended, calls]).toEqual([
        state,
        ended,
        expect.not.arrayContaining([`tell unfinished ${turn.turnId}`]),
      ]);
      expect(result).toMatchObject({ unfinished: 0 });
    }
  });
});

describe("endMentionTurns and a message given up unanswered", () => {
  const modelEnd = { outcome: "failed", reason: "runtime_failed" } as const;

  test("each way a message is given up keeps its input unanswered at the pass's time, never let go: its tries used, its budget refused, its call too large, its take time waited out", async () => {
    const cases = [
      ["tries used", { counted: MENTION_TURN_ATTEMPTS }, undefined, "failed"],
      ["budget", {}, "budget", "budget"],
      ["too large", { callTooLarge: true }, undefined, "too_large"],
      ["waited out", { waitedOut: true }, undefined, "expired"],
    ] as const;
    for (const [name, attempt, refusal, line] of cases) {
      const turn = dueOf();
      const before = Date.now();
      const { run, calls, kept } = pass([turn], {
        queued: name === "waited out" ? untaken : modelEnd,
        attempt,
        ...(refusal === undefined ? {} : { refusal }),
      });

      await run();

      expect([name, calls]).toEqual([
        name,
        expect.arrayContaining([
          `tell ${line} ${turn.turnId}`,
          `keepUnanswered ${turn.turnId}`,
        ]),
      ]);
      expect([name, calls]).toEqual([
        name,
        expect.not.arrayContaining([`letGo ${turn.turnId}`]),
      ]);
      expect(kept).toHaveLength(1);
      expect(kept[0]?.getTime()).toBeGreaterThanOrEqual(before);
      expect(kept[0]?.getTime()).toBeLessThanOrEqual(Date.now());
    }
  });

  test("a try followed by its next try lets its input go and keeps nothing unanswered", async () => {
    const turn = dueOf();
    const { run, calls } = pass([turn], {
      queued: modelEnd,
      attempt: { counted: 1 },
    });

    await run();

    expect(calls).toContain(`retry ${turn.turnId}`);
    expect(calls).toContain(`letGo ${turn.turnId}`);
    expect(calls).not.toContain(`keepUnanswered ${turn.turnId}`);
  });

  test("the pass lets go of unanswered inputs past their keep and logs how many, one line with the count alone; none let go, no line", async () => {
    const some = pass([], { queued: "pending", forgetUnanswered: 3 });
    await some.run();
    expect(some.forgetLimits).toEqual([10]);
    expect(some.logged).toEqual([
      {
        level: "info",
        message: "Unanswered inputs let go past their keep",
        fields: { forgotten: 3 },
      },
    ]);

    const none = pass([], { queued: "pending", forgetUnanswered: 0 });
    await none.run();
    expect(none.forgetLimits).toEqual([10]);
    expect(none.logged).toEqual([]);
  });

  test("a failure letting go of unanswered inputs is counted and warned of by its error's name, and the pass goes on", async () => {
    const failing = pass([], { queued: "pending", forgetUnanswered: "throws" });

    const result = await failing.run();

    expect(result).toMatchObject({ failed: 1 });
    expect(failing.logged).toEqual([
      {
        level: "warn",
        message: "Unanswered inputs not let go; tried again",
        fields: { error_name: "TypeError" },
      },
    ]);
  });
});
