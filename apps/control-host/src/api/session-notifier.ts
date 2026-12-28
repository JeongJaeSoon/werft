import { type Database, tellChannel } from "@werft-ai/db";
import { API_LISTENER } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  ProvenListener,
  type ProvenListenerTimings,
} from "../proven-listener.ts";

// The channel the writers of new session events raise with the session id as
// payload, inside the inserting transaction so it is delivered on commit. A
// revoked login session is raised on it too, with the login session's id.
export const SESSION_EVENTS_CHANNEL = "session_events";

// The proof has a channel of its own: every listener takes a payload of the
// events channel for an id, an api of the release before this one too.
export const SESSION_EVENTS_PROOF_CHANNEL = "session_events_proof";

export interface SessionEventWakeup {
  // Settles when a NOTIFY for the session arrives, when the signal aborts, or
  // when the listening connection is (re)established. The last case wakes
  // every waiter on purpose: a notification may have been missed while the
  // channel was down, and the events table is the source of truth, so the
  // caller re-reads. While the channel is down a wait simply stays pending;
  // resolving it at once would turn every idle stream into a hot poll, and
  // the caller's keepalive clock already bounds the wait.
  wait(sessionId: string, signal: AbortSignal): Promise<void>;
}

export interface SessionEventFeed {
  /**
   * Calls `listener` with every id told on the channel, and with null each
   * time the listening connection is (re)established, since what was told
   * while it was down is not known. Returns the way to stop listening.
   */
  listen(listener: (id: string | null) => void): () => void;
}

// One listening connection for every stream and waiting worker poll in the
// process. While notices do not arrive, both read on clocks of their own.
export class PostgresSessionNotifier
  implements SessionEventWakeup, SessionEventFeed
{
  readonly #waiters = new Map<string, Set<() => void>>();
  readonly #listeners = new Set<(id: string | null) => void>();
  readonly #listener: ProvenListener;
  readonly #logger: StructuredLogger;

  constructor(
    connectionString: string,
    logger: StructuredLogger,
    timings: ProvenListenerTimings = {},
  ) {
    this.#logger = logger;
    this.#listener = new ProvenListener(connectionString, {
      ...timings,
      channel: SESSION_EVENTS_CHANNEL,
      proofChannel: SESSION_EVENTS_PROOF_CHANNEL,
      applicationName: API_LISTENER,
      name: "Session event listener",
      unprovedMessage:
        "Session event notices do not arrive on the listening connection; event streams and waiting workers read at their own intervals instead",
      onNotice: (payload) => {
        if (!payload) return;
        this.#wake(payload);
        this.#tell(payload);
      },
      onConnected: () => {
        this.#wakeAll();
        this.#tell(null);
      },
      logger,
    });
  }

  get listening(): boolean {
    return this.#listener.listening;
  }

  start(): Promise<void> {
    return this.#listener.start();
  }

  async close(): Promise<void> {
    const closed = this.#listener.close();
    this.#wakeAll();
    await closed;
  }

  wait(sessionId: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters = this.#waiters.get(sessionId) ?? new Set();
      this.#waiters.set(sessionId, waiters);
      const done = () => {
        waiters.delete(done);
        if (waiters.size === 0) this.#waiters.delete(sessionId);
        signal.removeEventListener("abort", done);
        resolve();
      };
      waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  listen(listener: (id: string | null) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #tell(id: string | null): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(id);
      } catch (error) {
        this.#logger.warn("Session event listener failed", {
          error_name: error instanceof Error ? error.name : "Error",
        });
      }
    }
  }

  #wake(sessionId: string): void {
    const waiters = this.#waiters.get(sessionId);
    if (!waiters) return;
    for (const done of [...waiters]) done();
  }

  #wakeAll(): void {
    for (const sessionId of [...this.#waiters.keys()]) this.#wake(sessionId);
  }
}

/** A notifier already listening for session events; it proves through `db`. */
export function startSessionNotifier(
  databaseUrl: string,
  db: Database,
  logger: StructuredLogger,
): PostgresSessionNotifier {
  const notifier = new PostgresSessionNotifier(databaseUrl, logger, {
    tell: (payload) => tellChannel(db, SESSION_EVENTS_PROOF_CHANNEL, payload),
  });
  void notifier.start();
  return notifier;
}
