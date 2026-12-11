import { describe, expect, test } from "bun:test";
import type { HeartbeatInput, HeartbeatResult } from "@werft-ai/platform";
import { type BatchAnswer, createBeatBatcher } from "./heartbeat-batch.ts";

// How beats are gathered and handed on, with the statements stood in for:
// what they write is heartbeat.test.ts's, their lock waits the integration
// test's.

const OK: HeartbeatResult = {
  outcome: "ok",
  leaseExpiresAt: new Date(0),
  leaseRemainingMs: 1,
  authRevision: 0,
  controlPending: false,
};

function input(sessionId = crypto.randomUUID()): HeartbeatInput {
  return {
    fence: {
      sessionId,
      attemptId: crypto.randomUUID(),
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 0,
    },
    now: new Date(),
    leaseTtlMs: 30_000,
    credentialTtlMs: 60_000,
    attemptState: "running",
  };
}

function harness(connections = 2, gatherWaitMs = 60_000) {
  const batches: {
    inputs: HeartbeatInput[];
    answer: (answers: BatchAnswer[]) => void;
    fail: (error: Error) => void;
  }[] = [];
  const singles: HeartbeatInput[] = [];
  const failures: number[] = [];
  const beat = createBeatBatcher({
    connections,
    gatherWaitMs,
    batch: (inputs) =>
      new Promise((answer, fail) => batches.push({ inputs, answer, fail })),
    single: async (one) => {
      singles.push(one);
      return OK;
    },
    onBatchError: (_error, beats) => failures.push(beats),
  });
  return { beat, batches, singles, failures };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the heartbeat batcher", () => {
  test("a batch that fails sends each of its beats once on its own, and never into another batch", async () => {
    const h = harness(1);
    const busy = h.beat(input());
    await settled();
    const beats = [input(), input()];
    const answers = beats.map((one) => h.beat(one));
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches[1]?.inputs).toEqual(beats);
    h.batches[1]?.fail(
      new Error("canceling statement due to statement timeout"),
    );
    expect(await Promise.all(answers)).toEqual([OK, OK]);
    expect(h.singles).toEqual(beats);
    expect(h.batches).toHaveLength(2);
    expect(h.failures).toEqual([2]);
  });

  test("a beat the batch left goes on its own; an error for one beat refuses that beat alone", async () => {
    const h = harness(1);
    const [left, refused, renewed] = [input(), input(), input()];
    const first = h.beat(left);
    await settled();
    const second = h.beat(refused);
    const third = h.beat(renewed);
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([refused, renewed]);
    h.batches[1]?.answer([new Error("affected 0 rows"), OK]);
    expect(await first).toEqual(OK);
    expect(h.singles).toEqual([left]);
    await expect(second).rejects.toThrow("affected 0 rows");
    expect(await third).toEqual(OK);
  });

  test("a second beat of a session already taken waits for the next batch", async () => {
    const h = harness(1);
    const busy = h.beat(input());
    await settled();
    const sessionId = crypto.randomUUID();
    const [early, late, other] = [input(sessionId), input(sessionId), input()];
    const answers = [early, late, other].map((one) => h.beat(one));
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches[1]?.inputs).toEqual([early, other]);
    h.batches[1]?.answer([OK, OK]);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([late]);
    h.batches[2]?.answer([OK]);
    expect(await Promise.all(answers)).toEqual([OK, OK, OK]);
  });

  test("beats that come while every connection is busy go together into the next batch, never more batches at once than connections", async () => {
    const h = harness(2);
    const running = [h.beat(input()), h.beat(input())];
    await settled();
    expect(h.batches).toHaveLength(2);
    const waiting = [input(), input(), input()];
    const answers = waiting.map((one) => h.beat(one));
    await settled();
    expect(h.batches).toHaveLength(2);
    h.batches[0]?.answer([OK]);
    await settled();
    expect(h.batches).toHaveLength(3);
    expect(h.batches[2]?.inputs).toEqual(waiting);
    h.batches[1]?.answer([OK]);
    h.batches[2]?.answer([OK, OK, OK]);
    expect(await Promise.all([...running, ...answers])).toEqual([
      OK,
      OK,
      OK,
      OK,
      OK,
    ]);
    expect(h.batches).toHaveLength(3);
  });

  test("a beat no connection took within the gather wait goes on its own", async () => {
    const h = harness(1, 20);
    const busy = h.beat(input());
    await settled();
    const late = input();
    const answer = h.beat(late);
    expect(await answer).toEqual(OK);
    expect(h.singles).toEqual([late]);
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches).toHaveLength(1);
  });
});
