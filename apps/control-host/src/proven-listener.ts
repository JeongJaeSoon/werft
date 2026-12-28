import { randomUUID } from "node:crypto";
import { lookupEveryTimeStream, READS_MOVED_CALLS } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import { Client } from "pg";

export interface ProvenListenerTimings {
  reconnectDelayMs?: number;
  /** How long the proving notice may take to come back. */
  proofTimeoutMs?: number;
  connect?: () => Client;
  /** Sends the proving notice on a connection other than the listening one. */
  tell?: (payload: string) => Promise<void>;
}

export interface ProvenListenerOptions extends ProvenListenerTimings {
  channel: string;
  /**
   * Where the proving notice is sent, when a reader of `channel` would take
   * its payload for something else. `channel` itself unless given.
   */
  proofChannel?: string;
  /** Names the connection in pg_stat_activity. */
  applicationName: string;
  /** Names the listener in its log lines. */
  name: string;
  /** The warning when notices do not arrive: what happens instead. */
  unprovedMessage: string;
  /** Each notice on the channel, with its payload; never the proving one. */
  onNotice: (payload: string) => void;
  /** Each time LISTEN is in place, whether or not notices then arrive. */
  onConnected?: () => void;
  /** Each time notices are proved to arrive, after every (re)connect. */
  onListening?: () => void;
  /** Each time the connection is lost. */
  onLost?: () => void;
  logger: Pick<StructuredLogger, "info" | "warn">;
}

/**
 * Hears one channel on one dedicated connection, outside every pool: a
 * pool's timeouts would cut a connection that by design never answers a
 * query.
 *
 * Through a pooler in transaction mode LISTEN succeeds and no notice ever
 * arrives. So after each connect this sends one notice through `tell`, on
 * another connection, and counts as listening only once that notice comes
 * back here. Until then, and while the connection is down, whoever waits on
 * notices keeps an interval of its own.
 */
export class ProvenListener {
  readonly #options: ProvenListenerOptions;
  readonly #proofChannel: string;
  readonly #connect: () => Client;
  readonly #tell: (payload: string) => Promise<void>;
  readonly #reconnectDelayMs: number;
  readonly #proofTimeoutMs: number;
  #client: Client | null = null;
  #listening = false;
  #closed = false;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #proofTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(connectionString: string, options: ProvenListenerOptions) {
    this.#options = options;
    this.#proofChannel = options.proofChannel ?? options.channel;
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
            this.#proofChannel,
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
      if (message.channel === this.#proofChannel && message.payload === proof)
        return this.#proved(client);
      if (message.channel === channel)
        this.#options.onNotice(message.payload ?? "");
    });
    client.on("error", (error) => this.#lost(client, error));
    client.on("end", () => this.#lost(client, null));
    try {
      await client.connect();
      for (const name of new Set([channel, this.#proofChannel]))
        await client.query(`LISTEN ${name}`);
      // Closed or lost while it connected: nothing is left to prove.
      if (this.#client !== client) return;
      this.#options.onConnected?.();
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
    // Only now: behind a transaction-mode pooler a name says nothing of who
    // is connected, and no notice arrives. Left unnamed, it keeps model calls
    // from being moved and nothing else.
    void client
      .query("SELECT set_config('application_name', $1, false)", [
        this.#options.applicationName + READS_MOVED_CALLS,
      ])
      .catch(() => {});
    this.#options.logger.info(`${this.#options.name} connected`, {
      channel: this.#options.channel,
    });
    this.#options.onListening?.();
  }

  // Said once for a connection: whoever waits goes on at its own interval.
  #unproved(client: Client, reason: string): void {
    if (this.#client !== client || this.#listening || !this.#proofTimer) return;
    clearTimeout(this.#proofTimer);
    this.#proofTimer = null;
    this.#options.logger.warn(this.#options.unprovedMessage, {
      channel: this.#options.channel,
      reason,
    });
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
    this.#options.onLost?.();
    if (this.#closed) return;
    this.#options.logger.warn(
      `${this.#options.name} disconnected; reconnecting`,
      {
        channel: this.#options.channel,
        error_name: error instanceof Error ? error.name : "ConnectionEnded",
        retry_in_ms: this.#reconnectDelayMs,
      },
    );
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.start();
    }, this.#reconnectDelayMs);
  }
}
