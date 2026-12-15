import type { ConsoleEvent } from "@werft-ai/contracts";
import { createPostgresConsoleChanges } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  type ConsoleChanges,
  createConsoleChanges,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerConsoleRoutes } from "./routes/sessions/console-stream.ts";
import type {
  SessionEventFeed,
  SessionEventWakeup,
} from "./session-notifier.ts";

/**
 * A change after a quiet spell goes out at once; the ones that follow it
 * within this long go out together when it ends, so a burst costs one read
 * per workspace a window however many sessions it touches.
 */
export const CONSOLE_WINDOW_MS = 1_000;

export type ConsoleSubscriber = {
  caller: Caller;
  /** Queues the frame; it must not throw or wait on the client. */
  send(event: ConsoleEvent): void;
};

export interface ConsoleNotifierOptions {
  feed: SessionEventFeed;
  changes: ConsoleChanges;
  logger: Pick<StructuredLogger, "warn">;
  windowMs?: number;
  /** Runs `run` after `ms`; returns the way to cancel it. */
  schedule?: (run: () => void, ms: number) => () => void;
}

const timeout = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * Tells each open console stream how the sessions it may see stand once they
 * change. A frame only hurries the console along: one lost is what its own
 * reads cover.
 */
export class ConsoleNotifier {
  readonly #subscribers = new Set<ConsoleSubscriber>();
  readonly #pending = new Set<string>();
  readonly #options: ConsoleNotifierOptions;
  readonly #schedule: NonNullable<ConsoleNotifierOptions["schedule"]>;
  readonly #stopListening: () => void;
  #resync = false;
  #cancelWindow: (() => void) | null = null;
  // Reads go one after another, so a later state never lands first.
  #delivering: Promise<void> = Promise.resolve();

  constructor(options: ConsoleNotifierOptions) {
    this.#options = options;
    this.#schedule = options.schedule ?? timeout;
    this.#stopListening = options.feed.listen((id) => this.#heard(id));
  }

  subscribe(subscriber: ConsoleSubscriber): () => void {
    this.#subscribers.add(subscriber);
    return () => this.#subscribers.delete(subscriber);
  }

  /** Settles once every read begun so far has been delivered. */
  settled(): Promise<void> {
    return this.#delivering;
  }

  close(): void {
    this.#stopListening();
    this.#cancelWindow?.();
    this.#cancelWindow = null;
    this.#subscribers.clear();
  }

  #heard(id: string | null): void {
    if (this.#subscribers.size === 0) return;
    if (id === null) this.#resync = true;
    else this.#pending.add(id.toLowerCase());
    if (this.#cancelWindow === null) this.#flush();
  }

  // Sends what gathered and holds the window open; a window that ends with
  // nothing gathered closes, and the next change goes out at once.
  #flush(): void {
    this.#cancelWindow = null;
    const ids = [...this.#pending];
    const resync = this.#resync;
    this.#pending.clear();
    this.#resync = false;
    if (ids.length === 0 && !resync) return;
    this.#cancelWindow = this.#schedule(
      () => this.#flush(),
      this.#options.windowMs ?? CONSOLE_WINDOW_MS,
    );
    const subscribers = [...this.#subscribers];
    this.#delivering = this.#delivering.then(() =>
      this.#deliver(ids, resync, subscribers),
    );
  }

  async #deliver(
    ids: string[],
    resync: boolean,
    subscribers: ConsoleSubscriber[],
  ): Promise<void> {
    const open = () => subscribers.filter((s) => this.#subscribers.has(s));
    if (resync) {
      for (const subscriber of open()) {
        subscriber.send({ event: "resync", data: {} });
      }
    }
    if (ids.length === 0) return;
    try {
      for (const ownerId of await this.#options.changes.ownersOf(ids)) {
        const theirs = open().filter((s) => s.caller.ownerId === ownerId);
        if (theirs.length === 0) continue;
        const told = await this.#options.changes.changesFor(
          ownerId,
          ids,
          theirs.map((s) => s.caller),
        );
        theirs.forEach((subscriber, index) => {
          const items = told[index] ?? [];
          if (items.length > 0 && this.#subscribers.has(subscriber)) {
            subscriber.send({ event: "sessions", data: { items } });
          }
        });
      }
    } catch (error) {
      this.#options.logger.warn("Console changes could not be read; dropped", {
        sessions: ids.length,
        error_name: error instanceof Error ? error.name : "Error",
      });
    }
  }
}

/**
 * The console stream's route on a notifier of its own over the session event
 * feed. The notifier closes once the process stops accepting, as the streams
 * it serves end then.
 */
export function consoleRoutes(deps: {
  db: Parameters<typeof createPostgresConsoleChanges>[0];
  authorization: AuthorizationPolicy;
  notifier: SessionEventFeed & SessionEventWakeup;
  logger: Pick<StructuredLogger, "info" | "warn">;
  shutdown: { readonly stopWaiting: AbortSignal };
}): (router: ApiRouter) => void {
  const notifier = new ConsoleNotifier({
    feed: deps.notifier,
    changes: createConsoleChanges({
      authorization: deps.authorization,
      reader: createPostgresConsoleChanges(deps.db),
    }),
    logger: deps.logger,
  });
  const { stopWaiting } = deps.shutdown;
  if (stopWaiting.aborted) notifier.close();
  else {
    stopWaiting.addEventListener("abort", () => notifier.close(), {
      once: true,
    });
  }
  return (router) =>
    registerConsoleRoutes(router, {
      notifier,
      wakeup: deps.notifier,
      logger: deps.logger,
      stopWaiting,
    });
}
