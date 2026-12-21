import { describe, expect, test } from "bun:test";
import {
  bootstrapClaimRequestSchema,
  finalizeRequestSchema,
  heartbeatRequestSchema,
  nextInputRequestSchema,
  pendingControlRequestSchema,
  releaseRequestSchema,
  WORKER_HEARTBEAT_INTERVAL_MS,
} from "@werft-ai/contracts";
import { WORKER_TIMEOUTS } from "../apps/worker/src/config.ts";
import {
  CLAIM_RETRY_MS,
  GATEWAY_RETRY_MS,
} from "../apps/worker/src/worker-host-types.ts";
import type { Reply } from "../scripts/seat-load/worker-metrics.ts";
import {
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
