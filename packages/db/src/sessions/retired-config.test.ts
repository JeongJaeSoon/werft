import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import type { SessionArchiving } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import {
  mergeSessionArchiving,
  savedInstallationConfig,
} from "./retired-config.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
});
afterAll(() => client.close());
beforeEach(() => client.exec("DELETE FROM installation_config"));

const KEY = "session_archiving";
const DAYS = "session_archive_after_days";
const DRY_RUN = "session_archive_dry_run";

/** Saved at the `at`-th second: a later save of a key stands for it. */
const save = (at: number, values: Record<string, unknown>) =>
  Promise.all(
    Object.entries(values).map(([key, value]) =>
      client.query(
        `INSERT INTO installation_config (key, value, updated_at)
         VALUES ($1, $2, to_timestamp($3))
         ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [key, JSON.stringify(value), at],
      ),
    ),
  );
const shown = async () => (await savedInstallationConfig(db))[KEY];

/** What the console shows before a migrate, which is what it shows after. */
async function kept(): Promise<unknown> {
  const before = await shown();
  await mergeSessionArchiving(db);
  expect(await shown()).toEqual(before);
  await mergeSessionArchiving(db);
  const saved = await savedInstallationConfig(db);
  expect(saved[KEY]).toEqual(before);
  expect(DAYS in saved || DRY_RUN in saved).toBe(false);
  return before;
}

test("a database that was never migrated has nothing saved", async () => {
  const empty = new PGlite();
  try {
    expect(
      await savedInstallationConfig(drizzle(empty) as unknown as Database),
    ).toEqual({});
  } finally {
    await empty.close();
  }
});

test("the archive settings become one and go; with neither saved nothing is", async () => {
  await save(1, { worker_idle_sec: 300 });
  await mergeSessionArchiving(db);
  expect(await savedInstallationConfig(db)).toEqual({ worker_idle_sec: 300 });

  await save(2, { [DAYS]: 90, [DRY_RUN]: false });
  expect(await kept()).toEqual({ mode: "move", after_days: 90 });
  expect(await savedInstallationConfig(db)).toEqual({
    worker_idle_sec: 300,
    [KEY]: { mode: "move", after_days: 90 },
  });
});

const OFF: SessionArchiving = { mode: "off" };
const COUNT: SessionArchiving = { mode: "count", after_days: 365 };
const MOVE: SessionArchiving = { mode: "move", after_days: 365 };

test.each([OFF, COUNT, MOVE])(
  "%j stays over what was saved under the old two before it",
  async (now) => {
    await save(1, { [DAYS]: 30, [DRY_RUN]: false });
    await save(2, { [KEY]: now });
    expect(await kept()).toEqual(now);
  },
);

test("one saved at the same time as the old two stays", async () => {
  await save(1, { [DAYS]: 30, [DRY_RUN]: false, [KEY]: COUNT });
  expect(await kept()).toEqual(COUNT);
});

test.each([
  [COUNT, { [DRY_RUN]: false }, MOVE],
  [MOVE, { [DRY_RUN]: true }, COUNT],
  [COUNT, { [DAYS]: 400 }, { mode: "count", after_days: 400 }],
  [MOVE, { [DAYS]: 0 }, OFF],
  [OFF, { [DRY_RUN]: false }, OFF],
  [OFF, { [DAYS]: 400, [DRY_RUN]: false }, { mode: "move", after_days: 400 }],
] as const)(
  "%j with %j saved after it becomes %j, and nothing not saved is filled in",
  async (now, later, next) => {
    await save(1, { [KEY]: now });
    await save(2, later);
    expect(await kept()).toEqual(next);
  },
);

test("one of the old two saved after it is taken without the other saved before it", async () => {
  await save(1, { [DRY_RUN]: false });
  await save(2, { [KEY]: COUNT });
  await save(3, { [DAYS]: 400 });
  expect(await kept()).toEqual({ mode: "count", after_days: 400 });
});

test("a value no release reads is left as it is", async () => {
  await save(1, { [KEY]: { refused_env: "X" } });
  await save(2, { [DRY_RUN]: false });
  expect(await kept()).toEqual({ refused_env: "X" });
});
