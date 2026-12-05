import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  cacheKey,
  type KeySources,
  keySources,
  migratedDataDir,
} from "./pglite.ts";

const KEY = randomBytes(8).toString("hex");
const TAR = `werft-pglite-${KEY}.tar`;
const MIGRATE_MS = 120_000;

const made: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "werft-pglite-test-"));
  made.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const sum = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** True when `data` loads as a database that every migration has been applied to. */
async function isMigrated(data: Blob): Promise<boolean> {
  const client = new PGlite({ loadDataDir: data });
  try {
    await client.waitReady;
    const { rows } = await client.query<{ present: boolean }>(
      "select to_regclass('public.agents') is not null as present",
    );
    return rows[0]?.present === true;
  } finally {
    await client.close();
  }
}

/** A finished cache entry holding `bytes`, as an earlier process leaves it. */
function plant(dir: string, bytes: Uint8Array) {
  writeFileSync(join(dir, TAR), bytes);
  writeFileSync(join(dir, `${TAR}.done`), `${bytes.length} ${sum(bytes)}`);
}

describe("migrated data directory cache key", () => {
  const real = keySources();

  /** The key sources copied into a scratch directory, `edit` applied to one. */
  function copied(
    changed?: keyof KeySources,
    edit?: (text: string) => string,
  ): KeySources {
    const dir = scratch();
    const files = {} as Record<keyof KeySources, string>;
    for (const name of Object.keys(real) as (keyof KeySources)[]) {
      const to = join(dir, name);
      let text = readFileSync(real[name], "utf8");
      if (name === changed && edit) text = edit(text);
      writeFileSync(to, text);
      files[name] = to;
    }
    return files;
  }

  test("the same sources give the same key", () => {
    expect(cacheKey(copied())).toBe(cacheKey(real));
  });

  test("changing the drizzle-orm migrator file changes the key", () => {
    const key = cacheKey(
      copied("drizzleMigrator", (text) => `${text}\n// patched\n`),
    );
    expect(key).not.toBe(cacheKey(real));
  });

  test("changing the drizzle-orm version changes the key", () => {
    const key = cacheKey(
      copied("drizzlePackage", (text) =>
        text.replace(/"version": "[^"]+"/, '"version": "0.0.1"'),
      ),
    );
    expect(key).not.toBe(cacheKey(real));
  });

  test("changing the PGlite version changes the key", () => {
    const key = cacheKey(
      copied("pglitePackage", (text) =>
        text.replace(/"version": "[^"]+"/, '"version": "0.0.1"'),
      ),
    );
    expect(key).not.toBe(cacheKey(real));
  });
});

describe("migrated data directory cache", () => {
  const built = scratch();
  let good: Uint8Array;

  beforeAll(async () => {
    expect(await isMigrated(await migratedDataDir(built, KEY))).toBe(true);
    good = readFileSync(join(built, TAR));
  }, MIGRATE_MS);

  /** A directory holding a copy of the cache the first call wrote. */
  function cloned(): string {
    const dir = scratch();
    for (const name of [TAR, `${TAR}.done`]) {
      copyFileSync(join(built, name), join(dir, name));
    }
    return dir;
  }

  test("the first call writes the data directory and a record of it", () => {
    expect(readdirSync(built).sort()).toEqual([TAR, `${TAR}.done`]);
    expect(readFileSync(join(built, `${TAR}.done`), "utf8")).toBe(
      `${good.length} ${sum(good)}`,
    );
  });

  test("a finished cache is read back without migrating", async () => {
    const dir = scratch();
    plant(dir, new TextEncoder().encode("not a data directory"));
    const data = await migratedDataDir(dir, KEY);
    expect(await data.text()).toBe("not a data directory");
  });

  test("a cache file removed after it was read still serves the caller", async () => {
    const dir = scratch();
    plant(dir, new TextEncoder().encode("kept in memory"));
    const data = await migratedDataDir(dir, KEY);
    rmSync(dir, { recursive: true, force: true });
    expect(await data.text()).toBe("kept in memory");
  });

  test(
    "a truncated cache file is not read: it migrates again and repairs it",
    async () => {
      const dir = cloned();
      truncateSync(join(dir, TAR), 1_000_000);
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
      expect(readFileSync(join(dir, TAR)).length).toBeGreaterThan(1_000_000);
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
    },
    MIGRATE_MS,
  );

  test(
    "a cache file with a flipped byte is not read",
    async () => {
      const dir = cloned();
      const bytes = Uint8Array.from(good);
      bytes[1_000_000] = (bytes[1_000_000] ?? 0) ^ 0xff;
      writeFileSync(join(dir, TAR), bytes);
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
      expect(sum(readFileSync(join(dir, TAR)))).not.toBe(sum(bytes));
    },
    MIGRATE_MS,
  );

  test(
    "a cache file without its record is not read",
    async () => {
      const dir = cloned();
      rmSync(join(dir, `${TAR}.done`));
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
    },
    MIGRATE_MS,
  );

  test(
    "a record whose cache file is gone migrates again",
    async () => {
      const dir = cloned();
      rmSync(join(dir, TAR));
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
    },
    MIGRATE_MS,
  );

  test(
    "a temp directory that cannot be written migrates without the cache",
    async () => {
      const file = join(scratch(), "a-file");
      writeFileSync(file, "");
      const data = await migratedDataDir(join(file, "tmp"), KEY);
      expect(await isMigrated(data)).toBe(true);
    },
    MIGRATE_MS,
  );

  test(
    "a failed write removes this process's temporary files",
    async () => {
      const dir = scratch();
      mkdirSync(join(dir, TAR));
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
      expect(readdirSync(dir)).toEqual([TAR]);

      const recorded = scratch();
      mkdirSync(join(recorded, `${TAR}.done`));
      expect(await isMigrated(await migratedDataDir(recorded, KEY))).toBe(true);
      expect(
        readdirSync(recorded).filter((name) =>
          name.endsWith(`.${process.pid}`),
        ),
      ).toEqual([]);
    },
    MIGRATE_MS,
  );
});
