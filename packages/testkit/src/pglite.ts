import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { messages, PGlite, type Transaction } from "@electric-sql/pglite";
import { migrate } from "@werft-ai/db/migrate";
import { drizzle } from "drizzle-orm/pglite";
import { DEFAULT_AGENT_BUDGETS_SQL } from "./agent-budgets.ts";
import { keepLongPlans } from "./pglite-plans.ts";

const migrationsFolder = join(import.meta.dir, "..", "..", "db", "migrations");

// Beside what else is made from this checkout and goes with it.
const CACHE_FOLDER = join(
  import.meta.dir,
  "../../../node_modules/.cache/werft-pglite",
);

let migrated: Promise<Blob> | undefined;

/** The files outside the migrations that decide what a migrated database holds. */
export interface KeySources {
  readonly migrate: string;
  readonly journal: string;
  readonly pglitePackage: string;
}

export function keySources(): KeySources {
  const path = (specifier: string) =>
    fileURLToPath(import.meta.resolve(specifier));
  const migrate = path("@werft-ai/db/migrate");
  return {
    migrate,
    journal: join(dirname(migrate), "migration-journal.ts"),
    pglitePackage: join(
      dirname(path("@electric-sql/pglite")),
      "..",
      "package.json",
    ),
  };
}

/**
 * Names the migrated data directory by what produced it: every migration,
 * the code that reads and applies them and the PGlite build under it. Nothing
 * else decides whether a file left by an earlier process is still the right
 * one.
 */
export function cacheKey(sources: KeySources = keySources()): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(migrationsFolder).sort()) {
    if (name.endsWith(".sql")) {
      hash.update(name).update(readFileSync(join(migrationsFolder, name)));
    }
  }
  hash.update(readFileSync(join(migrationsFolder, "baseline.json")));
  for (const file of Object.values(sources)) hash.update(readFileSync(file));
  return hash.digest("hex").slice(0, 16);
}

const sum = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * The cached data directory, or nothing when there is none worth trusting.
 * The record beside it holds the length and hash of the finished file and is
 * written last, so a file that was cut short, half written or replaced by
 * another process's does not match it. The bytes are read in full, so the
 * file being removed later cannot fail a caller that already holds them.
 */
async function readCached(path: string): Promise<Blob | undefined> {
  try {
    const [recorded, bytes] = await Promise.all([
      Bun.file(`${path}.done`).text(),
      Bun.file(path).bytes(),
    ]);
    const [length, hash] = recorded.trim().split(" ");
    if (bytes.length === Number(length) && sum(bytes) === hash) {
      return new Blob([bytes]);
    }
  } catch {
    // Missing, unreadable or gone mid-read: migrate instead.
  }
  return undefined;
}

/**
 * Keeps `dump` for later processes in place of what other migrations made; a
 * cache that cannot be written is skipped.
 */
async function writeCached(path: string, dump: Blob): Promise<void> {
  const parts = [`${path}.${process.pid}`, `${path}.done.${process.pid}`];
  try {
    const bytes = await dump.bytes();
    mkdirSync(dirname(path), { recursive: true });
    // Renamed into place so a process reading the file never sees half of it.
    await Bun.write(parts[0] as string, bytes);
    renameSync(parts[0] as string, path);
    writeFileSync(parts[1] as string, `${bytes.length} ${sum(bytes)}`);
    renameSync(parts[1] as string, `${path}.done`);
    for (const name of readdirSync(dirname(path))) {
      if (/\.tar(\.done)?$/.test(name) && !name.startsWith(basename(path))) {
        rmSync(join(dirname(path), name), { force: true });
      }
    }
  } catch {
    for (const part of parts) {
      try {
        rmSync(part, { force: true });
      } catch {
        // A directory that cannot be written cannot be cleaned either.
      }
    }
  }
}

export async function migratedDataDir(
  dir: string = CACHE_FOLDER,
  key: string = cacheKey(),
): Promise<Blob> {
  const path = join(dir, `werft-pglite-${key}.tar`);
  const cached = await readCached(path);
  if (cached) return cached;
  const base = new PGlite();
  try {
    await migrate(drizzle(base), { migrationsFolder });
    // The dump is of a running server. Without this, every copy replays the
    // migrations' WAL when it starts, which is 40% of its start.
    await base.exec("CHECKPOINT");
    const dump = await base.dumpDataDir("none");
    await writeCached(path, dump);
    return dump;
  } finally {
    await base.close();
  }
}

type Fields = Record<string, unknown>;

/** A file, directory, device or pipe of Emscripten's in-memory file system. */
interface FsNode extends Fields {
  name: string;
  parent: FsNode;
  /** The next node in the same slot of the name table. */
  name_next?: FsNode;
  /** The bytes of a file, or the nodes of a directory by name. */
  contents?: Uint8Array | Record<string, FsNode> | null;
  pipe?: { buckets: Fields[] };
}

interface FsStream extends Fields {
  node: FsNode;
  shared: Fields;
}

/** Everything Emscripten's in-memory file system keeps between two calls. */
interface FsState {
  root: FsNode;
  nameTable: (FsNode | undefined)[];
  streams: (FsStream | undefined)[];
  nextInode: number;
  currentPath: string;
  open(path: unknown, ...rest: unknown[]): unknown;
}

const HEAP_CHUNK = 64 * 1024;
const NO_BYTES = new Uint8Array(HEAP_CHUNK);

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

const childrenOf = (directory: FsNode) =>
  directory.contents as Record<string, FsNode>;

/** Every node that has a name, which is all but pipes and removed files. */
function namedNodes(fs: FsState): FsNode[] {
  const nodes: FsNode[] = [];
  for (const first of fs.nameTable) {
    for (let node = first; node; node = node.name_next) nodes.push(node);
  }
  return nodes;
}

/**
 * Remembers the whole state of an idle PGlite and returns what puts it back.
 *
 * PostgreSQL runs here as one WebAssembly process, so all it knows is in two
 * places: the module's memory (settings, role, prepared statements, locks,
 * caches, the open transaction) and the in-memory files (tables, sequences,
 * catalogs, roles, WAL). Both go back byte for byte, whatever was run in
 * between, so nothing has to be listed to be reset.
 *
 * It cannot put back a library loaded since (`watchLibraries`): that stays
 * linked into the module, outside those two.
 */
function remember(client: PGlite): () => void {
  const wasm = client.Module;
  const fs = wasm.FS as unknown as FsState;

  const heap: Uint8Array[] = [];
  for (let at = 0; at < wasm.HEAPU8.length; at += HEAP_CHUNK) {
    const chunk = wasm.HEAPU8.subarray(at, at + HEAP_CHUNK);
    heap.push(sameBytes(chunk, NO_BYTES) ? NO_BYTES : chunk.slice());
  }

  const { nextInode, currentPath } = fs;
  const nameTable = [...fs.nameTable];
  const streams = fs.streams.map(
    (stream) =>
      stream && {
        stream,
        fields: { ...stream },
        shared: { ...stream.shared },
      },
  );
  const named = new Set(namedNodes(fs));
  // A pipe or a file removed while open is reachable only from its streams.
  const opened = fs.streams.flatMap((stream) => stream?.node ?? []);
  const nodes = new Map(
    [...named, ...opened].map((node) => {
      const { contents, pipe } = node;
      const bytes = contents instanceof Uint8Array ? contents.slice() : null;
      const buckets = pipe?.buckets.map((bucket) => ({ ...bucket }));
      return [node, { fields: { ...node }, bytes, buckets }];
    }),
  );

  /** Whether `node` is where it was, under the name it had. */
  const inPlace = (node: FsNode) => {
    const kept = nodes.get(node)?.fields;
    return kept?.name === node.name && kept.parent === node.parent;
  };

  return () => {
    // Memory that grew since stays, empty, as if there had been more of it
    // from the start.
    for (let at = 0; at < wasm.HEAPU8.length; at += HEAP_CHUNK) {
      const bytes = heap[at / HEAP_CHUNK] ?? NO_BYTES;
      const chunk = wasm.HEAPU8.subarray(at, at + HEAP_CHUNK);
      if (!sameBytes(chunk, bytes)) chunk.set(bytes);
    }
    // Directories are corrected by the names that changed: walking one that
    // holds a thousand numbered files takes longer than all the rest.
    const found = new Set(namedNodes(fs));
    const moved = [...found].filter((node) => !inPlace(node));
    for (const node of moved) delete childrenOf(node.parent)[node.name];
    for (const [node, { fields, bytes, buckets }] of nodes) {
      const missing = named.has(node) && !(found.has(node) && inPlace(node));
      Object.assign(node, fields);
      if (missing) childrenOf(node.parent)[node.name] = node;
      const contents = node.contents as Uint8Array;
      if (bytes && !sameBytes(contents, bytes)) contents.set(bytes);
      if (node.pipe && buckets) {
        node.pipe.buckets = buckets.map((bucket) => ({ ...bucket }));
      }
    }
    Object.assign(fs, { nextInode, currentPath });
    fs.nameTable.splice(0, fs.nameTable.length, ...nameTable);
    fs.streams.length = 0;
    for (const kept of streams) {
      if (kept) {
        Object.assign(kept.stream, kept.fields);
        Object.assign(kept.stream.shared, kept.shared);
      }
      fs.streams.push(kept?.stream);
    }
  };
}

/** Tells whether `client` loaded a library from now on. */
function watchLibraries(client: PGlite): () => boolean {
  const fs = client.Module.FS as unknown as FsState;
  const open = fs.open;
  let loaded = false;
  fs.open = (path, ...rest) => {
    if (String(path).endsWith(".so")) loaded = true;
    return open(path, ...rest);
  };
  return () => loaded;
}

/** What a caller chooses of a database, and another may not be given. */
interface Kind {
  readonly agentBudgets: boolean;
  readonly replica: boolean;
}

/** An open database and what returns it to the state it was opened in. */
interface Opened {
  readonly client: PGlite;
  readonly kind: Kind;
  /** False when it cannot be: the database is of no more use. */
  putBack: () => Promise<boolean>;
}

/**
 * Shuts the database down. A test file keeps its lease in a variable until the
 * process ends, so the lease must not keep the copy `putBack` holds, nor the
 * WebAssembly memory it writes to: together a few hundred megabytes.
 */
function shutDown(opened: Opened): Promise<void> {
  opened.putBack = async () => false;
  return opened.client.close();
}

async function openMigrated(kind: Kind): Promise<Opened> {
  migrated ??= migratedDataDir();
  const client = new PGlite({ loadDataDir: await migrated });
  await client.waitReady;
  // Before the state is remembered: almost every test fires a trigger, and a
  // library loaded later would keep the database from being used again.
  await client.exec("LOAD 'plpgsql'");
  if (kind.agentBudgets) await client.exec(DEFAULT_AGENT_BUDGETS_SQL);
  if (kind.replica) await client.exec("SET session_replication_role = replica");
  const libraryLoaded = watchLibraries(client);
  let restore = remember(client);
  const plans = keepLongPlans(client);
  return {
    client,
    kind,
    putBack: async () => {
      if (libraryLoaded()) return false;
      restore();
      plans.forget();
      if (await plans.settle()) restore = remember(client);
      return true;
    },
  };
}

/**
 * The databases closed by their tests, the last one at the end. Two: some tests
 * hold two at a time, and each takes a few hundred megabytes.
 */
const idle: Opened[] = [];
const MOST_IDLE = 2;

/**
 * What a test may use of a database another test gets afterwards. Anything
 * else reaches state PGlite keeps outside the database (listeners, parsers,
 * the module itself), so a database it was used on is not used again.
 */
const REUSABLE_AFTER: ReadonlySet<PropertyKey> = new Set([
  "constructor",
  "describeQuery",
  "dumpDataDir",
  "exec",
  "isInTransaction",
  "query",
  "sql",
  "transaction",
  "waitReady",
]);

/**
 * `opened` for one test. Closing it hands the database back instead of
 * shutting it down, and from then on every call through this object fails as
 * on a closed PGlite, so a test that runs on past its end cannot reach the
 * database of the next one. What a test assigns to it (a spy) stays on this
 * object.
 */
function lease(opened: Opened): PGlite {
  const { client } = opened;
  let ended = false;
  let running = 0;
  let spent = false;
  let stopped = false;

  const close = async () => {
    if (ended) throw new Error("PGlite is closed");
    ended = true;
    if (stopped) {
      // It may not shut down either, which is nothing to the test it served.
      await shutDown(opened).catch(() => {});
    } else if (spent || running > 0 || client.isInTransaction()) {
      await shutDown(opened);
    } else {
      idle.push(opened);
      if (idle.length > MOST_IDLE) await shutDown(idle.shift() as Opened);
    }
  };

  /**
   * An engine that stopped halfway (a WebAssembly trap) answers wrongly from
   * then on, and `putBack` cannot tell or mend it: where its stack stood is in
   * neither the memory nor the files. All it leaves to see is an error that is
   * not one of PostgreSQL's answers.
   */
  const failed = (error: unknown) => {
    if (!(error instanceof messages.DatabaseError)) stopped = true;
  };

  /** `client.transaction`, whose handle runs statements and adds listeners. */
  const transaction = async (run: (tx: Transaction) => Promise<unknown>) => {
    // What `run` throws to roll back says nothing of the engine.
    let thrown: { error: unknown } | undefined;
    try {
      return await client.transaction(async (tx) => {
        const { listen } = tx;
        tx.listen = (...args) => {
          spent = true;
          return listen(...args);
        };
        for (const name of ["exec", "query", "sql", "rollback"] as const) {
          const method = tx[name] as (...args: unknown[]) => Promise<never>;
          tx[name] = async (...args: unknown[]) => {
            try {
              return await method(...args);
            } catch (error) {
              failed(error);
              throw error;
            }
          };
        }
        try {
          return await run(tx);
        } catch (error) {
          thrown = { error };
          throw error;
        }
      });
    } catch (error) {
      if (thrown?.error !== error) failed(error);
      throw error;
    }
  };

  const call = (method: (...args: never[]) => unknown, args: unknown[]) => {
    if (ended) return Promise.reject(new Error("PGlite is closed"));
    const result = method.apply(client, args as never[]);
    if (!(result instanceof Promise)) return result;
    running += 1;
    // A transaction has told its own errors from the engine's.
    if (method !== transaction) result.catch(failed);
    return result.finally(() => {
      running -= 1;
    });
  };

  return new Proxy({} as PGlite, {
    get(own, name) {
      if (Object.hasOwn(own, name)) return Reflect.get(own, name);
      if (name === "close" || name === Symbol.asyncDispose) return close;
      if (name === "closed") return ended || client.closed;
      if (name === "ready") return !ended && client.ready;
      const value =
        name === "transaction" ? transaction : Reflect.get(client, name);
      if (value === undefined || name === "constructor") return value;
      if (!REUSABLE_AFTER.has(name)) spent = true;
      return typeof value === "function"
        ? (...args: unknown[]) => call(value, args)
        : value;
    },
    has: (own, name) => Object.hasOwn(own, name) || name in client,
    getPrototypeOf: () => PGlite.prototype,
  });
}

/**
 * An in-memory PGlite with every migration applied, as if it had been
 * created and migrated on the spot. Running the migrations costs about a
 * second on a CI runner and opening a copy of a migrated data directory a
 * few tenths, so the migrations run once per set of migrations (the data
 * directory is kept in node_modules/.cache), and a database closed by its
 * test is put back as it was opened (`remember`) and given to the next one
 * in this process. Two databases open at the same time are never the same.
 *
 * Agents inserted into it get a monthly budget (DEFAULT_AGENT_BUDGETS_SQL);
 * `agentBudgets: false` leaves the schema as the migrations made it, with
 * every agent at the product's own budget of 0.
 *
 * `replica: true` opens it with foreign keys and triggers turned off, for a
 * test that writes only the rows it reads. A test that turns them off itself
 * has every statement planned anew, which for those of the Slack outbox takes
 * longer than the rest of the test.
 */
export async function migratedPGlite({
  agentBudgets = true,
  replica = false,
}: Partial<Kind> = {}): Promise<PGlite> {
  const at = idle.findLastIndex(
    ({ kind }) =>
      kind.agentBudgets === agentBudgets && kind.replica === replica,
  );
  const [last] = at < 0 ? [] : idle.splice(at, 1);
  if (await last?.putBack()) return lease(last as Opened);
  if (last) await shutDown(last);
  return lease(await openMigrated({ agentBudgets, replica }));
}
