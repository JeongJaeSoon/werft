import type { Werft } from "./client.ts";
import { AbortedError, APIError, TurnBlockedError } from "./core/errors.ts";
import { isTransient, type RequestOptions } from "./core/request.ts";
import type {
  PushRequest,
  PushRequestId,
  Receipt,
  ReceiptId,
  SessionEvent,
  SessionId,
  Turn,
  TurnId,
} from "./types.ts";

/**
 * Read the caller's workspace rights, the session's available actions and
 * queue state, and the usage ledger's limits and cost. Each source is read
 * once. These observations may change between calls. Every command still
 * checks the caller against its target and reserves capacity separately.
 *
 * Rejects if any read fails, including when the session is hidden.
 */
export async function readSessionAccess(
  client: Werft,
  id: SessionId,
  options?: RequestOptions,
) {
  const [me, session, usage] = await Promise.all([
    client.auth.me(options),
    client.sessions.get(id, options),
    client.sessions.usage(id, options),
  ]);
  return {
    session_id: id,
    permissions: me.permissions,
    scopes: me.scopes,
    features: {
      start_fresh_available: session.start_fresh_available,
      egress_accesses_readable: session.egress_accesses_readable,
      egress_denials_readable: session.egress_denials_readable,
    },
    availability: {
      revision: session.revision,
      status: session.status,
      admission_state: session.admission_state,
      emergency_stopped: session.emergency_stopped,
      wait_reason: session.wait_reason,
      wait_position: session.wait_position,
      waiting_since: session.waiting_since,
    },
    usage,
  };
}

const TERMINAL_TURN = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "outcome_unknown",
]);
// Nothing ends a turn in these until someone acts; pausing, resuming,
// stopping and closing pass on their own.
const BLOCKED_ADMISSION = new Set([
  "paused",
  "stopped",
  "recovery_required",
  "closed",
]);
const OPEN_PUSH = new Set(["requested", "approved", "pushing"]);

const ended = (turn: Turn) =>
  TERMINAL_TURN.has(turn.status) || turn.ended_at !== null;

function aborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AbortedError(signal.reason);
}

const optionsOf = (signal: AbortSignal | undefined) =>
  signal ? { signal } : {};

export interface WaitForTurnOptions {
  /** The only deadline: use AbortSignal.timeout(ms). */
  signal?: AbortSignal;
  /** Default 2_000. */
  pollIntervalMs?: number;
  /**
   * Opt-in: wake on events as well as on the timer, and see them. Costs one
   * of the owner's open streams and, without lastEventId, a replay of the
   * whole session. A failed stream falls back to polling.
   */
  events?: { lastEventId?: string; onEvent?(event: SessionEvent): void };
}

/** A wait that the timer, an event or the signal ends, whichever comes first. */
function waker(signal: AbortSignal | undefined) {
  let pending = false;
  let holdMs = 0;
  let wakeNow: (() => void) | undefined;
  return {
    wake() {
      if (wakeNow) wakeNow();
      else pending = true;
    },
    /** The server's Retry-After: the next nap lasts at least this, and no event cuts it short. */
    holdOff(ms: number) {
      holdMs = Math.max(holdMs, ms);
    },
    nap(ms: number): Promise<void> {
      const hold = holdMs;
      holdMs = 0;
      if (signal?.aborted || (pending && hold === 0)) {
        pending = false;
        return Promise.resolve();
      }
      pending = false;
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          wakeNow = undefined;
          resolve();
        };
        const timer = setTimeout(done, Math.max(ms, hold));
        signal?.addEventListener("abort", done, { once: true });
        if (hold === 0) wakeNow = done;
      });
    },
  };
}

/** Retryable failures wait for the next poll; any other ends the wait. */
async function orNull<T>(
  read: Promise<T>,
  timer: ReturnType<typeof waker>,
): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (!isTransient(error)) throw error;
    if (error instanceof APIError && error.retryAfterMs !== undefined)
      timer.holdOff(error.retryAfterMs);
    return null;
  }
}

/**
 * Resolves with the turn once GET turn shows it ended; a `failed` turn is
 * data, not an error. One loop reads the turn and checks the session is not
 * stuck, then sleeps. A turn that waits on a permission request or question
 * ends only after a person answers it in the web console or Slack.
 */
export async function waitForTurn(
  client: Werft,
  sessionId: SessionId,
  turnId: TurnId,
  options: WaitForTurnOptions = {},
): Promise<Turn> {
  const { signal } = options;
  const interval = options.pollIntervalMs ?? 2_000;
  const timer = waker(signal);
  const streamStop = new AbortController();
  if (options.events) {
    const stream = client.sessions.events.stream(sessionId, {
      signal: signal
        ? AbortSignal.any([signal, streamStop.signal])
        : streamStop.signal,
      ...(options.events.lastEventId
        ? { lastEventId: options.events.lastEventId }
        : {}),
    });
    const onEvent = options.events.onEvent;
    void (async () => {
      try {
        for await (const event of stream) {
          onEvent?.(event);
          timer.wake();
        }
      } catch {
        // Polling carries on without the stream.
      }
    })();
  }

  try {
    for (;;) {
      aborted(signal);
      const turn = await orNull(
        client.sessions.turns.get(sessionId, turnId, optionsOf(signal)),
        timer,
      );
      if (turn && ended(turn)) return turn;

      const session = await orNull(
        client.sessions.get(sessionId, optionsOf(signal)),
        timer,
      );
      if (turn && session && BLOCKED_ADMISSION.has(session.admission_state)) {
        // The turn may have ended between the two reads, and the session
        // with it: a close or a stop ends the session right after its turn.
        const again = await orNull(
          client.sessions.turns.get(sessionId, turnId, optionsOf(signal)),
          timer,
        );
        if (again && ended(again)) return again;
        if (again) throw new TurnBlockedError(session.admission_state);
      }
      await timer.nap(interval);
    }
  } finally {
    streamStop.abort();
  }
}

/** Polls the receipt until it leaves `accepted`. */
export async function waitForReceipt(
  client: Werft,
  receiptId: ReceiptId,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<Receipt> {
  const { signal } = options;
  const timer = waker(signal);
  for (;;) {
    aborted(signal);
    const receipt = await orNull(
      client.receipts.get(receiptId, optionsOf(signal)),
      timer,
    );
    if (receipt && receipt.status !== "accepted") return receipt;
    await timer.nap(options.pollIntervalMs ?? 1_000);
  }
}

/** Polls until the push request is pushed, failed or rejected. */
export async function waitForPushRequest(
  client: Werft,
  sessionId: SessionId,
  pushRequestId: PushRequestId,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<PushRequest> {
  const { signal } = options;
  const timer = waker(signal);
  for (;;) {
    aborted(signal);
    const push = await orNull(
      client.sessions.pushRequests.get(
        sessionId,
        pushRequestId,
        optionsOf(signal),
      ),
      timer,
    );
    if (push && !OPEN_PUSH.has(push.state)) return push;
    await timer.nap(options.pollIntervalMs ?? 2_000);
  }
}
