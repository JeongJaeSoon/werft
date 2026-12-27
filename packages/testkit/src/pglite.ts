import { createHash } from "node:crypto";
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "@werft-ai/db/migrate";
import { drizzle } from "drizzle-orm/pglite";
import { DEFAULT_AGENT_BUDGETS_SQL } from "./agent-budgets.ts";

const migrationsFolder = join(import.meta.dir, "..", "..", "db", "migrations");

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
  hash.update(readFileSync(join(migrationsFolder, "meta", "_journal.json")));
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

/** Keeps `dump` for later processes; a cache that cannot be written is skipped. */
async function writeCached(path: string, dump: Blob): Promise<void> {
  const parts = [`${path}.${process.pid}`, `${path}.done.${process.pid}`];
  try {
    const bytes = await dump.bytes();
    // Renamed into place so a process reading the file never sees half of it.
    await Bun.write(parts[0] as string, bytes);
    renameSync(parts[0] as string, path);
    writeFileSync(parts[1] as string, `${bytes.length} ${sum(bytes)}`);
    renameSync(parts[1] as string, `${path}.done`);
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
  dir: string = tmpdir(),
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

/**
 * A fresh in-memory PGlite with every migration applied, as if it had been
 * created and migrated on the spot. Starting one and running the migrations
 * costs about a second on a CI runner and many times that on a loaded
 * machine; loading a migrated data directory costs a tenth of it. The
 * migrations therefore run once per set of migrations, the data directory
 * is kept in the temp directory, and every caller gets its own copy.
 *
 * Agents inserted into it get a monthly budget (DEFAULT_AGENT_BUDGETS_SQL);
 * `agentBudgets: false` leaves the schema as the migrations made it, with
 * every agent at the product's own budget of 0.
 */
export async function migratedPGlite(
  options: { agentBudgets?: boolean } = {},
): Promise<PGlite> {
  migrated ??= migratedDataDir();
  const client = new PGlite({ loadDataDir: await migrated });
  await client.waitReady;
  if (options.agentBudgets !== false) {
    await client.exec(DEFAULT_AGENT_BUDGETS_SQL);
  }
  return client;
}
