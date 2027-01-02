import type { ParkDeclinedRequest } from "@werft-ai/contracts";
import type { AgentRun, ParkReadiness } from "@werft-ai/runtime-core";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import type { PendingRequestRegistry } from "./pending-requests.ts";

/**
 * The most a park keeps of what its turn waited on: it rides in the
 * manifest, whose own limit is far above it.
 */
export const PARKED_STATE_MAX_BYTES = 1024 * 1024;
export const NOTHING_WAITING =
  "The turn is no longer waiting on a person alone";
const REFUSED_CALL_WAITING =
  "A call auto mode refused waits on a person, which a park cannot keep";

// A park blocked by something that passes (a tool still running) is asked
// again a minute later, this many times; then the turn waits live.
const PARK_NOT_NOW_MAX = 5;

/** `background`: only tasks left in the background are in the way. */
type Blocked = { lasting: boolean; reason: string; background?: true };

/**
 * Whether the run can be cut where it stands and leave a checkpoint. A run
 * without `parkable` cannot; one whose transcript mirror failed can leave
 * none.
 */
export function parkReadinessOf(
  run: AgentRun,
  mirrorError?: string,
): ParkReadiness {
  if (mirrorError !== undefined) {
    return { ok: false, reason: "checkpoint_unavailable", detail: mirrorError };
  }
  return run.parkable?.() ?? { ok: false, reason: "not_supported" };
}

/**
 * Why the turn cannot be parked at this instant, judged in one step with
 * nothing awaited, so the cut that follows it finds the same. `lasting`
 * says waiting will not change it.
 */
export function parkBlockedNow(input: {
  run: AgentRun;
  turn: {
    closed: boolean;
    interrupting: boolean;
    askingForStop?: boolean;
    timedOut: boolean;
    sent: boolean;
  };
  pending: PendingRequestRegistry | undefined;
  mirrorError: string | undefined;
}): Blocked | undefined {
  const { pending, turn } = input;
  if (input.mirrorError !== undefined) {
    return { lasting: true, reason: input.mirrorError };
  }
  if (
    turn.closed ||
    turn.interrupting ||
    turn.askingForStop === true ||
    turn.timedOut ||
    !turn.sent ||
    pending === undefined ||
    pending.outstanding === 0
  ) {
    return { lasting: true, reason: NOTHING_WAITING };
  }
  if (pending.holdsRefusedCall) {
    return { lasting: true, reason: REFUSED_CALL_WAITING };
  }
  const readiness = parkReadinessOf(input.run);
  if (!readiness.ok) {
    return readiness.reason === "checkpoint_unavailable"
      ? { lasting: true, reason: readiness.detail }
      : {
          lasting: readiness.reason === "not_supported",
          reason: `The runtime cannot park now (${readiness.reason})`,
          ...("background" in readiness && { background: true }),
        };
  }
  if (!pending.parkReady) {
    return {
      lasting: false,
      reason: "A request or its outcome has not reached the gateway yet",
    };
  }
  const bytes = Buffer.byteLength(JSON.stringify(pending.peekParked()));
  if (bytes > PARKED_STATE_MAX_BYTES) {
    return {
      lasting: true,
      reason: `What the turn waits on is ${bytes} bytes, over the ${PARKED_STATE_MAX_BYTES} a park keeps`,
    };
  }
  return undefined;
}

/** parkBlockedNow, then what the checkpoint port knows about the transcript. */
export async function parkBlocker(
  run: AgentRun,
  blockedNow: () => Blocked | undefined,
  checkpoints: Pick<WorkerCheckpointPort, "parkBlocked">,
): Promise<Blocked | undefined> {
  const now = blockedNow();
  if (now !== undefined) return now;
  const readiness = parkReadinessOf(run);
  if (!readiness.ok) return undefined;
  // A parked finalize needs its checkpoint, which this run would not take.
  const { effective } = await run.ready();
  if (!effective.checkpoint) {
    return { lasting: true, reason: "The run takes no checkpoints" };
  }
  const reason = await checkpoints.parkBlocked?.(readiness.resume);
  // The turn may have ended while this looked.
  return reason === undefined ? blockedNow() : { lasting: true, reason };
}

export function parkDeclineReason(
  blocked: Blocked,
  turn: { parkNotNow?: number },
  takesTimedPark: boolean | undefined,
): ParkDeclinedRequest["reason"] {
  if (blocked.reason === NOTHING_WAITING) return "answer_applied";
  const asked = turn.parkNotNow ?? 0;
  if (!blocked.lasting && takesTimedPark === true && asked < PARK_NOT_NOW_MAX) {
    turn.parkNotNow = asked + 1;
    return "not_now";
  }
  return "checkpoint_unavailable";
}

/**
 * A pause does not wait for a person: a turn that waits only on one, now or
 * later while the pause stands, is cut there and parked, and the release
 * commits the pause. An answer given before the cut is applied first, and a
 * turn that works on, or could leave no checkpoint, is waited for as before.
 * Background tasks are not: they are stopped, as the pause stops them anyway.
 */
export async function parkForPause<Turn extends { turnId: string }>(host: {
  controlId: string;
  stands(): boolean;
  /** Whether the last answered poll still carried the pause. */
  polled(): boolean;
  at(): {
    run: AgentRun | undefined;
    turn: Turn | undefined;
    pending: PendingRequestRegistry | undefined;
  };
  requestTimeoutMs: number;
  blocker(run: AgentRun, turn: Turn): Promise<Blocked | undefined>;
  blockedNow(run: AgentRun, turn: Turn): Blocked | undefined;
  cut(run: AgentRun, turn: Turn): void;
  stopBackground(run: AgentRun): Promise<void>;
  rest(): Promise<unknown>;
  logger: { warn(event: string, fields: Record<string, unknown>): void };
}): Promise<void> {
  let unavailable: string | undefined;
  while (host.stands()) {
    const { run, turn, pending } = host.at();
    if (run !== undefined && turn !== undefined && pending?.outstanding) {
      await pending.refresh(host.requestTimeoutMs);
      const blocked =
        (await host.blocker(run, turn)) ?? host.blockedNow(run, turn);
      // A resume took the pause back: the turn goes on waiting.
      if (!host.stands() || host.at().turn !== turn) continue;
      if (blocked === undefined && host.polled()) {
        host.cut(run, turn);
        return;
      }
      if (blocked?.background && host.polled()) await host.stopBackground(run);
      if (
        blocked?.lasting &&
        blocked.reason !== NOTHING_WAITING &&
        blocked.reason !== unavailable
      ) {
        unavailable = blocked.reason;
        host.logger.warn("worker.park.unavailable", {
          control_id: host.controlId,
          turn_id: turn.turnId,
          reason: blocked.reason,
        });
      }
    }
    await host.rest();
  }
}
