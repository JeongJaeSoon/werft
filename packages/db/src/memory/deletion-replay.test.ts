import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  deletionsReplayed,
  markDeletionsReplayed,
  servedBy,
} from "./deletion-replay.ts";

describe("whether the recorded deletions were carried out on this database", () => {
  let migrated: Blob | File;
  const open: PGlite[] = [];

  beforeAll(async () => {
    const client = await migratedPGlite();
    migrated = await client.dumpDataDir("none");
    await client.close();
  }, 120_000);
  afterEach(async () => {
    for (const client of open.splice(0)) await client.close();
  });

  async function served(from: Blob | File = migrated) {
    const client = await PGlite.create({ loadDataDir: from });
    open.push(client);
    return {
      client,
      db: drizzle(client, { schema }) as unknown as Database,
    };
  }

  test("not before they are, and from then on, however often", async () => {
    const { db } = await served();
    expect(await deletionsReplayed(db)).toBe(false);
    for (let time = 0; time < 2; time += 1) {
      await markDeletionsReplayed(db, await servedBy(db));
      expect(await deletionsReplayed(db)).toBe(true);
    }
  });

  test("a copy of a database that says so does not, until it is looked at itself", async () => {
    const first = await served();
    await markDeletionsReplayed(first.db, await servedBy(first.db));
    const { db } = await served(await first.client.dumpDataDir("none"));
    expect(await deletionsReplayed(db)).toBe(false);
    await markDeletionsReplayed(db, await servedBy(db));
    expect(await deletionsReplayed(db)).toBe(true);
  });

  test("nor does a dump loaded back into the same server", async () => {
    const { client, db } = await served();
    await markDeletionsReplayed(db, await servedBy(db));
    await client.exec(`
      CREATE TABLE dumped AS SELECT * FROM deletion_replay;
      TRUNCATE deletion_replay`);
    await client.exec("INSERT INTO deletion_replay SELECT * FROM dumped");
    expect(await deletionsReplayed(db)).toBe(false);
  });

  test("a database that took this one's place while the records were read is not marked", async () => {
    const before = await served();
    const since = await servedBy(before.db);
    const { db } = await served(await before.client.dumpDataDir("none"));
    await markDeletionsReplayed(db, since);
    expect(await deletionsReplayed(db)).toBe(false);
  });
});
