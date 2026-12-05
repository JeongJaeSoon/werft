import { createHash } from "node:crypto";
import { readdirSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "@werft-ai/db/migrate";
import { drizzle } from "drizzle-orm/pglite";

const migrationsFolder = join(import.meta.dir, "..", "..", "db", "migrations");

let migrated: Promise<Blob> | undefined;

const read = (url: string) => readFileSync(fileURLToPath(url));

/**
 * Names the migrated data directory by what produced it: every migration,
 * the migrator and the PGlite build. Nothing else decides whether a file left
 * by an earlier process is still the right one.
 */
function cacheKey(): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(migrationsFolder).sort()) {
    if (name.endsWith(".sql")) {
      hash.update(name).update(readFileSync(join(migrationsFolder, name)));
    }
  }
  hash.update(readFileSync(join(migrationsFolder, "meta", "_journal.json")));
  hash.update(read(import.meta.resolve("@werft-ai/db/migrate")));
  const pglite = fileURLToPath(import.meta.resolve("@electric-sql/pglite"));
  hash.update(readFileSync(join(dirname(pglite), "..", "package.json")));
  return hash.digest("hex").slice(0, 16);
}

async function migratedDataDir(): Promise<Blob> {
  const path = join(tmpdir(), `werft-pglite-${cacheKey()}.tar`);
  const cached = Bun.file(path);
  if (await cached.exists()) return cached;
  const base = new PGlite();
  try {
    await migrate(drizzle(base), { migrationsFolder });
    const dump = await base.dumpDataDir("none");
    // Renamed into place so a process reading the file never sees half of it.
    const part = `${path}.${process.pid}`;
    await Bun.write(part, dump);
    renameSync(part, path);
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
 */
export async function migratedPGlite(): Promise<PGlite> {
  migrated ??= migratedDataDir();
  const client = new PGlite({ loadDataDir: await migrated });
  await client.waitReady;
  return client;
}
