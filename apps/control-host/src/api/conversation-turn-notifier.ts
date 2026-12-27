import {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  type Database,
  tellChannel,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { ConversationTurnWakeup } from "@werft-ai/platform";
import {
  ProvenListener,
  type ProvenListenerTimings,
} from "../proven-listener.ts";

/**
 * Hears the conversation turn queue's channel and wakes the polls that wait
 * on the queue. While notices do not arrive the polls keep their own short
 * interval.
 */
export class PostgresConversationTurnNotifier
  implements ConversationTurnWakeup
{
  readonly #waiters = new Set<() => void>();
  readonly #listener: ProvenListener;

  constructor(
    connectionString: string,
    logger: StructuredLogger,
    timings: ProvenListenerTimings = {},
  ) {
    this.#listener = new ProvenListener(connectionString, {
      ...timings,
      channel: CONVERSATION_TURN_QUEUE_CHANNEL,
      applicationName: "werft:api-listen-turns",
      name: "Conversation turn listener",
      unprovedMessage:
        "Conversation turn notices do not arrive on the listening connection; the turn queue is polled instead",
      // A turn queued or ended may free the next one.
      onNotice: (payload) => {
        if (payload) this.#wakeAll();
      },
      // Whoever waited on a notice goes back to polling now, not a wait later.
      onLost: () => this.#wakeAll(),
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

  wait(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        this.#waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      this.#waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  #wakeAll(): void {
    for (const done of [...this.#waiters]) done();
  }
}

/** A notifier already listening on the queue's channel; it tells through `db`. */
export function startConversationTurnNotifier(
  databaseUrl: string,
  db: Database,
  logger: StructuredLogger,
): PostgresConversationTurnNotifier {
  const notifier = new PostgresConversationTurnNotifier(databaseUrl, logger, {
    tell: (payload) =>
      tellChannel(db, CONVERSATION_TURN_QUEUE_CHANNEL, payload),
  });
  void notifier.start();
  return notifier;
}
