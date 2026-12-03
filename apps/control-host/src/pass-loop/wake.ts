import { randomUUID } from "node:crypto";
import { lookupEveryTimeStream } from "@werft-ai/db/pool";
import { Client } from "pg";
import type { PassLoopLogger, PassWakeup } from "./loop.ts";

// How long a worker's container takes to end after its release commits: with
// the wakeup's gathering on top, past the p90 measured on Compose. The wake at
// once catches a quick exit, this one the rest, and the interval anything slower.
export const RELEASED_SETTLE_MS = 500;

/** The scheduler's answer to a notice on its wake channel. */
export function wakeSchedulerOn(
  wakeup: Pick<PassWakeup, "wake">,
): (payload: string) => void {
  return (payload) => {
    wakeup.wake();
    if (payload === "released") wakeup.wake(RELEASED_SETTLE_MS);
  };
}

export interface PassWakeListenerOptions {
  channel: string;
  /** Names the connection in pg_stat_activity. */
  applicationName: string;
  /** Each notice on the channel, with its payload. */
  onNotice: (payload: string) => void;
  /**
   * Each time notices are proved to arrive, after the first connect and
   * after every reconnect: anything sent while the channel was down was
   * missed, so the caller looks again.
   */
  onListening: () => void;
  logger: PassLoopLogger;
  reconnectDelayMs?: number;
  /** How long the proving notice may take to come back. */
  proofTimeoutMs?: number;
  connect?: () => Client;
  /** Sends the proving notice on a connection other than the listening one. */
  tell?: (payload: string) => Promise<void>;
}

/**
 * Hears one channel for a pass loop, on one dedicated connection outside any
 * pass's pool, as the api's conversation turn notifier does: after each
 * connect it sends one notice through `tell` and counts as listening only
 * once that notice comes back, because through a pooler in transaction mode
 * LISTEN succeeds and no notice ever arrives. Until then, and while the
 * connection is down, the loop runs at its interval alone.
 */
export class PassWakeListener {
  readonly #options: PassWakeListenerOptions;
  readonly #connect: () => Client;
  readonly #tell: (payload: string) => Promise<void>;
  readonly #reconnectDelayMs: number;
  readonly #proofTimeoutMs: number;
  #client: Client | null = null;
  #listening = false;
  #closed = false;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #proofTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(connectionString: string, options: PassWakeListenerOptions) {
    this.#options = options;
    this.#reconnectDelayMs = options.reconnectDelayMs ?? 1_000;
    this.#proofTimeoutMs = options.proofTimeoutMs ?? 5_000;
    const client = () =>
      new Client({
        connectionString,
        stream: lookupEveryTimeStream,
        application_name: options.applicationName,
      });
    this.#connect = options.connect ?? client;
    this.#tell =
      options.tell ??
      (async (payload) => {
        const teller = client();
        teller.on("error", () => {});
        try {
          await teller.connect();
          await teller.query("SELECT pg_notify($1, $2)", [
            options.channel,
            payload,
          ]);
        } finally {
          await teller.end().catch(() => {});
        }
      });
  }

  get listening(): boolean {
    return this.#listening;
  }

  // Resolves once LISTEN is in place and the proving notice is sent; a lost
  // connection reconnects in the background, as a failed first attempt does.
  async start(): Promise<void> {
    if (this.#closed || this.#client) return;
    const { channel } = this.#options;
    const client = this.#connect();
    this.#client = client;
    const proof = `proof:${randomUUID()}`;
    client.on("notification", (message) => {
      if (message.channel !== channel) return;
      if (message.payload === proof) return this.#proved(client);
      this.#options.onNotice(message.payload ?? "");
    });
    client.on("error", (error) => this.#lost(client, error));
    client.on("end", () => this.#lost(client, null));
    try {
      await client.connect();
      await client.query(`LISTEN ${channel}`);
      // Closed or lost while it connected: nothing is left to prove.
      if (this.#client !== client) return;
      this.#proofTimer = setTimeout(
        () => this.#unproved(client, "TimedOut"),
        this.#proofTimeoutMs,
      );
      await this.#tell(proof).catch((error: unknown) =>
        this.#unproved(client, error instanceof Error ? error.name : "Error"),
      );
    } catch (error) {
      this.#lost(client, error);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    if (this.#proofTimer) clearTimeout(this.#proofTimer);
    const client = this.#client;
    this.#client = null;
    this.#listening = false;
    if (client) {
      client.removeAllListeners();
      client.on("error", () => {});
      await client.end().catch(() => {});
    }
  }

  #proved(client: Client): void {
    if (this.#client !== client || this.#listening) return;
    if (this.#proofTimer) clearTimeout(this.#proofTimer);
    this.#proofTimer = null;
    this.#listening = true;
    this.#options.logger.info("Pass wake listener connected", {
      channel: this.#options.channel,
    });
    this.#options.onListening();
  }

  // Said once for a connection: the loop goes on at its interval.
  #unproved(client: Client, reason: string): void {
    if (this.#client !== client || this.#listening || !this.#proofTimer) return;
    clearTimeout(this.#proofTimer);
    this.#proofTimer = null;
    this.#options.logger.warn(
      "Pass wake notices do not arrive on the listening connection; passes run at the interval only",
      { channel: this.#options.channel, reason },
    );
  }

  #lost(client: Client, error: unknown): void {
    // A stale client's events (after a reconnect replaced it) mean nothing.
    if (this.#client !== client) return;
    this.#client = null;
    this.#listening = false;
    if (this.#proofTimer) clearTimeout(this.#proofTimer);
    this.#proofTimer = null;
    client.removeAllListeners();
    client.on("error", () => {});
    void client.end().catch(() => {});
    if (this.#closed) return;
    this.#options.logger.warn("Pass wake listener disconnected; reconnecting", {
      channel: this.#options.channel,
      error_name: error instanceof Error ? error.name : "ConnectionEnded",
      retry_in_ms: this.#reconnectDelayMs,
    });
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.start();
    }, this.#reconnectDelayMs);
  }
}
