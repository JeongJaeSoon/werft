import {
  INSTALLATION_CONFIG,
  lastEventIdHeadersSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { createLogger, type StructuredLogger } from "@werft-ai/observability";
import type { Caller, EventPage, SessionService } from "@werft-ai/platform";
import { streamSSE } from "hono/streaming";
import { ApiHttpError, type ApiRouter, apiRoute } from "../../app.ts";
import type { SessionEventWakeup } from "../../session-notifier.ts";
import { mapped, requireParams } from "../errors.ts";

// SSE keepalive every 15 s, and a revoked key ends the stream within the same
// window: a credential check is re-run every half interval and a stream never
// outlives its last successful check by more than one. It is also the longest
// an event waits whose notice never came: every keepalive reads again.
export const SSE_KEEPALIVE_MS = 15_000;
// Per-connection replay page: at most this many rows and, past the first
// row, at most the installation's `event_replay_batch_bytes` of payload. A
// page is read and written while its stream holds a place among
// SSE_CONCURRENT_REPLAYS, and dropped before the place is given back, so
// replay memory stays within SSE_CONCURRENT_REPLAYS pages however many
// streams are open. A stream past its place waits for one; none is refused.
const SSE_REPLAY_BATCH = 100;
const SSE_CONCURRENT_REPLAYS = 32;
// As long as the settings source waits before it reads them again.
const SETTINGS_RETRY_AFTER_SEC = 30;

// A person keeps this many streams awake. Opening one more puts to rest the
// one that sent its last event longest ago, the way a browser lets its least
// recently used tabs sleep: it gets a `: rested` comment and ends, and the
// console opens it again from its last event once the tab is seen.
const AWAKE_STREAMS_PER_PERSON = 8;

export interface EventStreamOptions {
  wakeup: SessionEventWakeup;
  keepaliveMs?: number;
  batchSize?: number;
  /**
   * The installation's replay page bytes, read when a stream opens: one
   * that cannot read it is answered 503, to be opened again. Absent, the
   * key's default.
   */
  replayBatchBytes?: () => Promise<number>;
  concurrentReplays?: number;
  /** Removed stream settings still set: each named, never its value. */
  noLongerRead?: readonly string[];
  logger?: Pick<StructuredLogger, "info" | "warn">;
  /**
   * Aborted when the process starts shutting down: every open stream ends
   * then, so the drain does not wait on streams that never finish, and the
   * client resumes on the next process with Last-Event-ID.
   */
  stopWaiting?: AbortSignal;
}

export interface EventStreamHandle {
  activeStreams(): number;
}

function sleep(ms: number, signal: AbortSignal): Promise<"tick" | "aborted"> {
  if (signal.aborted) return Promise.resolve("aborted");
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve("tick");
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve("aborted");
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Whose streams these are: a person's, whether signed in or through a key
// they made. `ownerId` would be the whole workspace for a signed-in person.
// An agent's key has no person behind it and counts on its own.
export function personOf(caller: Caller): string {
  const userId = caller.actor?.agentId ? null : (caller.actor?.userId ?? null);
  return userId === null
    ? `key:${caller.actor?.principal.id ?? caller.ownerId}`
    : `user:${userId}`;
}

/**
 * First come, first served places. `take` resolves with the way to give the
 * place back (safe to call twice), or with null when `signal` aborted while
 * it waited.
 */
function placesInLine(width: number) {
  let free = width;
  const waiting: Array<() => void> = [];
  const giveBack = () => {
    const next = waiting.shift();
    if (next) next();
    else free += 1;
  };
  const once = () => {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      giveBack();
    };
  };
  return {
    take(signal?: AbortSignal): Promise<(() => void) | null> {
      if (signal?.aborted) return Promise.resolve(null);
      if (free > 0) {
        free -= 1;
        return Promise.resolve(once());
      }
      return new Promise((resolve) => {
        const turn = () => {
          signal?.removeEventListener("abort", leave);
          resolve(once());
        };
        const leave = () => {
          const at = waiting.indexOf(turn);
          if (at !== -1) waiting.splice(at, 1);
          resolve(null);
        };
        waiting.push(turn);
        signal?.addEventListener("abort", leave, { once: true });
      });
    },
  };
}

function requireLastEventId(
  headerValue: string | undefined,
): string | undefined {
  // An empty header is what a client sends after seeing no id yet; treat it
  // as absent rather than as a malformed cursor.
  const parsed = lastEventIdHeadersSchema.safeParse({
    "last-event-id": headerValue || undefined,
  });
  if (!parsed.success) {
    throw new ApiHttpError(400, "BAD_REQUEST", "Last-Event-ID is invalid");
  }
  return parsed.data["last-event-id"];
}

export function registerEventRoutes(
  router: ApiRouter,
  service: SessionService,
  options: EventStreamOptions,
): EventStreamHandle {
  const keepaliveMs = options.keepaliveMs ?? SSE_KEEPALIVE_MS;
  const batchSize = options.batchSize ?? SSE_REPLAY_BATCH;
  const replayBatchBytes =
    options.replayBatchBytes ??
    (async () => INSTALLATION_CONFIG.event_replay_batch_bytes.default);
  const replays = placesInLine(
    options.concurrentReplays ?? SSE_CONCURRENT_REPLAYS,
  );
  const logger = options.logger ?? createLogger();
  for (const name of options.noLongerRead ?? []) {
    logger.warn(`${name} is no longer read; remove it`);
  }
  let active = 0;
  type OpenStream = { lastSentAt: number; rest: () => void };
  const awakeByPerson = new Map<string, Set<OpenStream>>();

  // Every new stream is taken. Past the person's awake streams, the one
  // that sent an event longest ago rests; the new one never does, since it
  // has not sent anything yet that a reader could be waiting on.
  const admit = (person: string, rest: () => void) => {
    const mine = awakeByPerson.get(person) ?? new Set<OpenStream>();
    awakeByPerson.set(person, mine);
    const stream: OpenStream = { lastSentAt: Date.now(), rest };
    let idlest: OpenStream | undefined;
    if (mine.size >= AWAKE_STREAMS_PER_PERSON) {
      for (const other of mine) {
        if (idlest === undefined || other.lastSentAt < idlest.lastSentAt) {
          idlest = other;
        }
      }
    }
    mine.add(stream);
    active += 1;
    if (idlest !== undefined) {
      mine.delete(idlest);
      idlest.rest();
    }
    let released = false;
    return {
      sending() {
        stream.lastSentAt = Date.now();
      },
      release() {
        if (released) return;
        released = true;
        active -= 1;
        mine.delete(stream);
        if (mine.size === 0 && awakeByPerson.get(person) === mine) {
          awakeByPerson.delete(person);
        }
      },
    };
  };

  apiRoute(router, "streamSessionEvents", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    // The UUID contract accepts either case; Postgres renders lowercase and
    // NOTIFY carries that spelling, so the waiter key must match it.
    const sessionId = params.id.toLowerCase();
    const actor = context.get("caller");
    const reauthenticate = context.get("reauthenticate");
    const after = requireLastEventId(context.req.header("Last-Event-ID"));
    let batchMaxBytes: number;
    try {
      batchMaxBytes = await replayBatchBytes();
    } catch {
      throw new ApiHttpError(
        503,
        "BACKEND_UNAVAILABLE",
        "The installation's event replay setting cannot be read",
        true,
        SETTINGS_RETRY_AFTER_SEC,
      );
    }
    const read = (cursor: string | undefined) =>
      mapped(() =>
        service.readEvents(actor, sessionId, {
          ...(cursor === undefined ? {} : { after: cursor }),
          limit: batchSize,
          maxBytes: batchMaxBytes,
        }),
      );
    // A waiter is armed before every read, this first one included, so a
    // NOTIFY that lands between the read and the decision to wait is not
    // lost; the notifier only wakes waiters that exist when it fires.
    const armWait = (closed: AbortSignal) => {
      const wake = new AbortController();
      const unlink = () => wake.abort();
      closed.addEventListener("abort", unlink, { once: true });
      const notified = options.wakeup.wait(sessionId, wake.signal);
      const armed = {
        signal: wake.signal,
        notified,
        // Set by a NOTIFY, which may be a share change: the page being sent
        // stops there and the next read decides whether the stream may go on.
        fired: false,
        release() {
          closed.removeEventListener("abort", unlink);
          wake.abort();
        },
      };
      notified.then(() => {
        if (!wake.signal.aborted) armed.fired = true;
      });
      return armed;
    };
    const closed = new AbortController();
    const closeWith = (reason: string) => {
      if (!closed.signal.aborted) closed.abort(reason);
    };
    // A rested stream stops at its next step (between frames, out of its
    // wait, after the read in flight) and says so before it ends.
    const awake = admit(personOf(actor), () => closeWith("rested"));
    const release = awake.release;
    // Credential watchdog, independent of whatever the loop is awaiting: a
    // read can span several pool timeouts and a write can sit on
    // backpressure, and neither may stretch the revocation window. A
    // verification is good for one keepalive from the moment it started;
    // the next one starts halfway through and has the other half to answer,
    // so the stream is never more than one keepalive past a check that
    // would have said no. Nothing is written past `verifiedUntil`: a frame
    // that finds it expired waits for the in-flight check (or runs one)
    // instead of closing, because on a busy event loop the timer itself can
    // fire late and a late timer is not a revoked key. The first
    // verification is the middleware's, before the first read.
    let onRevoked: (() => void) | undefined;
    let verifiedUntil = Date.now() + keepaliveMs;
    let inflight: Promise<boolean> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    // Bumped when the sign-in may have just ended: a check that started
    // before that read the row too early to vouch for the stream.
    let wakes = 0;
    const verify = async (): Promise<boolean> => {
      const startedAt = Date.now();
      const wakesAtStart = wakes;
      let bound: ReturnType<typeof setTimeout> | undefined;
      let verdict: boolean;
      try {
        verdict = await Promise.race([
          reauthenticate(),
          new Promise<boolean>((resolve) => {
            bound = setTimeout(() => resolve(false), keepaliveMs / 2);
          }),
        ]);
      } catch {
        verdict = false;
      } finally {
        clearTimeout(bound);
      }
      if (verdict && wakesAtStart === wakes) {
        verifiedUntil = startedAt + keepaliveMs;
      }
      return verdict;
    };
    const check = async (): Promise<boolean> => {
      const running = verify();
      inflight = running;
      const verdict = await running;
      if (inflight === running) inflight = undefined;
      if (!verdict && !closed.signal.aborted) {
        closeWith("credential_revoked");
        onRevoked?.();
      }
      return verdict;
    };
    const armWatchdog = () => {
      if (closed.signal.aborted) return;
      watchdog = setTimeout(
        async () => {
          if (await check()) armWatchdog();
        },
        Math.max(0, verifiedUntil - Date.now() - keepaliveMs / 2),
      );
    };
    const disarmWatchdog = () => clearTimeout(watchdog);
    armWatchdog();

    // Ending a sign-in (one session, the others, logout, a password reset,
    // recovery) raises its login session id on the channel new events use,
    // so the check runs now rather than at the watchdog's next turn. Until it
    // answers nothing is written: the frame guard below waits for it.
    const loginSessionId = context.get("webSession")?.sessionId;
    const watchSignIn = () => {
      if (loginSessionId === undefined) return;
      void options.wakeup.wait(loginSessionId, closed.signal).then(async () => {
        if (closed.signal.aborted) return;
        wakes += 1;
        verifiedUntil = 0;
        if (await check()) watchSignIn();
      });
    };
    watchSignIn();

    // Ended like a revocation, body included, so a read in flight or a write
    // on backpressure cannot hold the drain. A request that arrives after the
    // signal still gets its first read, then a stream that ends at once.
    let onShutdown: (() => void) | undefined;
    const shutDown = () => {
      closeWith("shutting_down");
      onShutdown?.();
    };
    const stopWaiting = options.stopWaiting;
    const unlinkShutdown = () =>
      stopWaiting?.removeEventListener("abort", shutDown);
    if (stopWaiting?.aborted) closeWith("shutting_down");
    else stopWaiting?.addEventListener("abort", shutDown, { once: true });

    let armed = armWait(closed.signal);
    // The first page is read before the response commits to a stream, so an
    // unknown session, a foreign owner, a bad cursor and a storage outage are
    // still ordinary HTTP errors with the API envelope. It waits for its
    // place whatever ends the stream meanwhile: nobody holds one past a page.
    let givePlace = (await replays.take()) ?? (() => {});
    let firstPage: EventPage | undefined;
    try {
      firstPage = await read(after);
      if (
        closed.signal.aborted &&
        closed.signal.reason !== "shutting_down" &&
        closed.signal.reason !== "rested"
      ) {
        throw new ApiHttpError(
          401,
          "UNAUTHORIZED",
          "Authentication is required",
        );
      }
    } catch (error) {
      givePlace();
      // Abort first: a verification in flight would otherwise re-arm the
      // watchdog after this request is gone and keep polling the key store.
      closeWith("read_failed");
      armed.release();
      disarmWatchdog();
      unlinkShutdown();
      release();
      throw error;
    }

    // Reverse proxies buffer responses by default; nginx honours this header
    // and the Cache-Control that streamSSE sets.
    context.header("X-Accel-Buffering", "no");
    return streamSSE(context, async (stream) => {
      // Abort the body too: a write blocked on backpressure or a read still
      // in flight would otherwise keep the connection open past the verdict.
      onRevoked = () => stream.abort();
      onShutdown = () => stream.abort();
      stream.onAbort(() => closeWith("client_disconnected"));
      context.req.raw.signal.addEventListener(
        "abort",
        () => closeWith("client_disconnected"),
        { once: true },
      );

      let sent = 0;
      let cursor = after;
      // A write blocks on client backpressure. Past one keepalive the
      // connection is treated as dead: the body is aborted so the pending
      // write fails instead of holding the credential check hostage. The
      // timer is cleared when the write wins, so a fast replay does not
      // leave one pending timer per frame.
      const writeBounded = async (write: () => Promise<unknown>) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stalled = new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), keepaliveMs);
        });
        try {
          return await Promise.race([write().then(() => true), stalled]);
        } finally {
          clearTimeout(timer);
        }
      };
      logger.info("SSE stream opened", {
        session_id: sessionId,
        after: after ?? null,
        active_streams: active,
      });
      // Only the loop below holds a page, so that it can drop it.
      let page = firstPage;
      firstPage = undefined;
      try {
        // A browser's fetch resolves on the first body byte, not on the
        // headers: a stream resumed with nothing to replay would read as
        // still connecting until the first keepalive.
        if (
          page?.items.length === 0 &&
          !(await writeBounded(() => stream.write(": connected\n\n")))
        ) {
          closeWith("write_stalled");
          stream.abort();
        }
        while (page !== undefined && !closed.signal.aborted) {
          let interrupted = false;
          for (const event of page.items) {
            if (closed.signal.aborted) break;
            if (armed.fired) {
              interrupted = true;
              break;
            }
            // The watchdog closes the stream on a "no"; this guard keeps a
            // frame from going out while the answer is still pending.
            if (Date.now() > verifiedUntil) {
              const verdict = await (inflight ?? verify());
              if (closed.signal.aborted) break;
              if (!verdict || Date.now() > verifiedUntil) {
                closeWith("credential_revoked");
                break;
              }
            }
            // Marked as it goes out: the write resolves only once the
            // client takes it, which a slow reader may put off.
            awake.sending();
            const written = await writeBounded(() =>
              stream.writeSSE({
                id: event.id,
                event: event.event,
                data: JSON.stringify(event.data),
              }),
            );
            if (!written) {
              closeWith("write_stalled");
              stream.abort();
              break;
            }
            cursor = event.id;
            sent += 1;
          }
          const more = page.more;
          page = undefined;
          givePlace();
          if (closed.signal.aborted) break;
          // No more means the high-watermark is reached: wait for a NOTIFY,
          // bounded by the keepalive so a lost notification costs at most
          // one interval. Otherwise keep replaying; the high-watermark is
          // simply the last id sent.
          if (!more && !interrupted) {
            const outcome = await Promise.race([
              armed.notified.then(() => "notify" as const),
              sleep(keepaliveMs, armed.signal),
            ]);
            if (closed.signal.aborted) break;
            if (outcome === "tick") {
              if (
                !(await writeBounded(() => stream.write(": keepalive\n\n")))
              ) {
                closeWith("write_stalled");
                stream.abort();
                break;
              }
            }
          }
          armed.release();
          armed = armWait(closed.signal);
          const placed = await replays.take(closed.signal);
          if (placed === null) break;
          givePlace = placed;
          page = await read(cursor);
        }
        page = undefined;
        givePlace();
        // Told apart from every other end, so a client does not reconnect
        // at once and put another of its streams to rest in turn.
        if (closed.signal.reason === "rested") {
          await writeBounded(() => stream.write(": rested\n\n"));
        }
      } catch (error) {
        // A re-read the session's share no longer allows (a narrowed share
        // wakes the stream): end it, and the reconnect is refused with 404.
        if (error instanceof ApiHttpError && error.status === 404) {
          closeWith("not_visible");
        } else if (
          error instanceof ApiHttpError &&
          (error.status === 401 || error.status === 403) &&
          !(await (inflight ?? verify()))
        ) {
          // A read re-checks the caller's grant, so a key revoked during the
          // wait can refuse it before the watchdog's own check answers. The
          // same check decides: the stream ends as a revocation, not as a
          // failed read.
          closeWith("credential_revoked");
        } else {
          // Headers are gone, so there is no error envelope to send; the
          // client reconnects with the last id it saw and the read is
          // repeated then.
          logger.warn("SSE stream failed", {
            session_id: sessionId,
            error_name: error instanceof Error ? error.name : "UnknownError",
          });
          closeWith("read_failed");
        }
      } finally {
        givePlace();
        armed.release();
        disarmWatchdog();
        unlinkShutdown();
        release();
        logger.info("SSE stream closed", {
          session_id: sessionId,
          reason: closed.signal.aborted ? String(closed.signal.reason) : "eof",
          events_sent: sent,
          active_streams: active,
        });
      }
    });
  });

  return { activeStreams: () => active };
}
