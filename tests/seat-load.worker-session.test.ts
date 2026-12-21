import { describe, expect, spyOn, test } from "bun:test";
import {
  bootstrapClaimRequestSchema,
  finalizeRequestSchema,
  heartbeatRequestSchema,
  nextInputRequestSchema,
  pendingControlRequestSchema,
  releaseRequestSchema,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_LEASE_SAFETY_MARGIN_MS,
} from "@werft-ai/contracts";
import { WORKER_TIMEOUTS } from "../apps/worker/src/config.ts";
import {
  CLAIM_RETRY_MS,
  GATEWAY_RETRY_MS,
} from "../apps/worker/src/worker-host-types.ts";
import type { Reply } from "../scripts/seat-load/worker-metrics.ts";
import {
  lognormal,
  type Role,
  runSession,
  SESSION_TIMINGS,
  type SessionCount,
} from "../scripts/seat-load/worker-session.ts";

const FAST = {
  heartbeatMs: 40,
  pollMs: 20,
  claimRetryMs: 10,
  claimTimeoutMs: 300,
  gatewayRetryMs: 5,
  nextInputWaitMs: 20_000,
};

type Call = {
  role: Role;
  path: string;
  token: string;
  body: unknown;
  at: number;
};
const ok = (body: unknown): Reply => ({
  status: 200,
  body: JSON.stringify(body),
});
const busy: Reply = { status: 503, body: "proxy busy" };
const envelope = (status: number, code: string, retryable: boolean): Reply => ({
  status,
  body: JSON.stringify({ error: { code, message: "m", retryable } }),
});
const beat = ok({
  lease_expires_at: new Date().toISOString(),
  lease_remaining_ms: 30_000,
  control_pending: false,
});

type Claim = { session_credential: string } & Record<string, unknown>;

/**
 * A gateway answering each route from its own script (the last answer
 * repeats) a millisecond later, as a socket does, and the session's counts.
 */
function gateway(script: (claim: Claim) => Record<string, Reply[]>) {
  const calls: Call[] = [];
  const counts: Partial<Record<SessionCount, number>> = {};
  const claim: Claim = {
    session_credential: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    attempt_id: crypto.randomUUID(),
    lease_epoch: 1,
    execution_generation: 0,
    auth_revision: 0,
    lease_remaining_ms: 30_000,
  };
  const answers = script(claim);
  const seen = new Map<string, number>();
  let stopped = false;
  const options = {
    executionId: crypto.randomUUID(),
    generation: 0,
    nonce: crypto.randomUUID(),
    send: async (role: Role, path: string, token: string, body: unknown) => {
      calls.push({ role, path, token, body, at: performance.now() });
      await Bun.sleep(1);
      const list = answers[path] ?? [ok({ input: null })];
      const n = seen.get(path) ?? 0;
      seen.set(path, n + 1);
      return list[Math.min(n, list.length - 1)] as Reply;
    },
    stopped: () => stopped,
    draining: () => false,
    stop: () => {
      stopped = true;
    },
    count: (what: SessionCount) => {
      counts[what] = (counts[what] ?? 0) + 1;
    },
    turnMs: () => 150,
    idleMs: 60_000,
    turns: 1,
    defaultLeaseMs: 30_000,
    releaseReason: "test done",
    timings: FAST,
  };
  return { calls, counts, claim, options };
}

/** The calls other than beats, a run of the same call as one. */
const order = (calls: Call[]) =>
  calls
    .map((c) => c.path)
    .filter((path) => path !== "/heartbeat")
    .filter((path, i, all) => path !== all[i - 1]);

describe("runSession speaks the protocol in the real worker's order", () => {
  test("its waits are the real worker's", () => {
    expect(SESSION_TIMINGS).toEqual({
      heartbeatMs: WORKER_HEARTBEAT_INTERVAL_MS,
      pollMs: WORKER_TIMEOUTS.answerPollIntervalMs,
      claimRetryMs: CLAIM_RETRY_MS,
      claimTimeoutMs: WORKER_TIMEOUTS.claimTimeoutMs,
      gatewayRetryMs: GATEWAY_RETRY_MS,
      nextInputWaitMs: WORKER_TIMEOUTS.nextInputWaitMs,
    });
  });

  test("claim again, beat, ask, poll in the turn, finalize again with one key, release", async () => {
    const turnId = crypto.randomUUID();
    const run = gateway((claim) => ({
      "/bootstrap-claim": [busy, ok(claim)],
      "/heartbeat": [beat],
      "/next-input": [
        ok({
          input: {
            turn_id: turnId,
            input_id: "i",
            message: "m",
            delivery_started_at: new Date().toISOString(),
          },
        }),
      ],
      "/finalize": [busy, ok({})],
      "/release": [ok({ released: true })],
    }));
    expect(await runSession(run.options)).toBe("ended");
    expect(order(run.calls)).toEqual([
      "/bootstrap-claim",
      "/next-input",
      "/pending-control",
      "/finalize",
      "/release",
    ]);
    const of = (path: string) => run.calls.filter((c) => c.path === path);
    const claims = of("/bootstrap-claim");
    expect(claims).toHaveLength(2);
    for (const c of claims) {
      expect(c.role).toBe(0);
      expect(c.token).toBe(run.options.nonce);
      expect(bootstrapClaimRequestSchema.parse(c.body)).toEqual({
        execution_id: run.options.executionId,
        execution_generation: 0,
        credential: { kind: "launch_nonce", nonce: run.options.nonce },
      });
    }
    // After the claim every call carries the session credential.
    for (const c of run.calls.slice(2))
      expect(c.token).toBe(run.claim.session_credential);
    const beats = of("/heartbeat");
    expect(beats.length).toBeGreaterThanOrEqual(3);
    for (const c of beats) {
      expect(c.role).toBe(1);
      heartbeatRequestSchema.parse(c.body);
    }
    for (let i = 1; i < beats.length; i += 1)
      expect(
        (beats[i]?.at ?? 0) - (beats[i - 1]?.at ?? 0),
      ).toBeGreaterThanOrEqual(FAST.heartbeatMs - 2);
    expect(nextInputRequestSchema.parse(of("/next-input")[0]?.body)).toEqual(
      expect.objectContaining({ turn_id: null, wait_ms: FAST.nextInputWaitMs }),
    );
    const polls = of("/pending-control");
    expect(polls.length).toBeGreaterThanOrEqual(3);
    for (const c of polls) {
      expect(c.role).toBe(2);
      expect(pendingControlRequestSchema.parse(c.body).turn_id).toBe(turnId);
    }
    for (let i = 1; i < polls.length; i += 1)
      expect(
        (polls[i]?.at ?? 0) - (polls[i - 1]?.at ?? 0),
      ).toBeGreaterThanOrEqual(FAST.pollMs - 2);
    const finals = of("/finalize").map((c) =>
      finalizeRequestSchema.parse(c.body),
    );
    expect(finals).toHaveLength(2);
    expect(finals[0]?.turn_id).toBe(turnId);
    expect(finals[1]?.finalize_key).toBe(finals[0]?.finalize_key as string);
    expect(releaseRequestSchema.parse(of("/release")[0]?.body).reason).toBe(
      "test done",
    );
    expect(run.counts).toMatchObject({
      claims: 1,
      claim_retries: 1,
      finalize_retries: 1,
      turns_finalized: 1,
    });
    expect(run.counts.release_failed).toBeUndefined();
  });

  test("a turn added while the session runs is worked before the release", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [beat],
      "/next-input": [ok({ input: { turn_id: crypto.randomUUID() } })],
      "/finalize": [ok({})],
      "/release": [ok({ released: true })],
    }));
    let turns = 1;
    await runSession({
      ...run.options,
      get turns() {
        return turns;
      },
      finalized: () => {
        turns = 2;
      },
    });
    expect(run.counts.turns_finalized).toBe(2);
  });
});

describe("runSession ends on a failed claim or lost ownership", () => {
  test("a refused claim stops at once, with nothing more sent", async () => {
    const run = gateway(() => ({
      "/bootstrap-claim": [envelope(400, "BAD_REQUEST", false)],
    }));
    expect(await runSession(run.options)).toBe("claim_failed");
    expect(run.calls.map((c) => c.path)).toEqual(["/bootstrap-claim"]);
    expect(run.counts).toEqual({ claim_failed: 1 });
  });

  test("a claim never answered is given up at the claim timeout", async () => {
    const run = gateway(() => ({ "/bootstrap-claim": [busy] }));
    const started = performance.now();
    expect(await runSession(run.options)).toBe("claim_failed");
    expect(performance.now() - started).toBeGreaterThanOrEqual(
      FAST.claimTimeoutMs - 2,
    );
    expect(new Set(run.calls.map((c) => c.path))).toEqual(
      new Set(["/bootstrap-claim"]),
    );
    expect(run.counts.claim_failed).toBe(1);
  });

  test("a beat answered as lost ends the session with no release", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [envelope(409, "STALE_EPOCH", false)],
    }));
    expect(await runSession(run.options)).toBe("lease_lost");
    expect(run.calls.some((c) => c.path === "/release")).toBe(false);
    expect(run.counts.lease_lost).toBe(1);
  });
});

type Options = Parameters<typeof runSession>[0];

/** `options` with `then` run after each answer to `path`. */
const after = (options: Options, path: string, then: () => void): Options => ({
  ...options,
  send: async (role, to, token, body) => {
    const reply = await options.send(role, to, token, body);
    if (to === path) then();
    return reply;
  },
});

const input = () => ok({ input: { turn_id: crypto.randomUUID() } });
const lastInput = ok({ draining: true, input: null });
const released = ok({ released: true });
const lost = envelope(409, "STALE_EPOCH", false);
const refused = envelope(400, "BAD_REQUEST", false);
/** A lease with `ms` left before the worker must give it up. */
const shortLease = (claim: Claim, ms: number) =>
  ok({ ...claim, lease_remaining_ms: WORKER_LEASE_SAFETY_MARGIN_MS + ms });
const callsTo = (calls: Call[], path: string) =>
  calls.filter((c) => c.path === path).length;

describe("runSession while draining", () => {
  test("asks for no more input once a turn ends, and still releases", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [beat],
      "/next-input": [input(), input(), lastInput],
      "/finalize": [ok({})],
      "/release": [released],
    }));
    let draining = false;
    const options = after(
      { ...run.options, turns: 9, draining: () => draining },
      "/finalize",
      () => {
        draining = true;
      },
    );
    expect(await runSession(options)).toBe("ended");
    expect(callsTo(run.calls, "/next-input")).toBe(1);
    expect(callsTo(run.calls, "/release")).toBe(1);
  });

  test("stops retrying a busy next-input, and still releases", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [busy, busy, lastInput],
      "/release": [released],
    }));
    let draining = false;
    const options = after(
      { ...run.options, draining: () => draining },
      "/next-input",
      () => {
        draining = true;
      },
    );
    expect(await runSession(options)).toBe("ended");
    expect(callsTo(run.calls, "/next-input")).toBe(1);
    expect(callsTo(run.calls, "/release")).toBe(1);
  });
});

describe("runSession sends nothing more for a session it lost", () => {
  test("next-input answered as lost", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [lost],
    }));
    expect(await runSession(run.options)).toBe("lease_lost");
    expect(callsTo(run.calls, "/release")).toBe(0);
    expect(run.counts.lease_lost).toBe(1);
  });

  test("a lease that ran out with no beat accepted", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [shortLease(claim, 100)],
      "/heartbeat": [busy],
    }));
    expect(await runSession({ ...run.options, idleMs: 1_000 })).toBe(
      "lease_lost",
    );
    expect(callsTo(run.calls, "/release")).toBe(0);
    expect(run.counts.heartbeat_gap_over_20s).toBe(1);
    expect(run.counts.lease_lost).toBeUndefined();
  });

  test("a claim answer with no lease takes the default one", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok({ ...claim, lease_remaining_ms: undefined })],
      "/heartbeat": [busy],
    }));
    expect(
      await runSession({
        ...run.options,
        idleMs: 1_000,
        defaultLeaseMs: WORKER_LEASE_SAFETY_MARGIN_MS + 100,
      }),
    ).toBe("lease_lost");
  });

  test("lost during a turn: the turn is cut short and not finalized", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [lost],
      "/next-input": [input()],
    }));
    const started = performance.now();
    expect(await runSession({ ...run.options, turnMs: () => 3_000 })).toBe(
      "lease_lost",
    );
    expect(performance.now() - started).toBeLessThan(2_500);
    expect(callsTo(run.calls, "/finalize")).toBe(0);
    expect(callsTo(run.calls, "/release")).toBe(0);
  });

  test("finalize answered as lost", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [beat],
      "/next-input": [input()],
      "/finalize": [lost],
    }));
    expect(await runSession(run.options)).toBe("lease_lost");
    expect(callsTo(run.calls, "/release")).toBe(0);
    expect(run.counts).toMatchObject({ finalize_failed: 1, lease_lost: 1 });
  });
});

describe("runSession on a refused or draining answer", () => {
  test("a refused finalize is not a finalized turn", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [beat],
      "/next-input": [input()],
      "/finalize": [refused],
      "/release": [released],
    }));
    let finalized = 0;
    const end = await runSession({
      ...run.options,
      finalized: () => {
        finalized += 1;
      },
    });
    expect(end).toBe("ended");
    expect(finalized).toBe(0);
    expect(run.counts.finalize_failed).toBe(1);
    expect(run.counts.turns_finalized).toBeUndefined();
    expect(callsTo(run.calls, "/release")).toBe(1);
  });

  test("a refused next-input releases without asking again", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [refused],
      "/release": [released],
    }));
    expect(await runSession(run.options)).toBe("ended");
    expect(callsTo(run.calls, "/next-input")).toBe(1);
    expect(callsTo(run.calls, "/release")).toBe(1);
  });

  test("a busy next-input is asked again, and a draining answer takes no turn", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [
        busy,
        ok({ draining: true, input: { turn_id: crypto.randomUUID() } }),
      ],
      "/finalize": [ok({})],
      "/release": [released],
    }));
    expect(await runSession(run.options)).toBe("ended");
    expect(run.counts.next_input_retries).toBe(1);
    expect(callsTo(run.calls, "/finalize")).toBe(0);
  });

  test("a refused release is counted", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [lastInput],
      "/release": [refused],
    }));
    await runSession(run.options);
    expect(run.counts.release_failed).toBe(1);
  });

  test("a busy release is sent again", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [lastInput],
      "/release": [busy, released],
    }));
    await runSession(run.options);
    expect(callsTo(run.calls, "/release")).toBe(2);
    expect(run.counts.release_retries).toBe(1);
    expect(run.counts.release_failed).toBeUndefined();
  });

  test("a busy release is given up once the lease has run out", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/next-input": [lastInput],
      "/release": [busy, busy, released],
    }));
    let skew = 0;
    const options = after(
      { ...run.options, now: () => performance.now() + skew },
      "/release",
      () => {
        skew = 60_000;
      },
    );
    expect(await runSession(options)).toBe("ended");
    expect(callsTo(run.calls, "/release")).toBe(1);
    expect(run.counts.release_failed).toBe(1);
  });
});

describe("runSession once its worker is stopped", () => {
  test.each(["/bootstrap-claim", "/next-input", "/finalize", "/release"])(
    "a busy %s is not sent again",
    async (path) => {
      const run = gateway((claim) => {
        const script: Record<string, Reply[]> = {
          "/bootstrap-claim": [ok(claim)],
          "/heartbeat": [beat],
          "/next-input": [input()],
          "/finalize": [ok({})],
          "/release": [released],
        };
        script[path] = [busy, busy, ...(script[path] as Reply[])];
        return script;
      });
      await runSession(after(run.options, path, run.options.stop));
      expect(callsTo(run.calls, path)).toBe(1);
    },
  );
});

describe("runSession heartbeats", () => {
  const session = (beats: Reply[]) =>
    gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": beats,
      "/next-input": [input()],
      "/finalize": [ok({})],
      "/release": [released],
    }));

  test("a busy beat is counted and keeps the session, a late accepted one too", async () => {
    const run = session([busy, busy, busy, beat]);
    expect(await runSession({ ...run.options, turnMs: () => 250 })).toBe(
      "ended",
    );
    expect(run.counts).toMatchObject({
      heartbeat_failed: 3,
      heartbeat_late_over_4s: 1,
    });
    expect(callsTo(run.calls, "/release")).toBe(1);
  });

  test("a beat with no answer is counted", async () => {
    const run = session([beat]);
    const end = await runSession({
      ...run.options,
      send: async (role, path, token, body) => {
        if (path === "/heartbeat") throw new Error("cut");
        return run.options.send(role, path, token, body);
      },
    });
    expect(end).toBe("ended");
    expect(run.counts.heartbeat_failed).toBeGreaterThanOrEqual(1);
  });

  test("an accepted beat renews the lease past the claim's", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [shortLease(claim, 150)],
      "/heartbeat": [beat],
      "/next-input": [input()],
      "/finalize": [ok({})],
      "/release": [released],
    }));
    expect(await runSession({ ...run.options, turnMs: () => 400 })).toBe(
      "ended",
    );
    expect(run.counts.heartbeat_gap_over_20s).toBeUndefined();
  });

  test("a poll with no answer does not end the turn", async () => {
    const run = session([beat]);
    const end = await runSession({
      ...run.options,
      send: async (role, path, token, body) => {
        if (path === "/pending-control") throw new Error("cut");
        return run.options.send(role, path, token, body);
      },
    });
    expect(end).toBe("ended");
    expect(run.counts.turns_finalized).toBe(1);
  });
});

describe("runSession tells its caller", () => {
  test("claimed, then done after the last turn", async () => {
    const run = gateway((claim) => ({
      "/bootstrap-claim": [ok(claim)],
      "/heartbeat": [beat],
      "/next-input": [input()],
      "/finalize": [ok({})],
      "/release": [released],
    }));
    const told: string[] = [];
    await runSession({
      ...run.options,
      claimed: () => told.push("claimed"),
      done: () => told.push("done"),
    });
    expect(told).toEqual(["claimed", "done"]);
  });

  test("a failed claim stops the worker", async () => {
    const run = gateway(() => ({ "/bootstrap-claim": [refused] }));
    await runSession(run.options);
    expect(run.options.stopped()).toBe(true);
  });
});

test("a turn length is at most ten times the median", () => {
  const random = spyOn(Math, "random")
    .mockReturnValueOnce(1 - 1e-12)
    .mockReturnValueOnce(0);
  expect(lognormal(30, 0.6)).toBe(300);
  random.mockRestore();
});
