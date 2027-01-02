/**
 * One fake worker's hold on one session, in the order the real worker speaks
 * the protocol (apps/worker/src/worker-host.ts): bootstrap claim, a
 * heartbeat every 2 s for as long as it holds the session, next-input long
 * polls, a pending-control poll every second while a turn runs, finalize,
 * release. No engine, events or checkpoint: every turn ends completed with
 * none. fake-workers.ts runs it in its worker processes, pod-worker.ts in a
 * Pod of its own, so both measure the same worker.
 *
 * The caller sends (through its own connections), counts and stops; this
 * decides what is sent, when, and what an answer means.
 */
import type {
  BootstrapClaimRequest,
  FinalizeRequest,
  HeartbeatRequest,
  NextInputRequest,
  PendingControlRequest,
  ReleaseRequest,
  WorkerScope,
} from "@werft-ai/contracts";
import {
  type LaunchProof,
  launchBearer,
  launchCredential,
} from "../../apps/worker/src/launch-proof.ts";
import {
  beatWhileLeased,
  LeaseClock,
  type Reply,
  replyKind,
  sendUntilSettled,
} from "./worker-metrics.ts";

/**
 * The real worker's waits: the heartbeat interval, the answer poll, its
 * claim retry and timeout, its gateway retry, the next-input long poll
 * (apps/worker/src/config.ts WORKER_TIMEOUTS, worker-host.ts).
 */
export const SESSION_TIMINGS = {
  heartbeatMs: 2_000,
  pollMs: 1_000,
  claimRetryMs: 1_000,
  claimTimeoutMs: 60_000,
  gatewayRetryMs: 500,
  nextInputWaitMs: 20_000,
};

/** What the session counts; fake-workers.ts's counters of the same names. */
export type SessionCount =
  | "claims"
  | "claim_failed"
  | "claim_retries"
  | "heartbeat_failed"
  | "heartbeat_late_over_4s"
  | "heartbeat_gap_over_20s"
  | "lease_lost"
  | "next_input_retries"
  | "turns_finalized"
  | "finalize_failed"
  | "finalize_retries"
  | "release_failed"
  | "release_retries"
  | "workers_exited_idle";

/** Link roles: claim and next-input, the heartbeat, the poll. */
export type Role = 0 | 1 | 2;

export type SessionOptions = {
  executionId: string;
  generation: number;
  proof: LaunchProof;
  /** Sends one call to `/internal/worker<path>`; throws when nothing answered. */
  send(role: Role, path: string, token: string, body: unknown): Promise<Reply>;
  /** This worker stopped: nothing more is sent. */
  stopped(): boolean;
  /** Asked to wind down: no more input is asked for, the release still goes. */
  draining(): boolean;
  stop(): void;
  count(what: SessionCount): void;
  /** How long the next turn runs, in ms. */
  turnMs(): number;
  idleMs: number;
  /** Turns until the session is done with; Infinity to wait for input. */
  turns: number;
  /** The lease a claim answer without one is taken to grant. */
  defaultLeaseMs: number;
  releaseReason: string;
  claimed?(): void;
  finalized?(): void;
  done?(): void;
  timings?: typeof SESSION_TIMINGS;
  now?(): number;
};

export type SessionEnd = "claim_failed" | "lease_lost" | "ended";

/** A turn length about `median`, at most ten times it. */
export const lognormal = (median: number, sigma: number) => {
  const u = 1 - Math.random();
  const v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return Math.min(median * Math.exp(sigma * z), median * 10);
};

export function claimRequest(options: {
  executionId: string;
  generation: number;
  proof: LaunchProof;
}): BootstrapClaimRequest {
  return {
    execution_id: options.executionId,
    execution_generation: options.generation,
    credential: launchCredential(options.proof),
  };
}

export async function runSession(options: SessionOptions): Promise<SessionEnd> {
  const t = options.timings ?? SESSION_TIMINGS;
  const now = options.now ?? (() => performance.now());
  const { stopped, draining, count, send } = options;
  // Ownership is gone (refused as lost, or the lease given up): nothing
  // more is sent, not even the release.
  let lost = false;
  const loseOwnership = (gaveUp: boolean) => {
    if (lost || stopped()) return;
    lost = true;
    count(gaveUp ? "heartbeat_gap_over_20s" : "lease_lost");
    options.stop();
  };

  // worker-host.ts `claim`: a retryable failure is sent again a second
  // later until the claim timeout, then the worker leaves.
  const claimBy = now() + t.claimTimeoutMs;
  let claimSentAt = 0;
  const bearer = launchBearer(options.proof);
  const claim = await sendUntilSettled(
    () => {
      claimSentAt = now();
      return send(
        0,
        "/bootstrap-claim",
        typeof bearer === "string" ? bearer : bearer(),
        claimRequest(options),
      );
    },
    {
      intervalMs: t.claimRetryMs,
      giveUp: () => stopped() || now() >= claimBy,
      onRetry: () => count("claim_retries"),
    },
  );
  if (claim.kind !== "ok") {
    count("claim_failed");
    options.stop();
    return "claim_failed";
  }
  const claimed: Record<string, unknown> = JSON.parse(claim.reply.body);
  const lease = new LeaseClock(
    claimSentAt,
    Number(claimed.lease_remaining_ms ?? options.defaultLeaseMs),
  );
  count("claims");
  options.claimed?.();
  const token = String(claimed.session_credential);
  const scope: WorkerScope = {
    session_id: String(claimed.session_id),
    turn_id: null,
    attempt_id: String(claimed.attempt_id),
    lease_epoch: Number(claimed.lease_epoch),
    execution_generation: Number(claimed.execution_generation),
    auth_revision: Number(claimed.auth_revision),
  };
  let lastBeat = now();
  // apps/worker/src/heartbeat.ts: the lease runs from when the accepted
  // beat went out, and is given up the safety margin before it ends,
  // whether or not a beat is still waiting for its answer.
  const beats = beatWhileLeased({
    intervalMs: t.heartbeatMs,
    leaseLeft: () => lease.left(now()),
    stopped,
    beat: () => {
      const sentAt = now();
      const body: HeartbeatRequest = { ...scope, attempt_state: "running" };
      return send(1, "/heartbeat", token, body).then(
        (reply) => {
          if (stopped()) return;
          if (reply.status !== 200) {
            count("heartbeat_failed");
            if (replyKind(reply) === "lost") loseOwnership(false);
            return;
          }
          lease.renew(
            sentAt,
            Number(JSON.parse(reply.body).lease_remaining_ms),
          );
          const at = now();
          if (at - lastBeat > 2 * t.heartbeatMs)
            count("heartbeat_late_over_4s");
          lastBeat = at;
        },
        () => {
          if (!stopped()) count("heartbeat_failed");
        },
      );
    },
  }).then((ended) => {
    if (ended === "gave_up") loseOwnership(true);
  });
  let turnsDone = 0;
  let idleSince = now();
  while (!stopped() && !draining()) {
    // worker-host.ts next-input poll: `withRetry` every half second.
    const nextInput: NextInputRequest = {
      ...scope,
      turn_id: null,
      wait_ms: t.nextInputWaitMs,
    };
    const asked = await sendUntilSettled(
      () => send(0, "/next-input", token, nextInput),
      {
        intervalMs: t.gatewayRetryMs,
        giveUp: () => stopped() || draining(),
        onRetry: () => count("next_input_retries"),
      },
    );
    if (asked.kind === "lost") loseOwnership(false);
    if (asked.kind !== "ok") break;
    const next: Record<string, unknown> = JSON.parse(asked.reply.body);
    if (next.draining === true) break;
    const input = next.input as { turn_id: string } | null;
    if (input === null) {
      if (now() - idleSince > options.idleMs) {
        count("workers_exited_idle");
        break;
      }
      continue;
    }
    const turnScope = { ...scope, turn_id: input.turn_id };
    let turning = true;
    const polls = (async () => {
      while (!stopped() && turning) {
        await Bun.sleep(t.pollMs);
        if (stopped() || !turning) break;
        const body: PendingControlRequest = { ...turnScope, answers_after: 0 };
        await send(2, "/pending-control", token, body).catch(() => undefined);
      }
    })();
    const turnEnds = now() + options.turnMs();
    while (!stopped() && now() < turnEnds)
      await Bun.sleep(Math.min(250, t.pollMs));
    turning = false;
    await polls;
    if (stopped()) break;
    // worker-host.ts finalize: `withRetry` every half second with the same
    // key until ownership is lost or the worker abandons the turn.
    const finalize: FinalizeRequest = {
      ...turnScope,
      finalize_key: `${scope.attempt_id}:${input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: { text: "done" },
        usage: null,
      },
      checkpoint: null,
    };
    const finalized = await sendUntilSettled(
      () => send(0, "/finalize", token, finalize),
      {
        intervalMs: t.gatewayRetryMs,
        giveUp: stopped,
        onRetry: () => count("finalize_retries"),
      },
    );
    if (finalized.kind !== "ok") {
      count("finalize_failed");
      if (finalized.kind === "lost") loseOwnership(false);
      break;
    }
    count("turns_finalized");
    idleSince = now();
    turnsDone += 1;
    options.finalized?.();
    // The session is done with: its worker gives the slot back now rather
    // than idling until the scheduler asks for it.
    if (turnsDone >= options.turns) {
      options.done?.();
      break;
    }
  }
  // The real worker sends its release once, within its stop grace
  // (worker-host.ts `release`); here it is sent again half a second apart
  // until the lease runs out, so a slot is not left to lease expiry
  // because of one refused answer.
  if (!stopped() && !lost) {
    const release: ReleaseRequest = { ...scope, reason: options.releaseReason };
    const released = await sendUntilSettled(
      () => send(0, "/release", token, release),
      {
        intervalMs: t.gatewayRetryMs,
        giveUp: () => stopped() || lease.left(now()) <= 0,
        onRetry: () => count("release_retries"),
      },
    );
    if (released.kind !== "ok") count("release_failed");
  }
  options.stop();
  await beats;
  return lost ? "lease_lost" : "ended";
}
