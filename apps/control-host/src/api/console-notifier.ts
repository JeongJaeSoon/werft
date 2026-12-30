import type { ConsoleEvent } from "@werft-ai/contracts";
import {
  createPostgresConsoleChanges,
  interruptRevokedTurns,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  type ConsoleChanges,
  createConsoleChanges,
} from "@werft-ai/platform";
import type { HiddenAgentRefs } from "./agent-refs.ts";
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
  hiddenAgentRefs: HiddenAgentRefs;
  logger: Pick<StructuredLogger, "warn">;
  permissionsChanged?: (workspaceId: string) => void;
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
  // One read at a time, so a later state never lands first; what gathers while
  // it runs waits in #pending and goes out as a single read after it.
  #reading: Promise<void> | null = null;
  readonly #telling = new Set<Promise<void>>();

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
  async settled(): Promise<void> {
    while (this.#reading || this.#telling.size > 0)
      await Promise.all([this.#reading, ...this.#telling]);
  }

  close(): void {
    this.#stopListening();
    this.#cancelWindow?.();
    this.#cancelWindow = null;
    this.#subscribers.clear();
    this.#pending.clear();
    this.#resync = false;
  }

  #heard(id: string | null): void {
    if (id?.startsWith("permissions:")) {
      const workspaceId = id.slice("permissions:".length);
      this.#options.permissionsChanged?.(workspaceId);
      for (const subscriber of this.#subscribers) {
        if (subscriber.caller.ownerId === workspaceId)
          subscriber.send({ event: "resync", data: {} });
      }
      return;
    }
    if (id?.startsWith("talk:")) {
      const [, workspaceId, userId, agentId = ""] = id.split(":");
      const telling = this.#tellTalk(workspaceId, userId, agentId).finally(() =>
        this.#telling.delete(telling),
      );
      this.#telling.add(telling);
      return;
    }
    if (this.#subscribers.size === 0) return;
    if (id === null) this.#resync = true;
    else this.#pending.add(id.toLowerCase());
    if (this.#cancelWindow === null) this.#flush();
  }

  // Who is no longer told of the agent still has the DM on screen: it is read
  // again with everything else, and the frame names no agent.
  async #tellTalk(
    workspaceId: string | undefined,
    userId: string | undefined,
    agentId: string,
  ): Promise<void> {
    // A key acts for who made it, and reads none of their DMs.
    const theirs = () =>
      [...this.#subscribers].filter(
        ({ caller: { ownerId, actor } }) =>
          ownerId === workspaceId &&
          actor?.principal.kind === "user" &&
          actor.userId === userId,
      );
    const [one] = theirs();
    if (one === undefined) return;
    try {
      const { agentIds: hidden } = await this.#options.hiddenAgentRefs(
        one.caller,
        { agentIds: [agentId], releaseIds: [] },
      );
      for (const subscriber of theirs())
        subscriber.send(
          hidden.size > 0
            ? { event: "resync", data: {} }
            : { event: "talk", data: { agent_id: agentId } },
        );
    } catch (error) {
      this.#options.logger.warn("Word of a DM could not be judged; dropped", {
        error_name: error instanceof Error ? error.name : "Error",
      });
    }
  }

  // Sends what gathered and holds the window open; a window that ends with
  // nothing gathered closes, and the next change goes out at once. While a
  // read still runs nothing is taken: its end sends what has gathered.
  #flush(): void {
    this.#cancelWindow = null;
    if (this.#reading) return;
    const ids = [...this.#pending];
    const resync = this.#resync;
    this.#pending.clear();
    this.#resync = false;
    if (ids.length === 0 && !resync) return;
    this.#cancelWindow = this.#schedule(
      () => this.#flush(),
      this.#options.windowMs ?? CONSOLE_WINDOW_MS,
    );
    this.#reading = this.#deliver(ids, resync, [...this.#subscribers]).finally(
      () => {
        this.#reading = null;
        const gathered = this.#pending.size > 0 || this.#resync;
        if (gathered && this.#cancelWindow === null) this.#flush();
      },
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
    const dropped = (error: unknown) =>
      this.#options.logger.warn("Console changes could not be read; dropped", {
        sessions: ids.length,
        error_name: error instanceof Error ? error.name : "Error",
      });
    let owners: string[];
    try {
      owners = await this.#options.changes.ownersOf(ids);
    } catch (error) {
      dropped(error);
      return;
    }
    // Each workspace is read on its own: one that fails costs only its frame.
    for (const ownerId of owners) {
      try {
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
      } catch (error) {
        dropped(error);
      }
    }
  }
}

/**
 * The console stream's route on a notifier of its own over the session event
 * feed. The notifier closes once the process stops accepting, as the streams
 * it serves end then; `close` is the same close, for the shutdown's list of
 * what it closed.
 */
export function consoleRoutes(deps: {
  db: Parameters<typeof createPostgresConsoleChanges>[0];
  authorization: AuthorizationPolicy;
  hiddenAgentRefs: HiddenAgentRefs;
  notifier: SessionEventFeed & SessionEventWakeup;
  logger: Pick<StructuredLogger, "info" | "warn">;
  shutdown: { readonly stopWaiting: AbortSignal };
}): { routes: (router: ApiRouter) => void; close: () => Promise<void> } {
  const notifier = new ConsoleNotifier({
    feed: deps.notifier,
    permissionsChanged(workspaceId) {
      void interruptRevokedTurns(deps.db, workspaceId).catch((error) =>
        deps.logger.warn("Permission revocation deferred to the reconciler", {
          error_name: error instanceof Error ? error.name : "Error",
        }),
      );
    },
    changes: createConsoleChanges({
      authorization: deps.authorization,
      reader: createPostgresConsoleChanges(deps.db),
    }),
    hiddenAgentRefs: deps.hiddenAgentRefs,
    logger: deps.logger,
  });
  const { stopWaiting } = deps.shutdown;
  if (stopWaiting.aborted) notifier.close();
  else {
    stopWaiting.addEventListener("abort", () => notifier.close(), {
      once: true,
    });
  }
  return {
    routes: (router) =>
      registerConsoleRoutes(router, {
        notifier,
        wakeup: deps.notifier,
        logger: deps.logger,
        stopWaiting,
      }),
    close: async () => notifier.close(),
  };
}
