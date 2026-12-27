import type { StructuredLogger } from "@werft-ai/observability";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import {
  enforcedConfig,
  isConnectionFailure,
  JOB_POOL_TIMEOUTS,
} from "./pool.ts";
import type { Database } from "./queries.ts";

export type CommitNotice = readonly [channel: string, payload: string];

/** Where a database's notices go once what they tell of has committed. */
export interface CommitNoticeSink {
  send(notices: readonly CommitNotice[]): void;
}

// A transaction opened through a database that sends after commit, and what
// it has told so far.
const held = new WeakMap<object, CommitNotice[]>();
const sinks = new WeakMap<object, CommitNoticeSink>();

/**
 * Tells `channel` of each payload once what `handle` wrote has committed. A
 * NOTIFY inside a transaction makes its commit take a lock the whole server
 * shares and hold it to the end of the commit, so every such commit waits its
 * turn behind the others while it still holds its rows. Through a database
 * given to `sendNoticesAfterCommit`, a transaction keeps the notice until it
 * has committed and a rollback drops it, and a statement outside one has
 * committed already; the notice then leaves on the sink's own connection. A
 * notice only hurries a reader along: one lost between the commit and the
 * send is what the reader's own interval covers.
 *
 * Any other database (a test's, a one-shot command's) tells inside the
 * transaction, as PostgreSQL delivers it: on commit.
 */
export async function notifyAfterCommit(
  handle: Database,
  channel: string,
  ...payloads: string[]
): Promise<void> {
  if (payloads.length === 0) return;
  const notices = payloads.map((payload): CommitNotice => [channel, payload]);
  const kept = held.get(handle);
  if (kept !== undefined) {
    kept.push(...notices);
    return;
  }
  const sink = sinks.get(handle);
  if (sink !== undefined) {
    sink.send(notices);
    return;
  }
  const list = sql.join(
    payloads.map((payload) => sql`${payload}`),
    sql`, `,
  );
  await handle.execute(
    sql`SELECT pg_notify(${channel}, payload) FROM unnest(ARRAY[${list}]::text[]) AS payload`,
  );
}

/**
 * Tells `channel` on one of `db`'s own connections, past any sink: how a
 * listener on another connection proves that notices reach it.
 */
export async function tellChannel(
  db: Database,
  channel: string,
  payload: string,
): Promise<void> {
  await db.execute(sql`SELECT pg_notify(${channel}, ${payload})`);
}

/** `db` itself, its transactions' notices sent through `sink` once committed. */
export function sendNoticesAfterCommit<D extends Database>(
  db: D,
  sink: CommitNoticeSink,
): D {
  if (sinks.has(db)) {
    throw new Error("This database already sends its notices after commit");
  }
  sinks.set(db, sink);
  holdNotices(db, (notices) => sink.send(notices));
  return db;
}

/** `other`, a second handle on `db`'s database, sends its notices as `db` does. */
export function sendNoticesAs<D extends Database>(other: D, db: Database): D {
  const sink = sinks.get(db);
  return sink === undefined ? other : sendNoticesAfterCommit(other, sink);
}

// `handle.transaction` keeps what its work tells and hands it to `done` only
// when the transaction has committed (a savepoint: when it is released, to
// the transaction around it). One that throws rolls back and tells nothing,
// and so does a commit whose answer never came.
function holdNotices(
  handle: Database,
  done: (notices: CommitNotice[]) => void,
): void {
  const transaction = handle.transaction.bind(handle);
  handle.transaction = async (work, config) => {
    let kept: CommitNotice[] = [];
    const result = await transaction(async (tx) => {
      kept = [];
      held.set(tx, kept);
      holdNotices(tx, (inner) => kept.push(...inner));
      return work(tx);
    }, config);
    done(kept);
    return result;
  };
}

const SEND =
  "SELECT pg_notify(c, p) FROM unnest($1::text[], $2::text[]) AS t(c, p)";

export interface CommitNoticeSenderOptions {
  /** How long notices gather before one statement sends them all. */
  gatherMs?: number;
  reconnectDelayMs?: number;
  connect?: () => Client;
}

/**
 * Sends a role's notices on one connection of its own, outside any pool:
 * gathered for `gatherMs`, then all in one statement, the same channel and
 * payload once. So one connection takes the server's notify lock a hundred
 * times a second at most, whatever the role commits. It connects at the first
 * notice. While the connection is down the notices wait for the next one,
 * each distinct one once.
 */
export class CommitNoticeSender implements CommitNoticeSink {
  readonly #waiting = new Map<string, Set<string>>();
  readonly #connect: () => Client;
  readonly #gatherMs: number;
  readonly #reconnectDelayMs: number;
  readonly #logger: StructuredLogger;
  #client: Client | null = null;
  #ready = false;
  #closed = false;
  #starting: Promise<void> | null = null;
  #sending: Promise<void> | null = null;
  #gatherTimer: ReturnType<typeof setTimeout> | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    connectionString: string,
    logger: StructuredLogger,
    // Names the connection in pg_stat_activity: `werft:<name>`.
    name: string,
    options: CommitNoticeSenderOptions = {},
  ) {
    this.#logger = logger;
    this.#gatherMs = options.gatherMs ?? 10;
    this.#reconnectDelayMs = options.reconnectDelayMs ?? 1_000;
    this.#connect =
      options.connect ??
      (() =>
        new Client(enforcedConfig(connectionString, JOB_POOL_TIMEOUTS, name)));
  }

  /** Whether its connection is up; a notice told meanwhile waits for it. */
  get connected(): boolean {
    return this.#ready;
  }

  send(notices: readonly CommitNotice[]): void {
    if (this.#closed) return;
    for (const [channel, payload] of notices) this.#keep(channel, payload);
    // A lost connection comes back at its own pace, not once per notice.
    if (!this.#reconnectTimer) void this.start();
    this.#gather();
  }

  /** Connects now rather than at the first notice. */
  start(): Promise<void> {
    if (this.#closed || this.#client)
      return this.#starting ?? Promise.resolve();
    const client = this.#connect();
    this.#client = client;
    client.on("error", (error) => this.#lost(client, error));
    client.on("end", () => this.#lost(client, null));
    this.#starting = client
      .connect()
      .then(() => {
        if (this.#client !== client) return;
        this.#ready = true;
        this.#gather();
      })
      .catch((error: unknown) => this.#lost(client, error))
      .finally(() => {
        this.#starting = null;
      });
    return this.#starting;
  }

  /** Sends what is still waiting, once, and ends the connection. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#gatherTimer) clearTimeout(this.#gatherTimer);
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#gatherTimer = null;
    this.#reconnectTimer = null;
    await this.#starting;
    await this.#sending;
    await this.#flush();
    const client = this.#client;
    this.#client = null;
    this.#ready = false;
    if (client) {
      client.removeAllListeners();
      client.on("error", () => {});
      await client.end().catch(() => {});
    }
  }

  #keep(channel: string, payload: string): void {
    const payloads = this.#waiting.get(channel) ?? new Set();
    this.#waiting.set(channel, payloads);
    payloads.add(payload);
  }

  #gather(): void {
    if (
      !this.#ready ||
      this.#closed ||
      this.#gatherTimer ||
      this.#sending ||
      this.#waiting.size === 0
    ) {
      return;
    }
    this.#gatherTimer = setTimeout(() => {
      this.#gatherTimer = null;
      this.#sending = this.#flush().finally(() => {
        this.#sending = null;
        this.#gather();
      });
    }, this.#gatherMs);
  }

  async #flush(): Promise<void> {
    const client = this.#client;
    if (!client || !this.#ready || this.#waiting.size === 0) return;
    const channels: string[] = [];
    const payloads: string[] = [];
    for (const [channel, waiting] of this.#waiting) {
      for (const payload of waiting) {
        channels.push(channel);
        payloads.push(payload);
      }
    }
    this.#waiting.clear();
    try {
      await client.query(SEND, [channels, payloads]);
    } catch (error) {
      if (isConnectionFailure(error)) {
        // Not sent, as far as anyone knows: they go with the next connection.
        channels.forEach((channel, at) => {
          this.#keep(channel, payloads[at] ?? "");
        });
        this.#lost(client, error);
        return;
      }
      // The statement itself was refused, and would be again: its readers'
      // intervals cover these.
      this.#logger.warn("Commit notices could not be sent; dropped", {
        notices: channels.length,
        error_name: error instanceof Error ? error.name : "Error",
        code: (error as { code?: string }).code ?? null,
      });
    }
  }

  #lost(client: Client, error: unknown): void {
    // A stale client's events (after a reconnect replaced it) mean nothing.
    if (this.#client !== client) return;
    this.#client = null;
    this.#ready = false;
    client.removeAllListeners();
    client.on("error", () => {});
    void client.end().catch(() => {});
    if (this.#closed) return;
    this.#logger.warn("Commit notice sender disconnected; reconnecting", {
      error_name: error instanceof Error ? error.name : "ConnectionEnded",
      retry_in_ms: this.#reconnectDelayMs,
    });
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.start();
    }, this.#reconnectDelayMs);
  }
}
