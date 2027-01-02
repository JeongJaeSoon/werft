import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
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
  migratedPGlite,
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

  test.each(["migrate", "journal"] as const)(
    "changing the %s code changes the key",
    (name) => {
      const key = cacheKey(copied(name, (text) => `${text}\n// patched\n`));
      expect(key).not.toBe(cacheKey(real));
    },
  );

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
    "a folder that cannot be written migrates without the cache",
    async () => {
      const file = join(scratch(), "a-file");
      writeFileSync(file, "");
      const data = await migratedDataDir(join(file, "tmp"), KEY);
      expect(await isMigrated(data)).toBe(true);
    },
    MIGRATE_MS,
  );

  test(
    "what other migrations made goes when the cache is written",
    async () => {
      const dir = scratch();
      for (const name of ["werft-pglite-old.tar", "werft-pglite-old.tar.done"])
        writeFileSync(join(dir, name), "old");
      expect(await isMigrated(await migratedDataDir(dir, KEY))).toBe(true);
      expect(readdirSync(dir).sort()).toEqual([TAR, `${TAR}.done`]);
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

describe("a migrated database used again", () => {
  /** Changes when PostgreSQL is started again, so it names one database. */
  const STARTED = "SELECT pg_postmaster_start_time()::text AS answer";

  const answer = async (client: PGlite, sql: string) =>
    (await client.query<{ answer: unknown }>(sql)).rows[0]?.answer;

  // What one test leaves behind, and the question that would show it to the
  // next one.
  const LEFT: [what: string, leave: string, look: string][] = [
    [
      "a row",
      `INSERT INTO workspaces (id, slug, name)
       VALUES (gen_random_uuid(), 'left', 'left')`,
      "SELECT count(*)::int AS answer FROM workspaces",
    ],
    [
      "a changed row of the migrations",
      "UPDATE settings_generation SET generation = generation + 1",
      "SELECT generation::int AS answer FROM settings_generation",
    ],
    [
      "a deleted row of the migrations",
      "DELETE FROM login_settings",
      "SELECT count(*)::int AS answer FROM login_settings",
    ],
    [
      "an emptied table",
      "TRUNCATE storage_usage, login_settings",
      `SELECT (SELECT count(*) FROM storage_usage) * 10
              + (SELECT count(*) FROM login_settings) || '' AS answer`,
    ],
    [
      "a sequence moved on",
      "SELECT nextval('slack_outbox_seq_seq')",
      `SELECT last_value || ' ' || is_called AS answer
       FROM slack_outbox_seq_seq`,
    ],
    [
      "a role and what it was granted",
      `CREATE ROLE left_role;
       GRANT SELECT ON sessions TO left_role;
       GRANT left_role TO CURRENT_USER`,
      `SELECT (SELECT count(*) FROM pg_roles WHERE rolname = 'left_role')
              || ' ' || (SELECT relacl::text IS NULL FROM pg_class
                         WHERE oid = 'sessions'::regclass) AS answer`,
    ],
    [
      "a privilege taken away from everyone",
      "REVOKE EXECUTE ON FUNCTION now() FROM PUBLIC",
      `SELECT proacl::text IS NULL AS answer FROM pg_proc
       WHERE oid = 'now()'::regprocedure`,
    ],
    [
      "a setting of the session",
      "SET statement_timeout = '7s'; SET testkit.mark = 'yes'",
      `SELECT current_setting('statement_timeout') || ' '
              || coalesce(current_setting('testkit.mark', true), 'none')
              AS answer`,
    ],
    [
      "a setting of the role",
      "ALTER ROLE CURRENT_USER SET lock_timeout = '7s'",
      "SELECT count(*)::int AS answer FROM pg_db_role_setting",
    ],
    [
      "a search path",
      "SET search_path = pg_catalog",
      "SELECT current_schemas(false)::text AS answer",
    ],
    [
      "another role in use",
      "CREATE ROLE left_role; SET ROLE left_role",
      "SELECT current_user::text AS answer",
    ],
    [
      "foreign keys and triggers turned off",
      "SET session_replication_role = 'replica'",
      "SELECT current_setting('session_replication_role') AS answer",
    ],
    [
      "a temporary table over a real one",
      "CREATE TEMP TABLE sessions (id int)",
      "SELECT 'sessions'::regclass::oid = 'public.sessions'::regclass AS answer",
    ],
    [
      "an advisory lock",
      "SELECT pg_advisory_lock(4095)",
      "SELECT count(*)::int AS answer FROM pg_locks WHERE locktype = 'advisory'",
    ],
    [
      "a prepared statement",
      "PREPARE left_statement AS SELECT 1",
      `SELECT count(*)::int AS answer FROM pg_prepared_statements
       WHERE name = 'left_statement'`,
    ],
    [
      "a channel listened to",
      "LISTEN left_channel",
      "SELECT count(*)::int AS answer FROM pg_listening_channels()",
    ],
    [
      "a table, and a file for it",
      "CREATE TABLE left_table AS SELECT generate_series(1, 5000) AS id",
      "SELECT to_regclass('left_table')::text AS answer",
    ],
    [
      "a value that made the memory grow",
      "SELECT set_config('testkit.mark', repeat('x', 100000000), false)",
      `SELECT length(coalesce(current_setting('testkit.mark', true), ''))
              AS answer`,
    ],
    [
      "a table dropped",
      "DROP TABLE login_settings",
      "SELECT to_regclass('login_settings')::text AS answer",
    ],
    [
      "a function changed",
      `CREATE OR REPLACE FUNCTION testkit_agent_budget() RETURNS trigger
       LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'`,
      `SELECT md5(prosrc) AS answer FROM pg_proc
       WHERE oid = 'testkit_agent_budget()'::regprocedure`,
    ],
    [
      "a trigger turned off",
      "ALTER TABLE agents DISABLE TRIGGER ALL",
      `SELECT string_agg(tgenabled::text, '' ORDER BY tgname) AS answer
       FROM pg_trigger WHERE tgrelid = 'agents'::regclass`,
    ],
    [
      "an index dropped and a policy added",
      `ALTER TABLE users DROP CONSTRAINT users_email_unique;
       CREATE POLICY left_policy ON users USING (false);
       ALTER TABLE users ENABLE ROW LEVEL SECURITY`,
      `SELECT (SELECT count(*) FROM pg_index
               WHERE indrelid = 'users'::regclass) || ' '
              || (SELECT count(*) FROM pg_policy) || ' '
              || (SELECT relrowsecurity FROM pg_class
                  WHERE oid = 'users'::regclass) AS answer`,
    ],
    [
      "files rewritten",
      "ALTER TABLE users ALTER COLUMN email TYPE varchar(300); CHECKPOINT",
      "SELECT pg_relation_filepath('users') AS answer",
    ],
  ];

  test.each(LEFT)(
    "shows the next test nothing of %s",
    async (_, leave, look) => {
      const first = await migratedPGlite();
      const started = await answer(first, STARTED);
      const before = await answer(first, look);
      await first.exec(leave);
      const left = await answer(first, look);
      expect(left).not.toEqual(before);
      await first.close();

      const next = await migratedPGlite();
      try {
        expect(await answer(next, STARTED)).toEqual(started);
        expect(await answer(next, look)).toEqual(before);
        // The same transaction and file numbers are given out again here.
        await next.exec(leave);
        expect(await answer(next, look)).toEqual(left);
      } finally {
        await next.close();
      }
    },
  );

  // What a statement reads comes from memory, so none above sees a file.
  test("has the files it was opened with, byte for byte", async () => {
    const files = async (client: PGlite) => {
      // A dump carries the second it was made in.
      setSystemTime(new Date("2026-01-01T00:00:00Z"));
      try {
        return Bun.hash(await (await client.dumpDataDir("none")).arrayBuffer());
      } finally {
        setSystemTime();
      }
    };
    const first = await migratedPGlite();
    const before = await files(first);
    await first.exec(
      "UPDATE settings_generation SET generation = generation + 1",
    );
    await first.exec("CHECKPOINT");
    expect(await files(first)).not.toBe(before);
    await first.close();
    const next = await migratedPGlite();
    try {
      expect(await files(next)).toBe(before);
    } finally {
      await next.close();
    }
  });

  // What keeps a database from being handed on at all.
  const SPENT: [
    what: string,
    use: (client: PGlite) => unknown | Promise<unknown>,
  ][] = [
    ["a transaction left open", (client) => client.exec("BEGIN")],
    [
      "a transaction still running",
      async (client) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        client
          .transaction(async () => {
            resolve();
            await new Promise(() => {});
          })
          .catch(() => {});
        await promise;
      },
    ],
    [
      "a statement still running",
      (client) => {
        client.query("SELECT 1").catch(() => {});
      },
    ],
    ["a listener", (client) => client.listen("left_channel", () => {})],
    [
      "a listener added in a transaction",
      (client) =>
        client.transaction((tx) => tx.listen("left_channel", () => {})),
    ],
    ["the module itself", (client) => client.Module.HEAPU8.length],
    [
      "a library loaded since",
      (client) => client.query("SELECT to_tsvector('english', 'left')"),
    ],
    [
      "an engine that stopped halfway",
      (client) =>
        expect(
          client.exec(
            `CREATE FUNCTION deeper(i int) RETURNS int LANGUAGE plpgsql
             AS 'BEGIN RETURN deeper(i + 1); END'; SELECT deeper(1)`,
          ),
        ).rejects.toThrow(),
    ],
    [
      "an error in a transaction that PostgreSQL did not give",
      (client) =>
        client.transaction(async (tx) => {
          // No JSON can be made of it.
          await expect(tx.query("SELECT $1::jsonb", [1n])).rejects.toThrow();
        }),
    ],
  ];

  test.each(SPENT)("is not one closed with %s", async (_, use) => {
    const first = await migratedPGlite();
    const started = await answer(first, STARTED);
    await use(first);
    await first.close();
    const next = await migratedPGlite();
    try {
      const nextStarted = await answer(next, STARTED);
      // A broken database answers with something else as well, or nothing.
      expect(nextStarted).toMatch(/^\d{4}-\d\d-\d\d /);
      expect(nextStarted).not.toEqual(started);
    } finally {
      await next.close();
    }
  });

  test("may be one that refused a statement or rolled back", async () => {
    const first = await migratedPGlite();
    const started = await answer(first, STARTED);
    const missing = "SELECT * FROM no_such_table";
    await expect(first.query(missing)).rejects.toThrow("no_such_table");
    await expect(first.transaction((tx) => tx.exec(missing))).rejects.toThrow(
      "no_such_table",
    );
    await expect(
      first.transaction(() => Promise.reject(new Error("changed my mind"))),
    ).rejects.toThrow("changed my mind");
    await first.close();
    const next = await migratedPGlite();
    try {
      expect(await answer(next, STARTED)).toEqual(started);
    } finally {
      await next.close();
    }
  });

  test("is never one that is still open", async () => {
    const [one, other] = await Promise.all([
      migratedPGlite(),
      migratedPGlite(),
    ]);
    try {
      expect(await answer(one, STARTED)).not.toEqual(
        await answer(other, STARTED),
      );
    } finally {
      await Promise.all([one.close(), other.close()]);
    }
  });

  test("cannot be reached by the test that closed it", async () => {
    const first = await migratedPGlite();
    const started = await answer(first, STARTED);
    first.query = () => Promise.reject(new Error("a spy left behind"));
    await first.close();
    const next = await migratedPGlite();
    try {
      expect(await answer(next, STARTED)).toEqual(started);
      expect(first.closed).toBe(true);
      expect(first.exec("DELETE FROM login_settings")).rejects.toThrow(
        "PGlite is closed",
      );
      expect(first.close()).rejects.toThrow("PGlite is closed");
      expect(next.closed).toBe(false);
    } finally {
      await next.close();
    }
  });

  test("one shut down leaves no memory with the test file that still holds it", async () => {
    const leases: PGlite[] = [];
    const memories: WeakRef<ArrayBufferLike>[] = [];
    for (let at = 0; at < 3; at += 1) {
      const client = await migratedPGlite();
      // Its module was reached into, so it is shut down, not kept for another.
      memories.push(new WeakRef(client.Module.HEAPU8.buffer));
      await client.close();
      leases.push(client);
    }
    await Bun.sleep(0);
    Bun.gc(true);
    // The last may still be on the stack, which the collector reads too.
    expect(
      memories.filter((memory) => memory.deref()).length,
    ).toBeLessThanOrEqual(1);
    expect(leases.every((client) => client.closed)).toBe(true);
  });

  test("answers a long statement asked again as it is now, in this database and the next", async () => {
    // Long enough for pglite-plans.ts to name it.
    const long = `SELECT $1::text || (SELECT count(*) FROM long_plan) AS answer -- ${"x".repeat(20_000)}`;
    const ask = async (client: PGlite, word: string) =>
      (await client.query<{ answer: string }>(long, [word])).rows[0]?.answer;
    for (const word of ["first", "next"]) {
      const client = await migratedPGlite();
      expect(ask(client, word)).rejects.toThrow("long_plan");
      await client.exec("CREATE TABLE long_plan (id int)");
      expect(await ask(client, word)).toBe(`${word}0`);
      await client.exec("INSERT INTO long_plan VALUES (1)");
      expect(
        await client.transaction((tx) => ask(tx as unknown as PGlite, "tx")),
      ).toBe("tx1");
      expect(
        (
          await client.query(
            "SELECT name FROM pg_prepared_statements WHERE statement = $1",
            [long],
          )
        ).rows,
      ).toHaveLength(1);
      await client.close();
    }
  });

  /** The plans a database has of `statement`, for the values given and for any. */
  const plansOf = async (client: PGlite, statement: string) =>
    (
      await client.query(
        `SELECT custom_plans::int AS given, generic_plans::int AS any
         FROM pg_prepared_statements WHERE statement = $1`,
        [statement],
      )
    ).rows;

  test.each([false, true])(
    "finds a long statement two tests asked planned already (replica: %p)",
    async (replica) => {
      const long = `SELECT count(*) AS answer FROM sessions WHERE id = $1 -- ${replica} ${"x".repeat(20_000)}`;
      for (const before of [[], [], [{ given: 0, any: 1 }]]) {
        const client = await migratedPGlite({ replica });
        expect(await plansOf(client, long)).toEqual(before);
        await client.query(long, [crypto.randomUUID()]);
        await client.close();
      }
    },
  );

  test("plans any other statement for the values it is given, after a rollback too", async () => {
    const long = `SELECT 1 / $1::int AS answer -- ${"x".repeat(20_000)}`;
    const mode = async (client: PGlite) =>
      answer(client, "SELECT current_setting('plan_cache_mode') AS answer");
    const client = await migratedPGlite();
    try {
      await expect(
        client.transaction((tx) => tx.query(long, [0])),
      ).rejects.toThrow("division by zero");
      expect(await mode(client)).toBe("auto");
      expect(await answer(client, "SELECT 1 AS answer")).toBe(1);
      await client.query(long, [1]);
      expect(await mode(client)).toBe("auto");
    } finally {
      await client.close();
    }
  });

  test("keeps the databases with triggers and those without apart", async () => {
    for (const replica of [true, false, true, false]) {
      const client = await migratedPGlite({ replica });
      expect(
        await answer(
          client,
          "SELECT current_setting('session_replication_role') AS answer",
        ),
      ).toBe(replica ? "replica" : "origin");
      await client.close();
    }
  });

  test("keeps the two kinds of agent budget apart", async () => {
    const budget = "SELECT to_regproc('testkit_agent_budget')::text AS answer";
    for (const [agentBudgets, expected] of [
      [true, "testkit_agent_budget"],
      [false, null],
      [true, "testkit_agent_budget"],
      [false, null],
    ] as const) {
      const client = await migratedPGlite({ agentBudgets });
      expect(await answer(client, budget)).toBe(expected);
      await client.close();
    }
  });
});
