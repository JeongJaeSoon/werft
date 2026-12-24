import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackPostAuthors, workspaces } from "../schema.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { sweepSlackPostAuthors } from "./slack-post-author-sweep.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the sweep of posts' writers beside a read of one of them", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "author_sweep_it" });
    pool = new Pool({
      connectionString: database.url,
      max: 4,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const read = (on: Database, workspaceId: string, id: string) =>
    recordSlackPostAuthors(on, workspaceId, [
      {
        place: { teamId: "T0SWEEP", channelId: "C0SWEEP", ts: "1.000001" },
        writer: { kind: "slack_user", id },
      },
    ]);
  const sweep = (on: Database) =>
    sweepSlackPostAuthors(on, { limit: 100, dryRun: false });

  /** A post nothing names, due for the sweep. */
  async function due() {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    await read(db, workspaceId, "U1");
    await db
      .update(slackPostAuthors)
      .set({ checkedAt: sql`now() - interval '25 hours'` })
      .where(eq(slackPostAuthors.workspaceId, workspaceId));
    return {
      workspaceId,
      writers: async () =>
        (
          await db
            .select({ id: slackPostAuthors.authorId })
            .from(slackPostAuthors)
            .where(eq(slackPostAuthors.workspaceId, workspaceId))
        ).map((row) => row.id),
    };
  }

  test("a post being read again is passed over, and stays", async () => {
    const { workspaceId, writers } = await due();
    await db.transaction(async (tx) => {
      await read(tx, workspaceId, "U2");
      expect(await sweep(db)).toBe(0);
    });
    expect(await writers()).toEqual(["U2"]);
    expect(await sweep(db)).toBe(0);
    expect(await writers()).toEqual(["U2"]);
  }, 30_000);

  test("a post read again while its row is being deleted is written anew", async () => {
    const { workspaceId, writers } = await due();
    let settled = false;
    let reading: Promise<void> | undefined;
    await db.transaction(async (tx) => {
      const pid = await backendPid(tx);
      expect(await sweep(tx)).toBe(1);
      reading = read(db, workspaceId, "U2").finally(() => {
        settled = true;
      });
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
    });
    await reading;
    expect(await writers()).toEqual(["U2"]);
  }, 30_000);
});
