import { describe, expect, test } from "bun:test";
import type {
  HeartbeatInput,
  HeartbeatResult,
  WorkerTokenHash,
} from "@werft-ai/platform";
import { type BatchAnswer, createBeatBatcher } from "./heartbeat-batch.ts";

// How beats wait in line and are handed on, with the statement stood in for:
// what it writes is heartbeat.test.ts's, what it skips the integration
// test's.

const OK: HeartbeatResult = {
  outcome: "ok",
  leaseExpiresAt: new Date(0),
  leaseRemainingMs: 1,
  authRevision: 0,
  controlPending: false,
};

const tokenHash = () =>
  crypto.getRandomValues(new Uint8Array(32)) as WorkerTokenHash;

function input(
  sessionId = crypto.randomUUID(),
  attemptId = crypto.randomUUID(),
  hash = tokenHash(),
): HeartbeatInput {
  return {
    fence: {
      sessionId,
      attemptId,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 0,
    },
    tokenHash: hash,
    now: new Date(),
    leaseTtlMs: 30_000,
    credentialTtlMs: 60_000,
    attemptState: "running",
  };
}

function harness(connections = 2) {
  const batches: {
    inputs: HeartbeatInput[];
    answer: (answers: BatchAnswer[]) => void;
    fail: (error: Error) => void;
  }[] = [];
  const failures: number[] = [];
  const batcher = createBeatBatcher({
    connections,
    batch: (inputs) =>
      new Promise((answer, fail) => batches.push({ inputs, answer, fail })),
    onBatchError: (_error, beats) => failures.push(beats),
  });
  return { ...batcher, batches, failures };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const within = (answer: Promise<unknown>) =>
  Promise.race([
    answer,
    new Promise((resolve) => setTimeout(resolve, 500, "still waiting")),
  ]);
const attempt = () =>
  [crypto.randomUUID(), crypto.randomUUID(), tokenHash()] as const;

describe("the heartbeat batcher", () => {
  test("a batch that fails goes into the line once more, and its second failure is its beats' answer", async () => {
    const h = harness(1);
    const busy = h.beat(input());
    await settled();
    const beats = [input(), input()];
    const answers = beats.map((one) => h.beat(one));
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches[1]?.inputs).toEqual(beats);
    h.batches[1]?.fail(new Error("canceling statement due to lock timeout"));
    await settled();
    expect(h.batches[2]?.inputs).toEqual(beats);
    const timeout = new Error("canceling statement due to statement timeout");
    h.batches[2]?.fail(timeout);
    expect(await Promise.allSettled(answers)).toEqual([
      { status: "rejected", reason: timeout },
      { status: "rejected", reason: timeout },
    ]);
    expect(h.batches).toHaveLength(3);
    expect(h.failures).toEqual([2, 2]);
  });

  test("a failed batch's beats are answered by the batch they go again in", async () => {
    const h = harness(1);
    const beat = input();
    const answer = h.beat(beat);
    await settled();
    h.batches[0]?.fail(new Error("connection terminated"));
    await settled();
    expect(h.batches[1]?.inputs).toEqual([beat]);
    h.batches[1]?.answer([OK]);
    expect(await answer).toEqual(OK);
  });

  test("a beat a batch skipped, with no other beat coming, goes once more on its own and lands once its row is free", async () => {
    const h = harness(1);
    const beat = input();
    const answer = h.beat(beat);
    await settled();
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([beat]);
    h.batches[1]?.answer([OK]);
    expect(
      await Promise.race([
        answer,
        new Promise((resolve) => setTimeout(resolve, 500, "still waiting")),
      ]),
    ).toEqual(OK);
    expect(h.batches).toHaveLength(2);
  });

  test("a beat skipped twice goes with the next batch a fresh beat starts, and starts none itself; an error for one beat refuses that beat alone", async () => {
    const h = harness(1);
    const [skipped, refused] = [input(), input()];
    const first = h.beat(skipped);
    await settled();
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([skipped]);
    h.batches[1]?.answer([undefined]);
    await settled();
    await settled();
    expect(h.batches).toHaveLength(2);
    expect(h.waiting()).toBe(1);
    const second = h.beat(refused);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([skipped, refused]);
    h.batches[2]?.answer([OK, new Error("affected 0 rows")]);
    expect(await first).toEqual(OK);
    await expect(second).rejects.toThrow("affected 0 rows");
  });

  test("a newer beat of an attempt skipped twice starts a batch again, and answers both requests", async () => {
    const h = harness(1);
    const [sessionId, attemptId, hash] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      tokenHash(),
    ];
    const first = h.beat(input(sessionId, attemptId, hash));
    await settled();
    h.batches[0]?.answer([undefined]);
    await settled();
    h.batches[1]?.answer([undefined]);
    await settled();
    await settled();
    expect(h.batches).toHaveLength(2);
    const newer = input(sessionId, attemptId, hash);
    const second = h.beat(newer);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([newer]);
    h.batches[2]?.answer([OK]);
    expect(await Promise.all([first, second])).toEqual([OK, OK]);
  });

  // Two beats of one key out at once let one skip the other's held row with
  // nothing left to revive it: every test below hung while that was so.
  test("a newer beat of an attempt whose skipped beat is out waits in line, and takes that beat on when it comes back skipped again", async () => {
    const h = harness(2);
    const [sessionId, attemptId, hash] = attempt();
    const beat = input(sessionId, attemptId, hash);
    const first = h.beat(beat);
    await settled();
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([beat]);
    const newer = input(sessionId, attemptId, hash);
    const second = h.beat(newer);
    await settled();
    expect(h.batches).toHaveLength(2);
    expect(h.waiting()).toBe(1);
    h.batches[1]?.answer([undefined]);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([newer]);
    h.batches[2]?.answer([OK]);
    expect(await within(Promise.all([first, second]))).toEqual([OK, OK]);
    expect(h.waiting()).toBe(0);
    expect(h.batches).toHaveLength(3);
  });

  test("beats of an attempt that come while one is out wait in line, and the newest answers every request even after two skips", async () => {
    const h = harness(2);
    const [sessionId, attemptId, hash] = attempt();
    const [one, two] = [
      input(sessionId, attemptId, hash),
      input(sessionId, attemptId, hash),
    ];
    const first = h.beat(one);
    await settled();
    const second = h.beat(two);
    await settled();
    expect(h.batches.map((batch) => batch.inputs)).toEqual([[one]]);
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([two]);
    h.batches[1]?.answer([undefined]);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([two]);
    h.batches[2]?.answer([undefined]);
    await settled();
    await settled();
    expect(h.batches).toHaveLength(3);
    expect(h.waiting()).toBe(1);
    const newer = input(sessionId, attemptId, hash);
    const third = h.beat(newer);
    await settled();
    expect(h.batches[3]?.inputs).toEqual([newer]);
    h.batches[3]?.answer([OK]);
    expect(await within(Promise.all([first, second, third]))).toEqual([
      OK,
      OK,
      OK,
    ]);
    expect(h.waiting()).toBe(0);
    expect(h.batches).toHaveLength(4);
  });

  test("two beats of one attempt never go out at once: the later waits in line and takes on the earlier when it comes back skipped", async () => {
    const h = harness(2);
    const [sessionId, attemptId, hash] = attempt();
    const [one, two] = [
      input(sessionId, attemptId, hash),
      input(sessionId, attemptId, hash),
    ];
    const first = h.beat(one);
    await settled();
    const second = h.beat(two);
    await settled();
    expect(h.batches).toHaveLength(1);
    expect(h.waiting()).toBe(1);
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([two]);
    h.batches[1]?.answer([OK]);
    expect(await within(Promise.all([first, second]))).toEqual([OK, OK]);
    expect(h.batches).toHaveLength(2);
  });

  test("the last beat of an attempt waits in line while its earlier beat is out, and goes out once that one is answered", async () => {
    const h = harness(2);
    const [sessionId, attemptId, hash] = attempt();
    const earlier = h.beat(input(sessionId, attemptId, hash));
    await settled();
    const beat = input(sessionId, attemptId, hash);
    const last = h.beat(beat);
    await settled();
    expect(h.batches).toHaveLength(1);
    expect(h.waiting()).toBe(1);
    h.batches[0]?.answer([OK]);
    expect(await within(earlier)).toEqual(OK);
    await settled();
    expect(h.batches[1]?.inputs).toEqual([beat]);
    h.batches[1]?.answer([OK]);
    expect(await within(last)).toEqual(OK);
    expect(h.waiting()).toBe(0);
  });

  test("a beat skipped twice does not go out alone, nor an empty batch, while the only fresh beat waits for its attempt's batch", async () => {
    const h = harness(3);
    const [sessionId, attemptId, hash] = attempt();
    const earlier = h.beat(input(sessionId, attemptId, hash));
    await settled();
    const stale = input();
    const first = h.beat(stale);
    await settled();
    h.batches[1]?.answer([undefined]);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([stale]);
    h.batches[2]?.answer([undefined]);
    await settled();
    await settled();
    const fresh = input(sessionId, attemptId, hash);
    const second = h.beat(fresh);
    await settled();
    expect(h.batches).toHaveLength(3);
    expect(h.waiting()).toBe(2);
    h.batches[0]?.answer([OK]);
    await settled();
    expect(h.batches[3]?.inputs).toEqual([stale, fresh]);
    h.batches[3]?.answer([OK, OK]);
    expect(await within(Promise.all([earlier, first, second]))).toEqual([
      OK,
      OK,
      OK,
    ]);
    expect(h.batches).toHaveLength(4);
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

  test("ten beats of one attempt while its row is held stand in line as one, and every request gets the newest beat's answer", async () => {
    const h = harness(1);
    const [sessionId, attemptId, hash] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      tokenHash(),
    ];
    const held = h.beat(input(sessionId, attemptId, hash));
    await settled();
    // Each beat its own: the line must carry the tenth, not the first.
    const beats = Array.from(
      { length: 10 },
      (_, n): HeartbeatInput => ({
        ...input(sessionId, attemptId, hash),
        now: new Date(1_000 + n),
        attemptState: n === 9 ? "draining" : "running",
      }),
    );
    const answers = beats.map((one) => h.beat(one));
    expect(h.waiting()).toBe(1);
    h.batches[0]?.answer([undefined]);
    await settled();
    expect(h.batches[1]?.inputs).toEqual(beats.slice(9));
    // The answer is read off the beat the batch wrote.
    const written = h.batches[1]?.inputs[0];
    h.batches[1]?.answer([
      { ...OK, leaseRemainingMs: written?.now.getTime() ?? 0 },
    ]);
    const newest: HeartbeatResult = { ...OK, leaseRemainingMs: 1_009 };
    for (const answer of await Promise.all([held, ...answers])) {
      expect(answer).toEqual(newest);
    }
    expect(answers).toHaveLength(10);
    expect(h.batches).toHaveLength(2);
  });

  test("beats of one attempt under two tokens never stand in for each other", async () => {
    const h = harness(1);
    const busy = h.beat(input());
    await settled();
    const [sessionId, attemptId] = [crypto.randomUUID(), crypto.randomUUID()];
    const mine = input(sessionId, attemptId);
    const theirs = input(sessionId, attemptId);
    const answers = [h.beat(mine), h.beat(theirs)];
    expect(h.waiting()).toBe(2);
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches[1]?.inputs).toEqual([mine]);
    h.batches[1]?.answer([OK]);
    await settled();
    expect(h.batches[2]?.inputs).toEqual([theirs]);
    const refused: HeartbeatResult = {
      outcome: "token_refused",
      refusal: "other_binding",
    };
    h.batches[2]?.answer([refused]);
    expect(await Promise.all(answers)).toEqual([OK, refused]);
  });

  test("a request whose caller is gone leaves the line, and one already gone never joins it", async () => {
    const h = harness(1);
    const busy = h.beat(input());
    await settled();
    const caller = new AbortController();
    const left = h.beat(input(), caller.signal);
    const stays = input();
    const answer = h.beat(stays);
    expect(h.waiting()).toBe(2);
    caller.abort(new Error("client closed"));
    await expect(left).rejects.toThrow("client closed");
    expect(h.waiting()).toBe(1);
    await expect(h.beat(input(), caller.signal)).rejects.toThrow(
      "client closed",
    );
    expect(h.waiting()).toBe(1);
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches[1]?.inputs).toEqual([stays]);
    h.batches[1]?.answer([OK]);
    expect(await answer).toEqual(OK);
  });

  test("a gone request one of a beat's requests leaves keeps the beat in line for the others", async () => {
    const h = harness(1);
    const busy = h.beat(input());
    await settled();
    const [sessionId, attemptId, hash] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      tokenHash(),
    ];
    const caller = new AbortController();
    const left = h.beat(input(sessionId, attemptId, hash), caller.signal);
    const newer = input(sessionId, attemptId, hash);
    const answer = h.beat(newer);
    caller.abort(new Error("client closed"));
    await expect(left).rejects.toThrow("client closed");
    expect(h.waiting()).toBe(1);
    h.batches[0]?.answer([OK]);
    await busy;
    await settled();
    expect(h.batches[1]?.inputs).toEqual([newer]);
    h.batches[1]?.answer([OK]);
    expect(await answer).toEqual(OK);
  });
});
