import { Socket } from "node:net";
import type { StructuredLogger } from "@werft-ai/observability";
import { AppError } from "@werft-ai/runtime-core";
import { lookupEveryTime } from "@werft-ai/system";
import { Client, Pool, type PoolClient, type PoolConfig } from "pg";
import { parse, parseIntoClientConfig } from "pg-connection-string";
import {
  currentDeadline,
  currentLineRank,
  currentRequestSignal,
  LINE_RANKS,
  type LineRank,
  type RequestDeadline,
  RequestDeadlineExceededError,
} from "./request-deadline.ts";

export {
  currentDeadline,
  currentLineRank,
  LINE_RANKS,
  type LineRank,
  RequestDeadline,
  RequestDeadlineExceededError,
  runWithDeadline,
  runWithLineRank,
  runWithRequestSignal,
} from "./request-deadline.ts";

export interface PoolTimeouts {
  // Opening a new connection. A wait for a busy pool's client is bounded by
  // LINE_STALL_MS and the request deadline instead.
  readonly connectMs: number;
  // Server-side statement_timeout: Postgres cancels the statement itself.
  readonly statementMs: number;
  // Client-side fallback for a socket the server can no longer answer on;
  // later than statementMs so the server cancel is the one that normally
  // fires and the statement does not keep running behind a dead request.
  readonly queryMs: number;
}

// For the one-shot jobs (scheduler, reconciler): the API's numbers. Against
// a frozen database a scheduler pass then waits connectMs + queryMs on the
// statement that fails and queryMs on the pass-lock unlock, about 45s, which
// the scheduler loop's pass timeout must stay above.
export const JOB_POOL_TIMEOUTS: PoolTimeouts = {
  connectMs: 5_000,
  statementMs: 10_000,
  queryMs: 20_000,
};

// pg's query_timeout only rejects the caller's promise: the client stays
// busy on a socket the server never answered, so drizzle's ROLLBACK after a
// failed transaction waits another full query_timeout and the client then goes
// back to the pool still poisoned. Dropping the socket the moment the read
// timeout fires fails every queued statement immediately and marks the client
// not queryable, which makes pg-pool discard it on release.
const QUERY_READ_TIMEOUT = "Query read timeout";
const CONNECTION_ENDED = "Connection ended under its holder";

// PostgreSQL plans a statement again each time it is sent, and for the largest
// (who may see a session, 18,000 characters) that takes about ten times as long
// as running it. A statement with a name is parsed once per connection, and
// after five runs its plan is reused unless planning for the values at hand
// looks cheaper. Only the plan is kept: every run reads the rows as they are.
export const KEPT_FROM_CHARS = 2_000;

// What one connection keeps, in characters of statement text: the server holds
// about 130 bytes for each, so some 26 MB. At most 100 statements, and a text
// that differs by its values pushes older ones out instead of piling up.
export let KEPT_CHARS = 200_000;
// Throwaway: the measure compares other limits.
export const measureWith = (chars: number, connections: number) => {
  KEPT_CHARS = chars;
  KEEPING_CONNECTIONS = connections;
};

// How many connections of one pool keep statements at a time, so a process
// takes some 210 MB of the server at most however large its pool grows. The
// others send theirs as before. Not a smaller share for each instead: one that
// does not hold what a request sends pushes out each statement before its next
// use.
export let KEEPING_CONNECTIONS = 8;

// "cached plan must not change result type"
const RESULT_TYPE_CHANGED = "0A000";

// pg-pool opens each client with the pool's own options, so the clients of a
// pool share the set of those that keep statements.
type KeepingConfig = PoolConfig & { keeping?: Set<Client> };

// pg's own, which its types leave out.
interface ClientInternals {
  processID: number;
  activeQuery: unknown;
  queryQueue: unknown[];
  connection: {
    parsedStatements: Record<string, string>;
    close(statement: { type: "S"; name: string }): void;
  };
}

/**
 * Whether the statement's own result has a `*`. A column added to the table
 * changes that result, which PostgreSQL refuses to a kept statement, and the
 * refusal ends the transaction it ran in. One inside parentheses does not
 * reach the result.
 */
export function returnsStar(text: string): boolean {
  let outer = text;
  for (let before = ""; before !== outer; ) {
    before = outer;
    outer = outer.replace(/\([^()]*\)/g, " ");
  }
  return outer.includes("*");
}

/** The named statements of one connection, least recently used first. */
class KeptStatements {
  private readonly names = new Map<string, string>();
  private chars = 0;
  private made = 0;

  constructor(private readonly client: ClientInternals) {}

  /** The name to send `text` under, or undefined to send it without one. */
  nameFor(text: string): string | undefined {
    const kept = this.names.get(text);
    if (kept !== undefined) {
      this.names.delete(text);
      this.names.set(text, kept);
      return kept;
    }
    if (
      text.length < KEPT_FROM_CHARS ||
      text.length > KEPT_CHARS ||
      returnsStar(text)
    ) {
      return undefined;
    }
    for (const oldest of this.names.keys()) {
      if (this.chars + text.length <= KEPT_CHARS) break;
      // A statement still in line would be sent under a closed name.
      if (this.client.activeQuery || this.client.queryQueue.length > 0) {
        return undefined;
      }
      this.drop(oldest);
    }
    const name = `kept_${++this.made}`;
    this.names.set(text, name);
    this.chars += text.length;
    return name;
  }

  drop(text: string): void {
    const name = this.names.get(text);
    if (name === undefined) return;
    this.names.delete(text);
    this.chars -= text.length;
    delete this.client.connection.parsedStatements[name];
    // Unlike DEALLOCATE, no error for a name the server does not have, and it
    // works in a transaction that failed.
    this.client.connection.close({ type: "S", name });
  }
}

interface Checkout {
  readonly release: (error?: Error) => void;
  done: boolean;
  unhold?: () => void;
}

export class EvictOnReadTimeoutClient extends Client {
  private checkout: Checkout | undefined;
  private evicted = false;
  /** Those of its pool that keep statements, until this one has asked to. */
  private keeping: Set<Client> | undefined;
  private kept: KeptStatements | undefined;

  constructor(...args: ConstructorParameters<typeof Client>) {
    super(...args);
    this.keeping = (args[0] as KeepingConfig | undefined)?.keeping;
    // pg-pool takes its idle listener off at checkout, so a backend that dies
    // while a caller holds the client between statements — a DB restart, an
    // admin kill — would be an uncaught "error" that takes the process down.
    // Nothing is lost by swallowing it: pg marks the client not queryable, the
    // holder's next statement fails with a connection error (503 in the API),
    // and pg-pool discards the client on release. Not logged here: the
    // holder sees the failure, and a pass lock watches for it on its own.
    this.on("error", () => {});
    // drizzle-orm 0.45.2's NodePgSession.transaction awaits BEGIN before the
    // try/finally that releases, so a holder whose BEGIN fails never hands
    // its client back and pg-pool counts the dead client for good: a pool's
    // worth of them and every checkout times out until the process restarts.
    // A connection that has ended can do nothing more for its holder, so the
    // client returns itself, as evict() does for a timeout; the holder's own
    // release() is then a no-op. Only an open checkout is handed back: an idle
    // client that ends is pg-pool's to remove. Drop this once drizzle
    // releases after a failed BEGIN.
    this.once("end", () => {
      this.checkout?.release(new Error(CONNECTION_ENDED));
    });
  }

  // pg-pool assigns release() on every checkout and throws if it is called
  // twice. Eviction hands the client back itself (drizzle runs BEGIN before
  // the try/finally that releases, so a timed-out BEGIN would otherwise leak
  // the slot for good), and the caller's own release() must then be a no-op.
  // Each checkout gets its own handle: one captured during an earlier
  // checkout must not release the client from under its next holder.
  set release(fn: ((error?: Error) => void) | undefined) {
    if (!fn) {
      this.checkout = undefined;
      return;
    }
    const checkout: Checkout = {
      release: (error?: Error) => {
        if (checkout.done) {
          return;
        }
        checkout.done = true;
        checkout.unhold?.();
        fn(error);
      },
      done: false,
    };
    this.checkout = checkout;
  }

  get release(): (error?: Error) => void {
    return this.checkout?.release ?? (() => {});
  }

  // Checked out under a request deadline: evicted if the deadline expires
  // while this checkout is still open.
  holdFor(deadline: RequestDeadline): void {
    const checkout = this.checkout;
    if (checkout && !checkout.done) {
      checkout.unhold = deadline.hold(() =>
        this.evict(new RequestDeadlineExceededError()),
      );
    }
  }

  /**
   * Keeps large statements from here on, if this connection is one server
   * session. A pooler hands each transaction to any of its server connections,
   * where the statement was never parsed, and gives its clients a process
   * number of its own; PostgreSQL gives the one it answers with.
   */
  private startKeeping(keeping: Set<Client>): void {
    this.keeping = undefined;
    keeping.add(this);
    this.once("end", () => keeping.delete(this));
    const internals = this as unknown as ClientInternals;
    super.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid",
      (error, result) => {
        if (!error && result.rows[0]?.pid === internals.processID) {
          this.kept = new KeptStatements(internals);
        } else {
          keeping.delete(this);
        }
      },
    );
  }

  private failed(error: unknown, text: string | undefined): void {
    if (
      text !== undefined &&
      (error as { code?: unknown } | null)?.code === RESULT_TYPE_CHANGED
    ) {
      this.kept?.drop(text);
    }
    this.evictOnReadTimeout(error);
  }

  private evictOnReadTimeout(error: unknown): void {
    if (error instanceof Error && error.message === QUERY_READ_TIMEOUT) {
      this.evict(error);
    }
  }

  private evict(error: Error): void {
    if (this.evicted) {
      return;
    }
    this.evicted = true;
    // Flag the client unusable now so pg-pool removes it rather than parking
    // it idle, and so end() takes its destroy-the-socket path instead of
    // asking a server that no longer answers to say goodbye.
    (this as unknown as { _queryable: boolean })._queryable = false;
    // end(), not a bare socket destroy: an ending client fails the queued
    // statements with "Connection terminated" and emits no "error". pg-pool's
    // idle listener stamps any error it sees with `err.client` — password
    // included — and that same object is what the queued callers get, which a
    // job that crashes on it then prints.
    void this.end();
    this.release(error);
  }

  // pg's overloads (callback or promise, text or config) all funnel through
  // here; only the failure path is wrapped, so the return shape is unchanged.
  override query(...args: unknown[]): never {
    const deadline = currentDeadline();
    if (deadline) {
      const remaining = deadline.remainingMs();
      if (remaining <= 0) {
        // The client may be mid-transaction for a request that has already
        // answered; it must not go back to the pool, nor run anything more.
        const error = new RequestDeadlineExceededError();
        this.evict(error);
        const last = args[args.length - 1];
        if (typeof last === "function") {
          process.nextTick(() => last(error));
          return undefined as never;
        }
        return Promise.reject(error) as never;
      }
      // pg reads query_timeout per statement, so the read timeout that
      // already evicts a stuck client now also fires at the deadline.
      args[0] = withReadTimeout(
        args[0],
        Math.min(Math.ceil(remaining), this.configuredReadTimeoutMs()),
      );
    }
    const text = statementText(args[0]);
    // Asked ahead of the first large statement, which still goes without a
    // name, and not as the connection opens: a server that takes connections
    // and answers nothing would hold up the opening.
    if (
      this.keeping !== undefined &&
      this.keeping.size < KEEPING_CONNECTIONS &&
      text !== undefined &&
      text.length >= KEPT_FROM_CHARS
    ) {
      this.startKeeping(this.keeping);
    }
    const name = text === undefined ? undefined : this.kept?.nameFor(text);
    if (name !== undefined) {
      args[0] =
        typeof args[0] === "string"
          ? { text, name }
          : { ...(args[0] as object), name };
    }
    const last = args[args.length - 1];
    if (typeof last === "function") {
      args[args.length - 1] = (error: unknown, result: unknown) => {
        this.failed(error, text);
        last(error, result);
      };
      return (super.query as (...a: unknown[]) => never)(...args);
    }
    const pending = (super.query as (...a: unknown[]) => unknown)(...args);
    if (pending instanceof Promise) {
      return pending.catch((error: unknown) => {
        this.failed(error, text);
        throw error;
      }) as never;
    }
    return pending as never;
  }

  private configuredReadTimeoutMs(): number {
    const configured = (
      this as unknown as { connectionParameters: { query_timeout?: number } }
    ).connectionParameters.query_timeout;
    return configured && configured > 0 ? configured : Number.POSITIVE_INFINITY;
  }
}

// Undefined for a Submittable, and for a statement its caller named.
function statementText(config: unknown): string | undefined {
  if (typeof config === "string") return config;
  const { submit, name, text } = (config ?? {}) as Record<string, unknown>;
  return submit === undefined && !name && typeof text === "string"
    ? text
    : undefined;
}

function withReadTimeout(config: unknown, ms: number): unknown {
  if (typeof config === "string") {
    return { text: config, query_timeout: ms };
  }
  if (config === null || typeof config !== "object") {
    // pg throws its own TypeError for these.
    return config;
  }
  if (typeof (config as { submit?: unknown }).submit === "function") {
    // A Submittable (cursor, stream) is the object pg drives; it cannot be
    // copied.
    (config as { query_timeout?: number }).query_timeout = ms;
    return config;
  }
  return { ...config, query_timeout: ms };
}

type ConnectCallback = (
  error: Error | undefined,
  client?: PoolClient,
  release?: (error?: Error) => void,
) => void;

// How long a line of waiters may go without one of them getting a
// connection before the pool gives up on all of them. A line that moves is
// a busy database and every waiter gets its turn, however long the line;
// one that does not is a database that stopped answering, or holders that
// each wait on a second connection the pool will never free.
export const LINE_STALL_MS = 5_000;

export class ConnectionLineStalledError extends AppError {
  constructor() {
    super("unavailable", "No pooled connection came free for the waiting line");
  }
}

export interface LinePlace {
  readonly rank: LineRank;
  // When it is read to have lined up, on performance.now()'s clock.
  readonly since: number;
}

// The rank a place is read at `now`. One of the rest that has waited longer
// than a line may stand still is read as a person's, so people who keep the
// line moving cannot hold it back for good; it still never goes ahead of
// the work that finishes what is running.
function rankAt(place: LinePlace, now: number): LineRank {
  return place.rank === "other" && now - place.since > LINE_STALL_MS
    ? "person"
    : place.rank;
}

// The line's one order: by rank as read at `now`, then by when each lined
// up. The line is searched with it each time a place comes free, never kept
// sorted. Equal places keep arrival order.
export function goesFirstInLine(
  a: LinePlace,
  b: LinePlace,
  now: number,
): boolean {
  const byRank =
    LINE_RANKS.indexOf(rankAt(a, now)) - LINE_RANKS.indexOf(rankAt(b, now));
  return byRank !== 0 ? byRank < 0 : a.since < b.since;
}

interface Waiter extends LinePlace {
  readonly admit: () => void;
  readonly refuse: (error: Error) => void;
}

// Lets in at most `max` checkouts and lines the rest up in front of
// pg-pool, so pg-pool never queues and its connectionTimeoutMillis bounds
// only the opening of a new connection.
class DeadlinePool extends Pool {
  private admitted = 0;
  private readonly line: Waiter[] = [];
  private stall: ReturnType<typeof setTimeout> | undefined;

  constructor(
    config: PoolConfig,
    private readonly onWait: ((ms: number) => void) | undefined,
  ) {
    super(config);
    // pg's typings declare waitingCount a field, so the class body cannot
    // override pg-pool's getter; the line is part of what is waiting.
    const queued = () =>
      Reflect.get(Pool.prototype, "waitingCount", this) as number;
    Object.defineProperty(this, "waitingCount", {
      get: () => this.line.length + queued(),
    });
    // pg-pool emits one "release" per client it handed out, however the
    // client came back: its holder, an eviction, a connection that ended.
    this.on("release", () => this.handBack());
  }

  override connect(...args: unknown[]): never {
    const callback =
      typeof args[0] === "function" ? (args[0] as ConnectCallback) : undefined;
    const deadline = currentDeadline();
    // A continuation runs in the caller's context, so a waiter let in from
    // inside whichever caller released a client keeps its own deadline (or
    // none) rather than the releaser's.
    const checkout = this.turn(deadline).then(() =>
      deadline ? this.connectWithin(deadline) : this.connectAdmitted(),
    );
    if (!callback) {
      return checkout as never;
    }
    checkout.then(
      (client) => callback(undefined, client, client.release),
      (error: Error) => callback(error),
    );
    return undefined as never;
  }

  // Once ending, pg-pool refuses every checkout with a plain error (a 500
  // in the API), so a line it can no longer let in is turned away now, as
  // the stall clock would, and the end waits only on the clients out.
  override end(...args: unknown[]): never {
    clearTimeout(this.stall);
    this.stall = undefined;
    for (const waiter of this.line.splice(0)) {
      waiter.refuse(new ConnectionLineStalledError());
    }
    return (super.end as (...a: unknown[]) => never)(...args);
  }

  private turn(deadline: RequestDeadline | undefined): Promise<void> {
    const signal = currentRequestSignal();
    if (deadline && deadline.remainingMs() <= 0) {
      return Promise.reject(new RequestDeadlineExceededError());
    }
    if (this.ending) {
      return Promise.reject(new ConnectionLineStalledError());
    }
    if (this.line.length === 0 && this.admitted < this.options.max) {
      this.admitted += 1;
      this.onWait?.(0);
      return Promise.resolve();
    }
    // A client that already hung up is refused only a place in line; a free
    // connection is still handed out.
    if (signal?.aborted) {
      return Promise.reject(new RequestDeadlineExceededError());
    }
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unhold: (() => void) | undefined;
      const done = () => {
        clearTimeout(timer);
        unhold?.();
        signal?.removeEventListener("abort", out);
        this.onWait?.(performance.now() - waiter.since);
      };
      const waiter: Waiter = {
        rank: currentLineRank(),
        since: performance.now(),
        admit: () => {
          done();
          resolve();
        },
        refuse: (error) => {
          done();
          reject(error);
        },
      };
      // Out at the deadline, at once when the request answers without its
      // handler, and at once when its client hangs up: a connection handed
      // to a request nobody waits on is one the line behind it waited for.
      const out = () => {
        if (this.leave(waiter)) {
          waiter.refuse(new RequestDeadlineExceededError());
        }
      };
      this.line.push(waiter);
      if (this.line.length === 1) {
        this.restartStallClock();
      }
      signal?.addEventListener("abort", out);
      if (deadline) {
        timer = setTimeout(out, deadline.remainingMs());
        unhold = deadline.hold(out);
      }
    });
  }

  private leave(waiter: Waiter): boolean {
    const at = this.line.indexOf(waiter);
    if (at < 0) {
      return false;
    }
    this.line.splice(at, 1);
    if (this.line.length === 0) {
      this.restartStallClock();
    }
    return true;
  }

  private handBack(): void {
    this.admitted -= 1;
    let moved = false;
    const now = performance.now();
    while (this.line.length > 0 && this.admitted < this.options.max) {
      let first = 0;
      for (let at = 1; at < this.line.length; at++) {
        if (
          goesFirstInLine(
            this.line[at] as Waiter,
            this.line[first] as Waiter,
            now,
          )
        ) {
          first = at;
        }
      }
      const [next] = this.line.splice(first, 1) as [Waiter];
      this.admitted += 1;
      moved = true;
      next.admit();
    }
    if (moved) {
      this.restartStallClock();
    }
  }

  // Runs while the line has waiters, from when it formed or last moved.
  private restartStallClock(): void {
    clearTimeout(this.stall);
    this.stall = undefined;
    if (this.line.length === 0) {
      return;
    }
    this.stall = setTimeout(() => {
      this.stall = undefined;
      for (const waiter of this.line.splice(0)) {
        waiter.refuse(new ConnectionLineStalledError());
      }
    }, LINE_STALL_MS);
    this.stall.unref?.();
  }

  // pg-pool's checkout for a caller already let in. A client it hands out
  // gives the place back through "release"; a failure hands none out.
  private pgConnect(done: ConnectCallback): void {
    (super.connect as (callback: ConnectCallback) => void)(
      (error, client, release) => {
        if (error || !client) {
          this.handBack();
        }
        done(error, client, release);
      },
    );
  }

  private connectAdmitted(): Promise<PoolClient> {
    return new Promise((resolve, reject) => {
      this.pgConnect((error, client) => {
        if (error || !client) {
          reject(error ?? new Error("pg-pool returned no client"));
          return;
        }
        resolve(client);
      });
    });
  }

  // The wait for a client ends at the deadline too. A client that turns up
  // afterwards goes straight back, untouched: evicting it on the late
  // request's first statement instead would, under saturation, let every
  // expired waiter destroy a healthy connection.
  private connectWithin(deadline: RequestDeadline): Promise<PoolClient> {
    const remaining = deadline.remainingMs();
    if (remaining <= 0) {
      this.handBack();
      return Promise.reject(new RequestDeadlineExceededError());
    }
    return new Promise((resolve, reject) => {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        reject(new RequestDeadlineExceededError());
      }, remaining);
      this.pgConnect((error, client, release) => {
        clearTimeout(timer);
        if (late) {
          release?.();
          return;
        }
        if (error || !client) {
          reject(error ?? new Error("pg-pool returned no client"));
          return;
        }
        if (client instanceof EvictOnReadTimeoutClient) {
          client.holdFor(deadline);
        }
        resolve(client);
      });
    });
  }
}

// What pg dials through (the `stream` option): a plain socket whose hostname
// connect resolves with lookupEveryTime, so a restarted postgres is found at
// its new address. pg calls connect(port, host), or
// connect(path) for a Unix socket, which needs no lookup.
export class LookupEveryTimeSocket extends Socket {
  override connect(...args: unknown[]): this {
    const [port, host] = args;
    if (args.length === 2 && typeof host === "string") {
      return super.connect({
        port: Number(port),
        host,
        lookup: lookupEveryTime,
      });
    }
    return (super.connect as (...a: unknown[]) => this)(...args);
  }
}

export function lookupEveryTimeStream(): LookupEveryTimeSocket {
  return new LookupEveryTimeSocket();
}

// pg's own default. The connection budget across roles is in
// apps/docs/content/docs/run-server/self-hosting/reference/database.mdx; a role that never runs statements side by side
// takes less.
export const DEFAULT_POOL_MAX = 10;

// The reconciler and slack roles run their passes one statement at a time.
// The rest is headroom, not concurrency they use. The scheduler sizes its own:
// its starts at the provider run side by side.
export const SEQUENTIAL_ROLE_POOL_MAX = 4;

// A heartbeat stuck behind another transaction's session row would spend the
// worker's whole lease waiting; failing fast lets it send the next beat while
// a renewal can still land.
export const HEARTBEAT_LOCK_TIMEOUT_MS = 2_000;

// Taken out of the API's connections, not added to them: each carries one
// heartbeat batch statement at a time.
export const HEARTBEAT_CONNECTIONS = 2;

// A beat whose rows are free waits for the batch running on a heartbeat
// connection, then goes in the next: each a connection wait and at most this
// long a statement, inside the time a worker allows a beat before it gives
// its lease up (apps/control-host/src/api/pool.test.ts sums them). A beat
// whose rows another transaction holds is outside that sum: skipped, it goes
// once more at once, then waits in line for a batch a fresh beat starts,
// bounded only by the worker's own request timeout.
export const HEARTBEAT_BATCH_STATEMENT_MS = 2_000;

export function createEnforcedPool(
  connectionString: string,
  logger: StructuredLogger,
  name: string,
  timeouts: PoolTimeouts,
  {
    // Every transaction starts read only, so the database refuses a write a
    // reader should never make.
    readOnly = false,
    max = DEFAULT_POOL_MAX,
    // How long any statement on these connections waits for a row lock.
    lockTimeoutMs,
    // Reuses the plans of large statements (KEPT_FROM_CHARS), for a role that
    // sends the same ones over and over.
    keepStatements = false,
    // Told how long each checkout stood in the pool's line, 0 for one that
    // found a connection free, whether or not it got one in the end.
    onWait,
  }: {
    readOnly?: boolean;
    max?: number;
    lockTimeoutMs?: number;
    keepStatements?: boolean;
    onWait?: (ms: number) => void;
  } = {},
): Pool {
  const config = enforcedConfig(connectionString, timeouts, name);
  const settings = [
    ...(readOnly ? ["-c default_transaction_read_only=on"] : []),
    ...(lockTimeoutMs === undefined
      ? []
      : [`-c lock_timeout=${Math.trunc(lockTimeoutMs)}`]),
  ];
  return watchIdleErrors(
    new DeadlinePool(
      {
        ...config,
        max,
        ...(keepStatements ? { keeping: new Set() } : {}),
        ...(settings.length > 0
          ? {
              options: [config.options, ...settings].filter(Boolean).join(" "),
            }
          : {}),
      } as KeepingConfig,
      onWait,
    ),
    logger,
    name,
  );
}

// No transaction waits on anything but its own statements (as audited), but
// for a deletion of agent memory, whose record is stored within 4 s
// (DELETION_RECORD_WRITE_MS). One left idle this long belongs to a holder
// that has stopped:
// the server ends that session and its row locks go with it.
export const IDLE_IN_TRANSACTION_MS = 30_000;

/**
 * Ends the name of every connection of a release that reads model calls moved
 * to object storage. No call is moved while a connection without it is there
 * (movedCallsUnread), so it stays for as long as a release from before it may
 * be rolled back to.
 */
export const READS_MOVED_CALLS = "+moved-calls";

/** The connection each api has for as long as it runs. */
export const API_LISTENER = "werft:api-listen";

// pg parses connectionString last, so `?statement_timeout=0&query_timeout=0`
// in DATABASE_URL would silently switch the limits off. Parse the URL here
// and lay the limits over it instead.
export function enforcedConfig(
  connectionString: string,
  timeouts: PoolTimeouts,
  // pg_stat_activity and the server log tell the roles apart by it.
  name: string,
): PoolConfig {
  const parsed = readAsDriver(connectionString);
  return {
    ...parsed,
    Client: EvictOnReadTimeoutClient,
    stream: lookupEveryTimeStream,
    connectionTimeoutMillis: timeouts.connectMs,
    statement_timeout: timeouts.statementMs,
    query_timeout: timeouts.queryMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
    application_name: `${parsed.application_name ?? `werft:${name}`}${READS_MOVED_CALLS}`,
  };
}

/**
 * `connectionString` as the driver reads it, with nothing left for it to
 * read again. A `connectionString` parameter is one pg parses once more
 * over the whole config it is handed, whatever was laid over the URL: the
 * limits, the role's name, a reader's read-only option. It is parsed here
 * instead, once and over the rest as pg does, and the parameter is dropped
 * (one inside it too, which pg never reads).
 */
function readAsDriver(connectionString: string): PoolConfig {
  const outer = parseIntoClientConfig(connectionString);
  const read: Record<string, unknown> = outer.connectionString
    ? Object.assign({}, outer, parse(outer.connectionString))
    : { ...outer };
  delete read.connectionString;
  return read;
}

/**
 * The host the driver connects to for `connectionString`, read as pg
 * reads it: a `host` query parameter over the URL's own host, and a
 * `connectionString` parameter parsed once more over both. Text that is
 * no URL is read the same way, into whatever host the parser makes of it.
 * Null when it names none (the driver's default is then the host) or names
 * a socket directory.
 */
export function connectionHost(connectionString: string): string | null {
  let host: unknown;
  try {
    const config = parseIntoClientConfig(connectionString);
    host = config.connectionString
      ? parse(config.connectionString).host
      : config.host;
  } catch {
    return null;
  }
  if (typeof host !== "string" || host === "" || host.startsWith("/")) {
    return null;
  }
  return host;
}

/**
 * The password the driver sends for `connectionString`, read as pg reads
 * it: a `password` query parameter over the URL's own, decoded. Undefined
 * when it names none, and pg then sends PGPASSWORD.
 */
export function connectionPassword(
  connectionString: string,
): string | undefined {
  try {
    const { password } = readAsDriver(connectionString);
    return typeof password === "string" && password !== ""
      ? password
      : undefined;
  } catch {
    return undefined;
  }
}

// pg-pool emits "error" for a pooled client whose socket failed: an idle
// backend that went away, or a client we evicted above whose socket error
// lands after release. With no listener that is an uncaught exception and the
// process dies on a database restart instead of failing the one request or pass.
export function watchIdleErrors(
  pool: Pool,
  logger: StructuredLogger,
  name: string,
): Pool {
  pool.on("error", (error) => {
    logger.warn("Pooled database connection dropped", {
      pool: name,
      error_name: error.name,
      // Not `error_message`: the logger drops any *message* key as a body.
      error: error.message,
      code: (error as { code?: string }).code ?? null,
    });
  });
  return pool;
}

// Node socket errors that mean the database is out of reach, and the name
// resolution failures Bun reports for its host (lookupEveryTime strips the
// DNS_ prefix).
const SOCKET_ERROR_CODES = new Set([
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ETIMEOUT",
  "ESERVFAIL",
]);

// What pg raises without a code when the socket drops, a timeout fires, or a
// saturated pool cannot hand out a client (pg/lib/client.js, pg-pool/index.js).
// No connection within connectMs: a new one not open in time, or, in a pool
// that is no DeadlinePool, every pooled client busy past the wait.
const PG_POOL_WAIT_MESSAGES =
  /^(timeout exceeded when trying to connect|timeout expired|Connection terminated due to connection timeout)/;
const PG_READ_TIMEOUT_MESSAGE = /^Query read timeout/;
const PG_CONNECTION_LOST_MESSAGES =
  /^(Connection terminated|Client has encountered a connection error|Client was closed and is not queryable)/;

export type ConnectionFailureKind =
  | "pool_wait"
  | "line_stalled"
  | "connection_lost"
  | "read_timeout";

// In the order the messages are tried.
const PG_MESSAGE_KINDS: readonly (readonly [RegExp, ConnectionFailureKind])[] =
  [
    [PG_POOL_WAIT_MESSAGES, "pool_wait"],
    [PG_READ_TIMEOUT_MESSAGE, "read_timeout"],
    [PG_CONNECTION_LOST_MESSAGES, "connection_lost"],
  ];

/**
 * Which way one link of a cause chain says the connection is gone, or null:
 * a 08xxx connection exception, a node socket error, or one of pg's
 * code-less connection failures. Callers walk the chain themselves (Drizzle
 * and pg-pool both wrap the driver's error) and add the SQLSTATEs their own
 * policy counts.
 */
export function connectionFailureKind(
  error: unknown,
): ConnectionFailureKind | null {
  const { code, syscall } = (error ?? {}) as {
    code?: unknown;
    syscall?: unknown;
  };
  if (
    // A failed lookup of the host, whatever code the resolver gives it: a
    // node whose DNS is not up yet answers ENOTIMP.
    syscall === "getaddrinfo" ||
    (typeof code === "string" &&
      (code.startsWith("08") ||
        code.startsWith("ECONN") ||
        SOCKET_ERROR_CODES.has(code)))
  ) {
    return "connection_lost";
  }
  if (error instanceof ConnectionLineStalledError) return "line_stalled";
  if (!(error instanceof Error)) return null;
  for (const [pattern, kind] of PG_MESSAGE_KINDS) {
    if (pattern.test(error.message)) return kind;
  }
  return null;
}

export function isConnectionFailure(error: unknown): boolean {
  return connectionFailureKind(error) !== null;
}
