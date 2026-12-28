import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  type HeartbeatRequest,
  type HeartbeatResponse,
  type TranscriptReport,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_LEASE_SAFETY_MARGIN_MS,
  type WorkerScope,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { assertProperty, fc } from "@werft-ai/testkit/property";

import { EngineNotes } from "./engine-notes.ts";
import {
  Heartbeat,
  type HeartbeatOptions,
  type HeartbeatTimer,
  nextHeartbeatDelay,
} from "./heartbeat.ts";

class FakeClock {
  private time = 0;
  private nextId = 0;
  private readonly timers = new Map<number, { at: number; run: () => void }>();

  now = () => this.time;
  schedule: HeartbeatTimer = (run, ms) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + Math.max(1, ms), run });
    return () => {
      this.timers.delete(id);
    };
  };

  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      // Drain promise continuations before looking for the next timer.
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      const next = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      this.time = next[1].at;
      this.timers.delete(next[0]);
      next[1].run();
    }
    this.time = end;
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.schedule(resolve, ms);
    });
  }
}

let timer: FakeClock;
beforeEach(() => {
  timer = new FakeClock();
});

const scope: WorkerScope = {
  session_id: "11111111-1111-4111-8111-111111111111",
  turn_id: null,
  attempt_id: "att_1",
  lease_epoch: 3,
  execution_generation: 1,
  auth_revision: 7,
};

function heartbeat(
  beat: (request: HeartbeatRequest) => Promise<HeartbeatResponse>,
  options: {
    intervalMs?: number;
    remainingMs?: number;
    safetyMarginMs?: number;
    monotonicNow?: () => number;
    transcript?: () => TranscriptReport | undefined;
  } = {},
) {
  const lost: string[] = [];
  const errors: unknown[] = [];
  const ownership: string[] = [];
  const beats: HeartbeatRequest[] = [];
  const monotonicNow = options.monotonicNow ?? timer.now;
  const instance = new Heartbeat({
    gateway: {
      heartbeat: (request) => {
        beats.push(request);
        return beat(request);
      },
    },
    scope: () => scope,
    attemptState: () => "running",
    intervalMs: options.intervalMs ?? 1,
    lease: {
      remainingMs: options.remainingMs ?? 30_000,
      sentAt: monotonicNow(),
    },
    safetyMarginMs: options.safetyMarginMs ?? 1_000,
    onLost: (reason, error) => {
      lost.push(reason);
      errors.push(error);
    },
    onUnconfirmed: () => ownership.push("unconfirmed"),
    onConfirmed: (beats) => ownership.push(`confirmed after ${beats}`),
    monotonicNow,
    scheduleTimer: timer.schedule,
    ...(options.transcript === undefined
      ? {}
      : { transcript: options.transcript }),
  });
  return { beats, errors, heartbeat: instance, lost, ownership };
}

function answer(remainingMs: number) {
  return {
    lease_expires_at: new Date(Date.now() + remainingMs).toISOString(),
    lease_remaining_ms: remainingMs,
    auth_revision: scope.auth_revision,
    control_pending: false,
  };
}

async function settle(): Promise<void> {
  await timer.advance(30);
}

async function stop(beat: Heartbeat): Promise<void> {
  const stopped = beat.stop();
  await timer.advance(60_000);
  await stopped;
}

async function until(done: () => boolean, withinMs = 2_000): Promise<void> {
  const started = timer.now();
  while (!done()) {
    if (timer.now() - started > withinMs) throw new Error("timed out");
    await timer.advance(5);
  }
}

describe("Heartbeat", () => {
  test("the lease left is the monotonic sum alone, however the wall clock jumps and whatever deadline an answer names, down to nothing a margin before its end", async () => {
    type Step = {
      wallJumpMs: number;
      advanceMs: number;
      remainingMs: number;
      expiresInMs: number;
    };
    const steps = fc.array(
      fc.record({
        wallJumpMs: fc.integer({ min: -7_200_000, max: 7_200_000 }),
        advanceMs: fc.integer({ min: 0, max: 3_000 }),
        remainingMs: fc.integer({ min: 6_000, max: 60_000 }),
        expiresInMs: fc.integer({ min: -7_200_000, max: 7_200_000 }),
      }),
      { maxLength: 6 },
    );
    const examples: [number, Step[]][] = [
      [3_000, []],
      [
        1_000,
        [
          {
            wallJumpMs: 3_600_000,
            advanceMs: 1_000,
            remainingMs: 30_000,
            expiresInMs: -3_600_000,
          },
          {
            wallJumpMs: -7_200_000,
            advanceMs: 3_000,
            remainingMs: 6_000,
            expiresInMs: 7_200_000,
          },
        ],
      ],
    ];
    await assertProperty(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 2_000 }),
        steps,
        async (marginMs, steps) => {
          let clock = 0;
          let next = { remainingMs: 0, expiresInMs: 0 };
          const { heartbeat: beat, lost } = heartbeat(
            async () => ({
              ...answer(next.remainingMs),
              lease_expires_at: new Date(
                Date.now() + next.expiresInMs,
              ).toISOString(),
            }),
            {
              remainingMs: 10_000,
              safetyMarginMs: marginMs,
              monotonicNow: () => clock,
            },
          );
          let deadline = 10_000;
          const left = () => Math.max(0, deadline - marginMs - clock);
          try {
            for (const step of steps) {
              setSystemTime(new Date(Date.now() + step.wallJumpMs));
              clock += step.advanceMs;
              expect(beat.leaseLeftMs).toBe(left());
              next = step;
              await beat.beatOnce();
              deadline = Math.max(deadline, clock + step.remainingMs);
              expect(beat.leaseLeftMs).toBe(left());
            }
            for (const past of [-1, 0, 1, 3_600_000]) {
              clock = deadline - marginMs + past;
              expect(beat.leaseLeftMs).toBe(Math.max(0, -past));
            }
            expect(lost).toEqual([]);
          } finally {
            setSystemTime();
          }
        },
      ),
      { examples },
    );
  });

  test("a grant never shortens the lease: beats in flight together, answered in any order, leave the latest end any of them won", async () => {
    type Beat = { advanceMs: number; remainingMs: number };
    const beats = fc
      .array(
        fc.record({
          advanceMs: fc.integer({ min: 0, max: 2_000 }),
          remainingMs: fc.integer({ min: 0, max: 60_000 }),
        }),
        { minLength: 1, maxLength: 6 },
      )
      .chain((sent) =>
        fc.tuple(
          fc.constant(sent),
          fc.shuffledSubarray(
            sent.map((_, index) => index),
            { minLength: sent.length },
          ),
        ),
      );
    const examples: [[Beat[], number[]]][] = [
      [[[{ advanceMs: 1_000, remainingMs: 5_000 }], [0]]],
      [[[{ advanceMs: 4_000, remainingMs: 30_000 }], [0]]],
      [
        [
          [
            { advanceMs: 0, remainingMs: 50_000 },
            { advanceMs: 1_000, remainingMs: 5_000 },
          ],
          [0, 1],
        ],
      ],
    ];
    await assertProperty(
      fc.asyncProperty(beats, async ([sent, order]) => {
        let clock = 0;
        const answers: { resolve: (response: HeartbeatResponse) => void }[] =
          [];
        const { heartbeat: beat, lost } = heartbeat(
          () => {
            const answered = Promise.withResolvers<HeartbeatResponse>();
            answers.push(answered);
            return answered.promise;
          },
          {
            remainingMs: 30_000,
            safetyMarginMs: 1_000,
            monotonicNow: () => clock,
          },
        );
        const sentAt: number[] = [];
        const beaten: Promise<void>[] = [];
        for (const { advanceMs } of sent) {
          clock += advanceMs;
          sentAt.push(clock);
          beaten.push(beat.beatOnce());
        }
        let deadline = 30_000;
        for (const index of order) {
          const remainingMs = sent[index]?.remainingMs ?? 0;
          answers[index]?.resolve(answer(remainingMs));
          await beaten[index];
          deadline = Math.max(deadline, (sentAt[index] ?? 0) + remainingMs);
          expect(beat.leaseLeftMs).toBe(deadline - 1_000 - clock);
        }
        expect(lost).toEqual([]);
      }),
      { examples },
    );
  });

  test("the next beat is due within the interval and by half of the lease left, and no sooner than both allow", () => {
    assertProperty(
      fc.property(
        fc.integer({ min: 1, max: 120_000 }),
        fc.integer({ min: 0, max: 240_000 }),
        (intervalMs, leftMs) => {
          const delay = nextHeartbeatDelay(intervalMs, leftMs);
          expect(Number.isInteger(delay) && delay >= 0).toBe(true);
          expect(delay).toBeLessThanOrEqual(intervalMs);
          expect(delay * 2).toBeLessThanOrEqual(leftMs);
          expect(delay === intervalMs || (delay + 1) * 2 > leftMs).toBe(true);
        },
      ),
      {
        examples: [
          [10_000, 50],
          [300, 10_000],
          [300, 1],
          [300, 0],
        ],
      },
    );
  });

  test("injected clock renews across wall jumps beyond the original TTL, then loses exactly at the safety margin", async () => {
    let unreachable = false;
    let refused = 0;
    let lastGrantSentAt = 0;
    const losses: { at: number; reason: string }[] = [];
    const beat = new Heartbeat({
      gateway: {
        heartbeat: async () => {
          if (unreachable) {
            refused += 1;
            throw new WorkerGatewayRequestError(0, null, "socket closed", true);
          }
          lastGrantSentAt = timer.now();
          return answer(10_000);
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: 300,
      lease: { remainingMs: 10_000, sentAt: timer.now() },
      safetyMarginMs: 3_000,
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
      onLost: (reason) => losses.push({ at: timer.now(), reason }),
    });
    beat.start();
    try {
      setSystemTime(new Date(Date.now() + 3_600_000));
      await timer.advance(5_000);
      setSystemTime(new Date(Date.now() - 7_200_000));
      await timer.advance(10_000);
      expect(lastGrantSentAt + 10_000).toBeGreaterThan(15_000);
      expect(losses).toEqual([]);

      const deadline = lastGrantSentAt + 10_000;
      const cutoff = deadline - 3_000;
      unreachable = true;
      await timer.advance(cutoff - timer.now() - 1);
      expect(losses).toEqual([]);
      await timer.advance(1);
      expect(losses).toHaveLength(1);
      expect(losses[0]?.reason).toContain(
        "lease given up 3000ms before it runs out",
      );
      expect(losses[0]?.at).toBe(cutoff);
      expect(losses[0]?.at).toBeLessThan(deadline);
      expect(refused).toBeGreaterThan(1);
      expect(deadline - (losses[0]?.at ?? 0)).toBe(3_000);
    } finally {
      setSystemTime();
      await beat.stop();
    }
  });

  test("default clock and timer renew across forward and backward wall clock jumps", async () => {
    const recorded = Promise.withResolvers<void>();
    const lost: string[] = [];
    const beat = new Heartbeat({
      gateway: {
        heartbeat: async () => ({ ...answer(60_000), control_pending: true }),
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: 10_000,
      lease: { remainingMs: 30_000, sentAt: performance.now() },
      safetyMarginMs: 1_000,
      onLost: (reason) => lost.push(reason),
      onControlPending: recorded.resolve,
    });
    beat.start();
    try {
      beat.beatNow();
      await recorded.promise;
      for (const jump of [3_600_000, -7_200_000]) {
        setSystemTime(new Date(Date.now() + jump));
        expect(beat.leaseLeftMs).toBeGreaterThan(30_000);
        expect(beat.leaseLeftMs).toBeLessThanOrEqual(59_000);
        await beat.beatOnce();
        expect(beat.leaseLeftMs).toBeGreaterThan(30_000);
        expect(beat.leaseLeftMs).toBeLessThanOrEqual(59_000);
        expect(lost).toEqual([]);
      }
    } finally {
      setSystemTime();
      await beat.stop();
    }
  });

  test("what a beat has for the engine is handed over once, however often it comes", async () => {
    const notes = new EngineNotes();
    const says = [["one"], ["one", "two"], undefined, ["two"]];
    const beat = new Heartbeat({
      gateway: {
        heartbeat: async () => {
          const next = says.shift();
          return { ...answer(60_000), ...(next && { notes: next }) };
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: 10_000,
      lease: { remainingMs: 30_000, sentAt: timer.now() },
      safetyMarginMs: 1_000,
      onLost: () => {},
      onNotes: (heard) => notes.hear(heard),
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
    });
    await beat.beatOnce();
    expect(notes.take()).toEqual(["one"]);
    await beat.beatOnce();
    await beat.beatOnce();
    await beat.beatOnce();
    expect(notes.take()).toEqual(["two"]);
    expect(notes.take()).toEqual([]);
  });

  test("reports the attempt alive and carries the lease forward", async () => {
    const { beats, heartbeat: beat } = heartbeat(async () => answer(60_000), {
      remainingMs: 5_000,
    });
    beat.start();
    await settle();
    await beat.stop();

    expect(beats.length).toBeGreaterThan(0);
    expect(beats[0]?.attempt_state).toBe("running");
    expect(beats[0]?.lease_epoch).toBe(3);
    expect(beat.leaseLeftMs).toBeGreaterThan(5_000);
    expect(beat.leaseLeftMs).toBeLessThanOrEqual(60_000 - 1_000);
  });

  test("counts the remainder from when the beat was sent, not from when its answer came", async () => {
    let clock = 0;
    const { heartbeat: beat } = heartbeat(
      async () => {
        // The answer takes 4s to come back: that is spent lease, not extra.
        clock += 4_000;
        return answer(30_000);
      },
      { remainingMs: 10_000, safetyMarginMs: 2_000, monotonicNow: () => clock },
    );
    await beat.beatOnce();

    expect(beat.leaseLeftMs).toBe(30_000 - 4_000 - 2_000);
  });

  test("an answer that grants less never shortens a lease already granted", async () => {
    let clock = 0;
    const grants = [30_000, 5_000];
    const { heartbeat: beat } = heartbeat(
      async () => answer(grants.shift() ?? 0),
      {
        remainingMs: 10_000,
        safetyMarginMs: 1_000,
        monotonicNow: () => clock,
      },
    );
    await beat.beatOnce();
    clock += 1_000;
    await beat.beatOnce();

    expect(beat.leaseLeftMs).toBe(30_000 - 1_000 - 1_000);
  });

  test("the lease is judged on the monotonic clock whatever the wall clock or the answer's deadline say", async () => {
    // A gateway whose clock is an hour behind the worker's: the deadline it
    // names is already past on this side, and only the remainder counts.
    const {
      beats,
      heartbeat: beat,
      lost,
    } = heartbeat(
      async () => ({
        ...answer(5_000),
        lease_expires_at: new Date(Date.now() - 3_600_000).toISOString(),
      }),
      { remainingMs: 5_000, safetyMarginMs: 1_000 },
    );
    try {
      beat.start();
      await settle();
      // The wall clock jumps an hour ahead, then two hours back, mid-lease.
      setSystemTime(new Date(Date.now() + 3_600_000));
      await settle();
      expect(beat.leaseLeftMs).toBeGreaterThan(1_000);
      setSystemTime(new Date(Date.now() - 7_200_000));
      await settle();
      expect(beat.leaseLeftMs).toBeGreaterThan(1_000);
      const before = beats.length;
      await until(() => beats.length > before);
      expect(lost).toEqual([]);
    } finally {
      setSystemTime();
      await beat.stop();
    }
  });

  test("carries the transcript report as of each beat, and none while there is no mirror", async () => {
    const reports: Array<TranscriptReport | undefined> = [
      undefined,
      { persisted_at: "2026-09-23T00:00:00.000Z", mirror_error: null },
    ];
    let next = 0;
    const { beats, heartbeat: beat } = heartbeat(async () => answer(60_000), {
      transcript: () => reports[Math.min(next++, 1)],
    });
    beat.start();
    await until(() => beats.length > 1);
    await beat.stop();

    expect("transcript" in (beats[0] ?? {})).toBe(false);
    expect(beats[1]?.transcript).toEqual({
      persisted_at: "2026-09-23T00:00:00.000Z",
      mirror_error: null,
    });
  });

  test("declares ownership lost on a fenced-out answer", async () => {
    const { heartbeat: beat, lost } = heartbeat(async () => {
      throw new WorkerGatewayRequestError(
        409,
        "LEASE_EXPIRED",
        "Lease expired; the attempt must stop writing",
        false,
      );
    });
    beat.start();
    await settle();
    await beat.stop();

    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("LEASE_EXPIRED");
  });

  // an operator's execution revocation revokes the session token
  // so the next beat does not even authenticate. That is a stop, never a
  // gateway outage to ride out until the lease lapses.
  test("declares ownership lost when its token is revoked", async () => {
    const { heartbeat: beat, lost } = heartbeat(async () => {
      throw new WorkerGatewayRequestError(
        401,
        "UNAUTHORIZED",
        "Worker token is missing, expired or revoked",
        true,
      );
    });
    beat.start();
    await settle();
    await beat.stop();

    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("UNAUTHORIZED");
  });

  test("rides out an unreachable gateway until the safety margin before the lease's end", async () => {
    let clock = 0;
    const {
      beats,
      heartbeat: beat,
      lost,
    } = heartbeat(
      async () => {
        throw new WorkerGatewayRequestError(0, null, "socket closed", true);
      },
      { remainingMs: 1_000, safetyMarginMs: 300, monotonicNow: () => clock },
    );
    beat.start();
    await timer.advance(10);
    clock = 650;
    await timer.advance(10);
    expect(lost).toEqual([]);
    expect(beats.length).toBeGreaterThan(0);

    // Still 300ms of lease on the database's side: given up all the same.
    clock = 700;
    await settle();
    await beat.stop();

    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("lease given up 300ms before it runs out");
  });

  test("on the default lease clock, rides out a 12s session lock taken as a beat goes out: two 503s, then a renewal", async () => {
    const leaseMs = 30_000;
    const lockTimeoutMs = 2_000;
    const holdMs = 12_000;
    let holdEnd: number | undefined;
    const answers: string[] = [];
    const lost: string[] = [];
    const instance = new Heartbeat({
      gateway: {
        heartbeat: async () => {
          holdEnd ??= timer.now() + holdMs;
          await timer.sleep(
            Math.max(0, Math.min(lockTimeoutMs, holdEnd - timer.now())),
          );
          if (timer.now() < holdEnd) {
            answers.push("503");
            throw new WorkerGatewayRequestError(
              503,
              "BACKEND_UNAVAILABLE",
              "Storage is unavailable, retry later",
              true,
            );
          }
          answers.push("200");
          return answer(leaseMs);
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
      lease: { remainingMs: leaseMs, sentAt: timer.now() },
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
      safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
      onLost: (reason) => lost.push(reason),
    });
    instance.start();
    await timer.advance(30_000);
    await instance.stop();

    expect(lost).toEqual([]);
    expect(answers.at(-1)).toBe("200");
    expect(
      answers.filter((status) => status === "503").length,
    ).toBeGreaterThanOrEqual(2);
  });

  // A database outage as the gateway meets it: beats answered at once while
  // it is up, and 503 after a second's wait while it is down.
  function outage(input: {
    startsAt: number;
    lastsMs: number;
    intervalMs: number;
    /** How much earlier than asked each timer fires, in turn. */
    early?: number[];
  }) {
    const answers: { sentAt: number; at: number; status: number }[] = [];
    const early = input.early ?? [];
    let wakes = 0;
    const lost: { at: number; reason: string }[] = [];
    const instance = new Heartbeat({
      gateway: {
        heartbeat: async () => {
          const sentAt = timer.now();
          const down = (at: number) =>
            at >= input.startsAt && at < input.startsAt + input.lastsMs;
          await timer.sleep(down(sentAt) ? 1_000 : 20);
          if (down(sentAt)) {
            answers.push({ sentAt, at: timer.now(), status: 503 });
            throw new WorkerGatewayRequestError(
              503,
              "BACKEND_UNAVAILABLE",
              "Storage is unavailable, retry later",
              true,
            );
          }
          answers.push({ sentAt, at: timer.now(), status: 200 });
          return answer(30_000);
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: input.intervalMs,
      lease: { remainingMs: 30_000, sentAt: timer.now() },
      monotonicNow: timer.now,
      scheduleTimer: (run, ms) =>
        timer.schedule(run, ms - (early[wakes++ % early.length] ?? 0)),
      safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
      onLost: (reason) => lost.push({ at: timer.now(), reason }),
    });
    return { answers, heartbeat: instance, lost };
  }

  test("on the default lease clock, only an accepted beat moves the lease: it is given up 20s after the last one was sent", async () => {
    const {
      answers,
      heartbeat: beat,
      lost,
    } = outage({
      startsAt: 10_000,
      lastsMs: Number.POSITIVE_INFINITY,
      intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
    });
    beat.start();
    await timer.advance(10_000);
    const accepted = answers.filter((a) => a.status === 200).at(-1)?.sentAt;
    if (accepted === undefined) throw new Error("no beat was accepted");
    const deadline = accepted + 30_000 - WORKER_LEASE_SAFETY_MARGIN_MS;
    expect(beat.leaseLeftMs).toBe(deadline - timer.now());

    // Every beat after that one is refused: none of them moves the lease.
    await timer.advance(deadline - timer.now() - 1);
    expect(answers.filter((a) => a.status === 503).length).toBeGreaterThan(4);
    expect(beat.leaseLeftMs).toBe(1);
    expect(lost).toEqual([]);

    await timer.advance(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]?.at).toBe(deadline);
    expect(lost[0]?.reason).toContain("BACKEND_UNAVAILABLE");
    await beat.stop();
  });

  // The stack's 15s `docker compose stop postgres` keeps it from answering
  // for up to 16.2s; any instant between two beats can be where it starts.
  test("on the default lease clock, a database outage of up to 16.2s keeps the lease wherever in a beat interval it starts, timers firing early or not", async () => {
    await assertProperty(
      fc.asyncProperty(
        fc.integer({ min: 0, max: WORKER_HEARTBEAT_INTERVAL_MS }),
        fc.integer({ min: 0, max: 16_200 }),
        fc.array(fc.integer({ min: 0, max: 500 }), { maxLength: 4 }),
        async (phase, lastsMs, early) => {
          timer = new FakeClock();
          const {
            answers,
            heartbeat: beat,
            lost,
          } = outage({
            startsAt: 10_000 + phase,
            lastsMs,
            intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
            early,
          });
          beat.start();
          await timer.advance(60_000);
          // A beat may still be on its way at the end: its answer lands while
          // the stop waits.
          await stop(beat);

          expect(lost).toEqual([]);
          expect(answers.at(-1)?.status).toBe(200);
          // The gateway is down exactly over the outage, and an outage of two
          // intervals or more meets at least one beat.
          const down = (at: number) =>
            at >= 10_000 + phase && at < 10_000 + phase + lastsMs;
          expect(answers.map(({ status }) => status)).toEqual(
            answers.map(({ sentAt }) => (down(sentAt) ? 503 : 200)),
          );
          if (lastsMs >= 2 * WORKER_HEARTBEAT_INTERVAL_MS) {
            expect(answers.some(({ status }) => status === 503)).toBe(true);
          }
          // While the lease is fresh (before the outage, and once a beat sent
          // after it has landed accepted) the beat after an accepted one waits
          // out the interval, less what an early timer takes off it.
          const back = answers.find(
            ({ sentAt, status }) =>
              status === 200 && sentAt >= 10_000 + phase + lastsMs,
          )?.at;
          const sends = answers
            .map(({ sentAt }) => sentAt)
            .sort((a, b) => a - b);
          for (const { sentAt, status } of answers) {
            const fresh =
              sentAt < 10_000 + phase || (back !== undefined && sentAt >= back);
            const next = sends.find((at) => at > sentAt);
            if (status === 200 && fresh && next !== undefined) {
              expect(next - sentAt).toBeGreaterThanOrEqual(
                WORKER_HEARTBEAT_INTERVAL_MS - Math.max(0, ...early),
              );
            }
          }
        },
      ),
      {
        examples: Array.from(
          { length: 41 },
          (_, step): [number, number, number[]] => [step * 50, 16_200, []],
        ),
      },
    );
  });

  // Runs of beats answered 200 or 503, each after a wait or as the lease
  // runs out; past the plan, every beat is answered 200 at once.
  test("on the default lease clock, the lease is given up the instant no accepted beat has renewed it, and nothing landing then or later revives it", async () => {
    type Run = {
      ok: boolean;
      beats: number;
      lands: { afterMs: number } | { fromEndMs: number };
    };
    const runs = fc.array(
      fc.record({
        ok: fc.boolean(),
        beats: fc.integer({ min: 1, max: 15 }),
        lands: fc.oneof(
          fc.record({ afterMs: fc.integer({ min: 0, max: 3_000 }) }),
          fc.record({ fromEndMs: fc.constantFrom(-1, 0, 1) }),
        ),
      }),
      { minLength: 1, maxLength: 6 },
    );
    const fail = (beats: number, lands: Run["lands"]): Run => ({
      ok: false,
      beats,
      lands,
    });
    const examples: [Run[]][] = [
      [[fail(15, { afterMs: 1_000 })]],
      [[fail(15, { fromEndMs: 0 })]],
      [
        [
          fail(9, { afterMs: 1_000 }),
          { ok: true, beats: 1, lands: { fromEndMs: 0 } },
        ],
      ],
    ];
    await assertProperty(
      fc.asyncProperty(runs, async (plan) => {
        timer = new FakeClock();
        const beats = plan.flatMap((run) => Array<Run>(run.beats).fill(run));
        const landed: { sentAt: number; at: number; ok: boolean }[] = [];
        const lost: number[] = [];
        let sent = 0;
        const instance: Heartbeat = new Heartbeat({
          gateway: {
            heartbeat: async () => {
              const { ok, lands } = beats[sent++] ?? {
                ok: true,
                lands: { afterMs: 20 },
              };
              const sentAt = timer.now();
              await timer.sleep(
                "afterMs" in lands
                  ? lands.afterMs
                  : instance.leaseLeftMs + lands.fromEndMs,
              );
              landed.push({ sentAt, at: timer.now(), ok });
              if (!ok) {
                throw new WorkerGatewayRequestError(
                  503,
                  "BACKEND_UNAVAILABLE",
                  "Storage is unavailable, retry later",
                  true,
                );
              }
              return answer(30_000);
            },
          },
          scope: () => scope,
          attemptState: () => "running",
          intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
          lease: { remainingMs: 30_000, sentAt: timer.now() },
          monotonicNow: timer.now,
          scheduleTimer: timer.schedule,
          safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
          onLost: () => lost.push(timer.now()),
        });
        instance.start();
        await timer.advance(60_000);

        // Only a 200 that lands before the lease's end moves it; the lease is
        // given up at that end, and no answer landing then or later counts.
        let deadline = 30_000;
        let givenUpAt: number | undefined;
        for (const { sentAt, at, ok } of landed) {
          if (at >= deadline - WORKER_LEASE_SAFETY_MARGIN_MS) break;
          if (ok) deadline = Math.max(deadline, sentAt + 30_000);
        }
        if (deadline - WORKER_LEASE_SAFETY_MARGIN_MS <= 60_000) {
          givenUpAt = deadline - WORKER_LEASE_SAFETY_MARGIN_MS;
        }
        expect(lost).toEqual(givenUpAt === undefined ? [] : [givenUpAt]);
        await stop(instance);
      }),
      { examples },
    );
  });

  test("on a 5s interval the same outage loses the lease when it starts late in the interval", async () => {
    const lostAt: number[] = [];
    for (let phase = 0; phase <= 5_000; phase += 250) {
      timer = new FakeClock();
      const { heartbeat: beat, lost } = outage({
        startsAt: 10_000 + phase,
        lastsMs: 16_200,
        intervalMs: 5_000,
      });
      beat.start();
      await timer.advance(60_000);
      await beat.stop();
      if (lost.length > 0) lostAt.push(phase);
    }
    expect(lostAt.length).toBeGreaterThan(0);
  });

  test("on the default lease clock, an outage longer than the 20s budget still gives the lease up", async () => {
    const { heartbeat: beat, lost } = outage({
      startsAt: 10_000,
      lastsMs: 22_000,
      intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
    });
    beat.start();
    await timer.advance(60_000);
    await beat.stop();
    expect(lost).toHaveLength(1);
  });

  test("a lease given up behind refused beats says what the gateway answered", async () => {
    let clock = 0;
    const { heartbeat: beat, lost } = heartbeat(
      async () => {
        throw new WorkerGatewayRequestError(
          503,
          "BACKEND_UNAVAILABLE",
          "Storage is unavailable, retry later",
          true,
        );
      },
      { remainingMs: 1_000, safetyMarginMs: 300, monotonicNow: () => clock },
    );
    beat.start();
    await timer.advance(10);
    clock = 700;
    await settle();
    await beat.stop();

    expect(lost).toHaveLength(1);
    expect(lost[0]).toStartWith("lease given up 300ms before it runs out: ");
    expect(lost[0]).toEndWith(
      " (last refusal: BACKEND_UNAVAILABLE: Storage is unavailable, retry later)",
    );
  });

  test("gives the lease up a safety margin early with a beat still unanswered", async () => {
    const { heartbeat: beat, lost } = heartbeat(() => new Promise(() => {}), {
      remainingMs: 4_000,
      safetyMarginMs: 2_000,
    });
    const started = timer.now();
    beat.start();
    await timer.advance(100);
    expect(lost).toEqual([]);

    await until(() => lost.length > 0, 6_000);

    expect(lost).toHaveLength(1);
    // A timer can fire a hair before its instant, so the beat after the
    // hanging one may be the one to say so.
    expect(lost[0]).toContain("lease given up 2000ms before it runs out");
    // Given up at the margin (~2s), not at the lease's end (4s).
    expect(timer.now() - started).toBeLessThan(4_000);
    await beat.stop();
  });

  test("a margin the lease cannot cover loses the attempt at its first beat, and says why", async () => {
    const {
      beats,
      heartbeat: beat,
      lost,
    } = heartbeat(async () => answer(1_000), {
      remainingMs: 1_000,
      safetyMarginMs: 60_000,
    });
    beat.start();
    await settle();
    await beat.stop();

    expect(beats).toEqual([]);
    expect(lost).toEqual([
      "lease given up 60000ms before it runs out: no beat renewed it in time",
    ]);
  });

  test("a beat left unanswered does not give up a lease an overlapping beat renewed", async () => {
    let calls = 0;
    const { heartbeat: beat, lost } = heartbeat(
      () => {
        calls += 1;
        // The loop's beat hangs; the one asked for meanwhile answers.
        return calls === 1
          ? new Promise(() => {})
          : Promise.resolve(answer(30_000));
      },
      // Frozen: only the race's own timer can end the hanging beat.
      { remainingMs: 200, safetyMarginMs: 100, monotonicNow: () => 0 },
    );
    beat.start();
    await until(() => calls >= 1);
    await beat.beatOnce();
    // Past the hanging beat's 100ms race.
    await timer.advance(250);

    expect(lost).toEqual([]);
    expect(beat.leaseLeftMs).toBe(30_000 - 100);
    await beat.stop();
  });

  test("a beat stuck while the gateway restarts does not hold the lease: the next one renews it", async () => {
    // The first beat went out while the API was down and sits in the
    // network; the API is back for every beat after it.
    let calls = 0;
    const lost: string[] = [];
    const instance = new Heartbeat({
      gateway: {
        heartbeat: () => {
          calls += 1;
          return calls === 1
            ? new Promise(() => {})
            : Promise.resolve(answer(30_000));
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: 400,
      lease: { remainingMs: 1_000, sentAt: timer.now() },
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
      safetyMarginMs: 200,
      onLost: (reason) => lost.push(reason),
    });
    instance.start();
    await until(() => calls >= 2);
    await settle();
    await instance.stop();

    expect(lost).toEqual([]);
    expect(instance.leaseLeftMs).toBeGreaterThan(1_000);
  });

  test("a stuck beat's answer still counts when it lands after the next beat went out", async () => {
    let release: (response: HeartbeatResponse) => void = () => {};
    let calls = 0;
    const { heartbeat: beat, lost } = heartbeat(
      () => {
        calls += 1;
        return calls === 1
          ? new Promise((resolve) => {
              release = resolve;
            })
          : new Promise(() => {});
      },
      { remainingMs: 2_000, safetyMarginMs: 500, monotonicNow: () => 0 },
    );
    beat.start();
    await until(() => calls >= 2);
    release(answer(30_000));
    await settle();
    await stop(beat);

    expect(lost).toEqual([]);
    expect(beat.leaseLeftMs).toBe(30_000 - 500);
  });

  test("a stuck beat that lands revoked loses the attempt; once stopped, nothing does", async () => {
    const revoked = new WorkerGatewayRequestError(
      401,
      "UNAUTHORIZED",
      "Worker token is missing, expired or revoked",
      false,
    );
    const rejects: ((error: Error) => void)[] = [];
    const run = () => {
      const made = heartbeat(
        () =>
          new Promise((_, reject) => {
            rejects.push(reject);
          }),
        { remainingMs: 2_000, safetyMarginMs: 500, monotonicNow: () => 0 },
      );
      made.heartbeat.start();
      return made;
    };

    const live = run();
    await until(() => rejects.length >= 2);
    rejects[0]?.(revoked);
    await settle();
    expect(live.lost).toEqual([
      "UNAUTHORIZED: Worker token is missing, expired or revoked",
    ]);
    await stop(live.heartbeat);

    rejects.length = 0;
    const stopped = run();
    await until(() => rejects.length >= 2);
    await stop(stopped.heartbeat);
    for (const reject of rejects) reject(revoked);
    await settle();
    expect(stopped.lost).toEqual([]);
  });

  test("an answer that comes back after the lease was given up does not revive it", async () => {
    let clock = 0;
    const { heartbeat: beat, lost } = heartbeat(
      async () => {
        // The event loop stalled past the cutoff; the race's timer never got
        // to fire, and the answer grants a whole new lease.
        clock = 950;
        return answer(30_000);
      },
      { remainingMs: 1_000, safetyMarginMs: 100, monotonicNow: () => clock },
    );
    await beat.beatOnce();

    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("had not answered");
    expect(beat.leaseLeftMs).toBe(0);
  });

  test("beats before a lease shorter than the interval runs out", async () => {
    const beats: HeartbeatRequest[] = [];
    const lost: string[] = [];
    const instance = new Heartbeat({
      gateway: {
        heartbeat: async (request) => {
          beats.push(request);
          return answer(60_000);
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: 10_000,
      lease: { remainingMs: 100, sentAt: 0 },
      safetyMarginMs: 50,
      onLost: (reason) => lost.push(reason),
      // Frozen, so a loaded machine's late timers cannot run the lease out.
      monotonicNow: () => 0,
      scheduleTimer: timer.schedule,
    });
    instance.start();
    await timer.advance(150);
    await instance.stop();

    expect(beats.length).toBeGreaterThan(0);
    expect(lost).toEqual([]);
  });

  test("owes a beat asked for while one is in flight", async () => {
    let state: "running" | "draining" = "running";
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const beats: HeartbeatRequest[] = [];
    const options: HeartbeatOptions = {
      gateway: {
        heartbeat: async (request) => {
          beats.push(request);
          if (beats.length === 1) await held;
          return answer(30_000);
        },
      },
      scope: () => scope,
      attemptState: () => state,
      intervalMs: 1,
      lease: { remainingMs: 30_000, sentAt: timer.now() },
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
      safetyMarginMs: 1_000,
      onLost: () => {},
    };
    const beat = new Heartbeat(options);
    beat.start();
    for (let waited = 0; beats.length === 0 && waited < 1_000; waited += 1) {
      await timer.advance(1);
    }
    // Now slow the loop down: only an owed beat can arrive in time.
    options.intervalMs = 60_000;
    state = "draining";
    beat.beatNow();
    release();
    await settle();
    await beat.stop();

    expect(beats.map((request) => request.attempt_state)).toEqual([
      "running",
      "draining",
    ]);
  });

  test("a stop does not drop a beat owed for a mirror error, and says once one landed", async () => {
    let mirrorError: string | null = null;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const beats: HeartbeatRequest[] = [];
    const beat = new Heartbeat({
      gateway: {
        heartbeat: async (request) => {
          beats.push(request);
          if (beats.length === 1) await held;
          return answer(30_000);
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: 60_000,
      lease: { remainingMs: 30_000, sentAt: timer.now() },
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
      safetyMarginMs: 1_000,
      onLost: () => {},
      transcript: () => ({ persisted_at: null, mirror_error: mirrorError }),
    });
    beat.beatNow();
    beat.start();
    for (let waited = 0; beats.length === 0 && waited < 1_000; waited += 1) {
      await timer.advance(1);
    }
    // The beat in flight carries no error; the drain starts before it lands.
    mirrorError = "Transcript mirror dropped a batch";
    beat.beatNow();
    const stopping = beat.stop();
    release();
    await stopping;

    expect(beats.map((request) => request.transcript?.mirror_error)).toEqual([
      null,
      "Transcript mirror dropped a batch",
    ]);
    expect(beat.mirrorErrorRecorded).toBe(true);
  });

  // a 403 says another side owns the session: riding it out would
  // leave two workers on one session.
  test("ends at once on a 403, with no beat after it", async () => {
    const {
      beats,
      heartbeat: beat,
      lost,
    } = heartbeat(async () => {
      throw new WorkerGatewayRequestError(403, "FORBIDDEN", "not yours", false);
    });
    beat.start();
    await settle();
    await beat.stop();

    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("FORBIDDEN");
    expect(beats).toHaveLength(1);
    expect(beat.unconfirmed).toBeUndefined();
  });

  test("stops beating once it has lost ownership", async () => {
    const { beats, heartbeat: beat } = heartbeat(async () => {
      throw new WorkerGatewayRequestError(409, "STALE_EPOCH", "gone", false);
    });
    beat.start();
    await settle();
    const afterLoss = beats.length;
    await settle();
    await beat.stop();

    expect(beats).toHaveLength(afterLoss);
    expect(afterLoss).toBe(1);
  });
});

describe("a beat answered 404", () => {
  // The lease as the control plane grants it and the worker's own margin, on
  // a 5s interval: long enough for the backoff to reach its 4s cap.
  const defaults = {
    intervalMs: 5_000,
    remainingMs: 30_000,
    safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
  };
  const notFound = () =>
    new WorkerGatewayRequestError(
      404,
      "NOT_FOUND",
      "POST /heartbeat failed with NOT_FOUND: Not Found",
      false,
    );

  test("is asked again after 1s, 2s and then every 4s, until the lease is given up", async () => {
    const at: number[] = [];
    const {
      errors,
      heartbeat: beat,
      lost,
      ownership,
    } = heartbeat(async () => {
      at.push(timer.now());
      throw notFound();
    }, defaults);
    beat.start();
    await timer.advance(19_999);

    expect(at).toEqual([5_000, 6_000, 8_000, 12_000, 16_000]);
    expect(lost).toEqual([]);
    expect(ownership).toEqual(["unconfirmed"]);
    const held = beat.unconfirmed;
    expect(held).toBeDefined();

    // 20s in, the lease has its 10s margin left: given up, not asked again.
    await timer.advance(1);
    expect(at).toHaveLength(5);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("lease given up 10000ms before it runs out");
    expect(lost[0]).toContain("beats answered 404 in a row: 5");
    expect(lost[0]).toContain("NOT_FOUND");
    expect((errors[0] as WorkerGatewayRequestError).status).toBe(404);
    // What waited on the answer is refused unsent, as a lost lease.
    const refusal = await held?.catch((caught: unknown) => caught);
    expect(refusal).toMatchObject({ code: "LEASE_EXPIRED", status: 0 });
    expect(await beat.unconfirmed?.catch(() => "still refused")).toBe(
      "still refused",
    );
    await beat.stop();
  });

  test("on the default interval, is asked again after 1s and then every beat interval, until the lease is given up", async () => {
    const at: number[] = [];
    const { heartbeat: beat, lost } = heartbeat(
      async () => {
        at.push(timer.now());
        throw notFound();
      },
      { ...defaults, intervalMs: WORKER_HEARTBEAT_INTERVAL_MS },
    );
    beat.start();
    await timer.advance(19_999);
    expect(at).toEqual([
      2_000, 3_000, 5_000, 7_000, 9_000, 11_000, 13_000, 15_000, 17_000, 19_000,
    ]);
    expect(lost).toEqual([]);

    await timer.advance(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("beats answered 404 in a row: 10");
    await beat.stop();
  });

  // An unconfirmed lease is never asked about less often than a confirmed one.
  test.each([500, 1_000, 2_000, 3_000, 5_000])(
    "on a %ims interval, no wait between beats answered 404 is longer than the interval",
    async (intervalMs) => {
      const at: number[] = [];
      const { heartbeat: beat } = heartbeat(
        async () => {
          at.push(timer.now());
          throw notFound();
        },
        { ...defaults, intervalMs },
      );
      beat.start();
      await timer.advance(19_999);
      await stop(beat);
      const gaps = at.slice(1).map((sent, index) => sent - (at[index] ?? 0));
      expect(gaps.length).toBeGreaterThan(2);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(intervalMs);
    },
  );

  test("goes on at its interval once a beat is accepted", async () => {
    const at: number[] = [];
    const {
      heartbeat: beat,
      lost,
      ownership,
    } = heartbeat(async () => {
      at.push(timer.now());
      if (at.length <= 2) throw notFound();
      return answer(30_000);
    }, defaults);
    beat.start();
    await timer.advance(7_999);
    let confirmed = false;
    void beat.unconfirmed?.then(() => {
      confirmed = true;
    });
    expect(at).toEqual([5_000, 6_000]);
    expect(confirmed).toBe(false);

    await timer.advance(1);
    await settle();
    expect(confirmed).toBe(true);
    expect(beat.unconfirmed).toBeUndefined();
    expect(ownership).toEqual(["unconfirmed", "confirmed after 2"]);

    await timer.advance(5_000);
    expect(at).toEqual([5_000, 6_000, 8_000, 13_000]);
    expect(lost).toEqual([]);
    await beat.stop();
  });

  // The beat a stop still owes goes out after the loop has ended. Answered
  // 404, it must be asked again all the same: the release waits on it.
  test("a 404 to the beat a stop still owed is asked again until it is settled", async () => {
    for (const accepted of [true, false]) {
      timer = new FakeClock();
      const at: number[] = [];
      const { heartbeat: beat, lost } = heartbeat(
        async () => {
          at.push(timer.now());
          if (at.length === 1 || !accepted) throw notFound();
          return answer(30_000);
        },
        { ...defaults, intervalMs: 60_000 },
      );
      beat.start();
      await timer.advance(100);
      beat.beatNow();
      let stopped = false;
      const stopping = beat.stop().then(() => {
        stopped = true;
      });
      await timer.advance(999);
      expect(at).toEqual([100]);
      expect(beat.unconfirmed).toBeDefined();
      expect(stopped).toBe(false);

      await timer.advance(30_000);
      await stopping;
      if (accepted) {
        expect(at).toEqual([100, 1_100]);
        expect(beat.unconfirmed).toBeUndefined();
        expect(lost).toEqual([]);
      } else {
        // The claim's 30s lease, less the 10s margin: given up at 20s.
        expect(at).toEqual([100, 1_100, 3_100, 7_100, 11_100, 15_100, 19_100]);
        expect(lost).toHaveLength(1);
        expect(await beat.unconfirmed?.catch(() => "refused")).toBe("refused");
      }
    }
  });

  test("a 404 to a beat sent before one the gateway has since accepted is not news", async () => {
    let refuseFirst: (error: unknown) => void = () => {};
    const at: number[] = [];
    const {
      heartbeat: beat,
      lost,
      ownership,
    } = heartbeat(async () => {
      at.push(timer.now());
      if (at.length > 1) return answer(30_000);
      return new Promise<never>((_, reject) => {
        refuseFirst = reject;
      });
    }, defaults);
    beat.start();
    // The first beat goes unanswered; the next one is sent over it and accepted.
    await timer.advance(10_050);
    expect(at).toEqual([5_000, 10_000]);

    refuseFirst(notFound());
    await settle();
    expect(beat.unconfirmed).toBeUndefined();
    expect(ownership).toEqual([]);
    expect(lost).toEqual([]);
    await beat.stop();
  });

  // Built without the helper's async wrapper: these orderings turn on the
  // tick an answer lands in.
  function direct(beat: () => Promise<HeartbeatResponse>) {
    const lost: string[] = [];
    const instance = new Heartbeat({
      gateway: { heartbeat: beat },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: defaults.intervalMs,
      lease: { remainingMs: defaults.remainingMs, sentAt: timer.now() },
      safetyMarginMs: defaults.safetyMarginMs,
      onLost: (reason) => lost.push(reason),
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
    });
    return { heartbeat: instance, lost };
  }

  test("a 404 that lands as a stop ends the loop is still asked again", async () => {
    let refuse: (error: unknown) => void = () => {};
    const at: number[] = [];
    const { heartbeat: beat, lost } = direct(() => {
      at.push(timer.now());
      if (at.length > 1) return Promise.resolve(answer(30_000));
      return new Promise<never>((_, reject) => {
        refuse = reject;
      });
    });
    beat.start();
    await timer.advance(100);
    const once = beat.beatOnce();
    let stopped = false;
    const stopping = beat.stop().then(() => {
      stopped = true;
    });
    // In the same tick as the stop: the loop is on its way out.
    refuse(notFound());
    await timer.advance(999);
    expect(beat.unconfirmed).toBeDefined();
    expect(stopped).toBe(false);

    await timer.advance(1);
    await stopping;
    await once;
    expect(at).toEqual([100, 1_100]);
    expect(beat.unconfirmed).toBeUndefined();
    expect(lost).toEqual([]);
  });

  test("an answer accepting a beat sent before the one answered 404 does not confirm the lease", async () => {
    let acceptFirst: (response: HeartbeatResponse) => void = () => {};
    const at: number[] = [];
    const { heartbeat: beat, lost } = direct(() => {
      at.push(timer.now());
      if (at.length === 1) {
        return new Promise<HeartbeatResponse>((resolve) => {
          acceptFirst = resolve;
        });
      }
      return at.length === 2
        ? Promise.reject(notFound())
        : Promise.resolve(answer(30_000));
    });
    beat.start();
    // The first beat goes unanswered; the one sent over it is answered 404.
    await timer.advance(10_050);
    expect(at).toEqual([5_000, 10_000]);
    expect(beat.unconfirmed).toBeDefined();

    acceptFirst(answer(30_000));
    await settle();
    expect(beat.unconfirmed).toBeDefined();

    await timer.advance(950);
    expect(at).toEqual([5_000, 10_000, 11_000]);
    expect(beat.unconfirmed).toBeUndefined();
    expect(lost).toEqual([]);
    await beat.stop();
  });

  test("the beat after a late 404 is due a second after it, whatever the loop was waiting on", async () => {
    // Waiting on another unanswered beat: not sent the moment that wait ends.
    {
      let refuseFirst: (error: unknown) => void = () => {};
      const at: number[] = [];
      const { heartbeat: beat } = direct(() => {
        at.push(timer.now());
        if (at.length === 1) {
          return new Promise<never>((_, reject) => {
            refuseFirst = reject;
          });
        }
        return at.length === 2
          ? new Promise<never>(() => {})
          : Promise.resolve(answer(30_000));
      });
      beat.start();
      await timer.advance(14_900);
      expect(at).toEqual([5_000, 10_000]);
      refuseFirst(notFound());
      await timer.advance(999);
      expect(at).toEqual([5_000, 10_000]);
      await timer.advance(1);
      expect(at).toEqual([5_000, 10_000, 15_900]);
      await beat.stop();
    }
    // Just after that other beat went out: not left until its patience ends.
    {
      timer = new FakeClock();
      let refuseFirst: (error: unknown) => void = () => {};
      const at: number[] = [];
      const { heartbeat: beat } = direct(() => {
        at.push(timer.now());
        if (at.length === 1) {
          return new Promise<never>((_, reject) => {
            refuseFirst = reject;
          });
        }
        return at.length === 2
          ? new Promise<never>(() => {})
          : Promise.resolve(answer(30_000));
      });
      beat.start();
      await timer.advance(10_100);
      expect(at).toEqual([5_000, 10_000]);
      refuseFirst(notFound());
      await timer.advance(999);
      expect(at).toEqual([5_000, 10_000]);
      await timer.advance(1);
      expect(at).toEqual([5_000, 10_000, 11_100]);
      await beat.stop();
    }
    // Waiting out the interval: not left until the interval ends.
    {
      timer = new FakeClock();
      let refuseFirst: (error: unknown) => void = () => {};
      const at: number[] = [];
      const { heartbeat: beat } = direct(() => {
        at.push(timer.now());
        if (at.length > 1) return Promise.resolve(answer(30_000));
        return new Promise<never>((_, reject) => {
          refuseFirst = reject;
        });
      });
      beat.start();
      const once = beat.beatOnce();
      await timer.advance(1_000);
      refuseFirst(notFound());
      await timer.advance(999);
      expect(at).toEqual([0]);
      await timer.advance(1);
      await once;
      expect(at).toEqual([0, 2_000]);
      expect(beat.unconfirmed).toBeUndefined();
      await beat.stop();
    }
  });

  test("a gateway that turns unreachable after a 404 is still asked at the backoff, not in a burst", async () => {
    const at: number[] = [];
    const { heartbeat: beat, lost } = heartbeat(async () => {
      at.push(timer.now());
      if (at.length === 1) throw notFound();
      throw new WorkerGatewayRequestError(
        503,
        "BACKEND_UNAVAILABLE",
        "down",
        true,
      );
    }, defaults);
    beat.start();
    await timer.advance(19_999);
    expect(at).toEqual([5_000, 6_000, 8_000, 12_000, 16_000]);
    expect(beat.unconfirmed).toBeDefined();
    expect(lost).toEqual([]);

    await timer.advance(1);
    expect(at).toHaveLength(5);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("beats answered 404 in a row: 1");
    expect(lost[0]).toContain("BACKEND_UNAVAILABLE");
    await beat.stop();
  });

  test("a stop that is settling an unconfirmed lease takes answers that come after their beat's patience", async () => {
    const at: number[] = [];
    const { heartbeat: beat, lost } = direct(() => {
      at.push(timer.now());
      if (at.length === 1) return Promise.reject(notFound());
      // Slower than the second the loop waits for it.
      return timer.sleep(1_500).then(() => answer(30_000));
    });
    beat.start();
    await timer.advance(5_500);
    let stopped = false;
    const stopping = beat.stop().then(() => {
      stopped = true;
    });
    await timer.advance(1_400);
    expect(at).toEqual([5_000, 5_500]);
    expect(beat.unconfirmed).toBeDefined();

    // The answer to the beat sent at 5.5s lands at 7s, after its patience.
    await timer.advance(100);
    expect(beat.unconfirmed).toBeUndefined();
    await timer.advance(1_000);
    await stopping;
    expect(stopped).toBe(true);
    expect(lost).toEqual([]);
  });

  test("a gateway that stops answering after a 404 is asked at the same backoff", async () => {
    const at: number[] = [];
    const { heartbeat: beat, lost } = direct(() => {
      at.push(timer.now());
      return at.length === 1
        ? Promise.reject(notFound())
        : new Promise<never>(() => {});
    });
    beat.start();
    await timer.advance(19_999);
    expect(at).toEqual([5_000, 6_000, 8_000, 12_000, 16_000]);
    expect(lost).toEqual([]);

    await timer.advance(1);
    expect(at).toHaveLength(5);
    expect(lost).toHaveLength(1);
    await beat.stop();
  });

  test("a stop waits until the lease is confirmed", async () => {
    const at: number[] = [];
    const { heartbeat: beat, lost } = heartbeat(async () => {
      at.push(timer.now());
      if (at.length <= 2) throw notFound();
      return answer(30_000);
    }, defaults);
    beat.start();
    await timer.advance(5_500);
    let stopped = false;
    const stopping = beat.stop().then(() => {
      stopped = true;
    });
    // The stop asks at once; that beat is answered 404 as well.
    await timer.advance(1_000);
    expect(at).toEqual([5_000, 5_500]);
    expect(stopped).toBe(false);

    await timer.advance(1_500);
    await stopping;
    expect(at).toEqual([5_000, 5_500, 7_500]);
    expect(beat.unconfirmed).toBeUndefined();
    expect(lost).toEqual([]);
  });
});

// The lease an api that is leaving gives is 75 s; the usual one is 30 s. The
// worker holds the latest end any answer named and lets go a margin before it.
describe("a long lease from a leaving api", () => {
  const NORMAL_MS = 30_000;
  const LONG_MS = 75_000;

  type Event = "normal" | "long" | "none" | "404" | "late";
  const EVENTS: Event[] = ["normal", "long", "none", "404", "late"];

  function orders(length: number): Event[][] {
    if (length === 0) return [[]];
    return orders(length - 1).flatMap((head) =>
      EVENTS.map((event) => [...head, event]),
    );
  }

  // Beats follow the script one by one, then the gateway stays down. Returns
  // when the worker gave the lease up and the latest end any accepted answer
  // named.
  async function play(script: readonly Event[]) {
    const grants: { sentAt: number; remainingMs: number }[] = [
      { sentAt: 0, remainingMs: NORMAL_MS },
    ];
    const lost: { at: number; reason: string }[] = [];
    let beats = 0;
    const instance = new Heartbeat({
      gateway: {
        heartbeat: async () => {
          const sentAt = timer.now();
          const event = script[beats++];
          if (event === undefined || event === "none") {
            throw new WorkerGatewayRequestError(
              503,
              "BACKEND_UNAVAILABLE",
              "Storage is unavailable, retry later",
              true,
            );
          }
          if (event === "404") {
            throw new WorkerGatewayRequestError(
              404,
              "NOT_FOUND",
              "No such attempt",
              false,
            );
          }
          const remainingMs = event === "long" ? LONG_MS : NORMAL_MS;
          // An answer that comes back after later beats were answered.
          await timer.sleep(event === "late" ? 5_000 : 20);
          grants.push({ sentAt, remainingMs });
          return answer(remainingMs);
        },
      },
      scope: () => scope,
      attemptState: () => "running",
      intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
      lease: { remainingMs: NORMAL_MS, sentAt: 0 },
      monotonicNow: timer.now,
      scheduleTimer: timer.schedule,
      safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
      onLost: (reason) => lost.push({ at: timer.now(), reason }),
    });
    instance.start();
    await timer.advance(110_000);
    await instance.stop();
    return {
      lost,
      latestEnd: Math.max(...grants.map((g) => g.sentAt + g.remainingMs)),
    };
  }

  test("model check: it lets go exactly a margin before the latest end any answer named, never later and never earlier", async () => {
    const scripts = [1, 2, 3, 4, 5].flatMap(orders);
    expect(scripts).toHaveLength(3905);
    for (const script of scripts) {
      timer = new FakeClock();
      const { lost, latestEnd } = await play(script);
      const label = script.join(",");
      expect([label, lost.length]).toEqual([label, 1]);
      expect([label, lost[0]?.at]).toEqual([
        label,
        latestEnd - WORKER_LEASE_SAFETY_MARGIN_MS,
      ]);
      // Given up on its own clock, not told so by a 409.
      expect(lost[0]?.reason).toContain("lease given up");
    }
  }, 120_000);

  test("a long answer carries the turn through 25 s with no gateway, then a usual answer comes", async () => {
    // The first beat goes out at 2 s and is answered with the long lease.
    const outageFrom = 3_000;
    const outageTo = outageFrom + 25_000;
    let first = true;
    const { heartbeat: beat, lost } = heartbeat(
      async () => {
        const now = timer.now();
        if (now >= outageFrom && now < outageTo) {
          throw new WorkerGatewayRequestError(
            0,
            null,
            "connection refused",
            true,
          );
        }
        if (first) {
          first = false;
          return answer(LONG_MS);
        }
        return answer(NORMAL_MS);
      },
      {
        intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
        safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
        // The first beat is sent at 0 s and carries the long lease.
        remainingMs: NORMAL_MS,
      },
    );
    beat.start();
    await timer.advance(outageTo + 10_000);
    expect(lost).toEqual([]);
    expect(beat.leaseLeftMs).toBeGreaterThan(0);
    await beat.stop();
    expect(lost).toEqual([]);
  });

  test("without the long answer the same 25 s gap gives the lease up 20 s after the last accepted beat", async () => {
    const outageFrom = 3_000;
    const outageTo = outageFrom + 25_000;
    const { heartbeat: beat, lost } = heartbeat(
      async () => {
        const now = timer.now();
        if (now >= outageFrom && now < outageTo) {
          throw new WorkerGatewayRequestError(
            0,
            null,
            "connection refused",
            true,
          );
        }
        return answer(NORMAL_MS);
      },
      {
        intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
        safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
        remainingMs: NORMAL_MS,
      },
    );
    beat.start();
    await timer.advance(outageTo + 10_000);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain("lease given up 10000ms before it runs out");
    await beat.stop();
  });

  test("while the gateway cannot be reached, a beat goes out at least every 2 s", async () => {
    const sentAt: number[] = [];
    const { heartbeat: beat, lost } = heartbeat(
      async () => {
        sentAt.push(timer.now());
        throw new WorkerGatewayRequestError(
          0,
          null,
          "connection refused",
          true,
        );
      },
      {
        intervalMs: WORKER_HEARTBEAT_INTERVAL_MS,
        safetyMarginMs: WORKER_LEASE_SAFETY_MARGIN_MS,
        remainingMs: LONG_MS,
      },
    );
    beat.start();
    await timer.advance(40_000);
    expect(lost).toEqual([]);
    expect(sentAt.length).toBeGreaterThan(15);
    expect(sentAt[0]).toBeLessThanOrEqual(WORKER_HEARTBEAT_INTERVAL_MS);
    for (const [n, at] of sentAt.entries()) {
      if (n === 0) continue;
      expect(at - (sentAt[n - 1] ?? 0)).toBeLessThanOrEqual(
        WORKER_HEARTBEAT_INTERVAL_MS,
      );
    }
    await timer.advance(80_000);
    await beat.stop();
  });
});
