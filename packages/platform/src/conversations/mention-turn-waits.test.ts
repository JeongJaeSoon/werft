import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTurnCallRefusal,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import type { ConversationTurnOutcome } from "../ports/conversation-turn-queue.ts";
import {
  endMentionTurns,
  MENTION_TURN_ATTEMPTS,
  MENTION_TURN_PLACE_RETRY_MS,
  type MentionTurnAttempt,
  type MentionTurnDue,
} from "./conversation-turns.ts";

const quiet = { info: () => {}, warn: () => {} };
const HOUR_MS = 60 * 60_000;

/** One pass over `due`, each turn's queue answering `queued`. */
function pass(
  due: MentionTurnDue[],
  options: {
    queued: ConversationTurnOutcome | "pending" | null;
    refusal?: ConversationTurnCallRefusal;
    attempt?: Partial<MentionTurnAttempt>;
    /** The tries waitedPast() names. */
    waited?: ConversationTurnId[];
  },
) {
  const calls: string[] = [];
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
      replies: { post: log("reply") },
      reactions: { react: log("react") },
      tasks: { spawn: log("spawn"), route: log("route") },
      calls: {
        endTurn: async (turnId) => {
          calls.push(`endTurn ${turnId}`);
          return { state: "no_decision", refusal: options.refusal ?? null };
        },
      },
      retries: {
        attemptOf: async () => ({
          inputId: conversationInputIdSchema.parse(randomUUID()),
          attempt: 1,
          counted: 1,
          // Ended long ago: no wait between tries is left.
          endedAt: new Date(Date.now() - HOUR_MS),
          wentOut: false,
          callInFlight: false,
          waitedOnProvider: false,
          callTooLarge: false,
          waitedOut: false,
          ...options.attempt,
        }),
        tell: async (turnId, line) => {
          calls.push(`tell ${line} ${turnId}`);
          return "enqueued";
        },
        letGo: async (turnId) => {
          calls.push(`letGo ${turnId}`);
        },
        waitedPast: async (waitMs) => {
          calls.push(`waitedPast ${waitMs}`);
          return options.waited ?? [];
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
      setStatus: async (turn) => {
        calls.push(`setStatus ${turn.thread.threadTs}`);
        return true;
      },
      takeMs: 30_000,
      claimMs: 60_000,
      limit: 10,
      deadline: Date.now() + 10_000,
      logger: quiet,
    });
  return { run, calls };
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

  test("a mention's try waiting 10 s for its slot gets the waiting line, and nothing else: not ended, not tried again, its thread not set back", async () => {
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

  test("a try that waited out its take time untaken ends on the line to call again: no try after it, its input let go, its thread set back", async () => {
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
      expect(calls).toContain(`letGo ${turn.turnId}`);
      expect(calls).toContain("setStatus 1.2");
      expect(result).toMatchObject({ retried: 0, gaveUp: 1, reset: 1 });
    }
  });

  test("a try that ended untaken before a mention's take time, as an older slack role queued it, is tried again and counted as before: no line to call again", async () => {
    const tried = [];
    for (const counted of [1, 2, MENTION_TURN_ATTEMPTS]) {
      const turn = dueOf();
      const { run, calls } = pass([turn], {
        queued: untaken,
        attempt: { attempt: counted, counted, waitedOut: false },
      });
      await run();
      tried.push(
        calls
          .filter((call) => call.startsWith("tell") || call.startsWith("retry"))
          .map((call) => call.replace(` ${turn.turnId}`, "")),
      );
    }

    expect(tried).toEqual([
      ["tell retrying", "retry"],
      ["tell retrying", "retry"],
      ["tell failed"],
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
