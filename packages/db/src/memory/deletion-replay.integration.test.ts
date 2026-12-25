import { describe, expect, test } from "bun:test";
import {
  type TempDatabase,
  testDatabaseUrl,
  withTempDatabase,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import {
  deletionsReplayed,
  markDeletionsReplayed,
  servedBy,
} from "./deletion-replay.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("whether the recorded deletions were carried out", () => {
  async function on<T>(
    { url }: TempDatabase,
    work: (
      db: ReturnType<typeof drizzle<typeof schema>>,
      pool: Pool,
    ) => Promise<T>,
  ): Promise<T> {
    const pool = new Pool({ connectionString: url, max: 1 });
    try {
      return await work(drizzle(pool, { schema }), pool);
    } finally {
      await pool.end();
    }
  }

  // PGlite's copies differ in when they were started; this one in its oid alone.
  test("a copy made inside the same server does not say so, until it is looked at itself", async () => {
    await withTempDatabase(
      async (first) => {
        const server = await on(first, async (db) => {
          await markDeletionsReplayed(db, await servedBy(db));
          expect(await deletionsReplayed(db)).toBe(true);
          return (await servedBy(db)).split("/")[0];
        });
        await withTempDatabase(
          (copy) =>
            on(copy, async (db, pool) => {
              const { rows } = await pool.query(
                `SELECT split_part(served_by, '/', 1) AS server,
                  written_in = xmin::text AS as_written FROM deletion_replay`,
              );
              expect(rows).toEqual([{ server, as_written: true }]);
              expect((await servedBy(db)).split("/")[0]).toBe(server as string);
              expect(await deletionsReplayed(db)).toBe(false);
              await markDeletionsReplayed(db, await servedBy(db));
              expect(await deletionsReplayed(db)).toBe(true);
            }),
          { prefix: "deletion_replay_copy_it", template: first.name },
        );
        await on(first, async (db) =>
          expect(await deletionsReplayed(db)).toBe(true),
        );
      },
      { prefix: "deletion_replay_it" },
    );
  }, 60_000);
});
