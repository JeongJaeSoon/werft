import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { messageFiles } from "../schema.ts";
import { hidingDm, hidingWorld, webMessage } from "../testing/hiding.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { idOf } from "../testing/people.ts";
import {
  attachMessageFiles,
  createPostgresMessageFiles,
  lockMessageFiles,
} from "./message-files.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the cleanup of uploads on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "message_files_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("waits for a message being sent with an old upload, and leaves it its file", async () => {
    const world = await hidingWorld(db);
    const dm = await hidingDm(db, world);
    const files = createPostgresMessageFiles(db);
    const owner = {
      workspaceId: world.workspaceId,
      userId: idOf(world.member),
    };
    const id = randomUUID().replaceAll("-", "");
    await files.add({
      ...owner,
      id,
      name: "a.csv",
      bytes: 1,
      sha256: "a".repeat(64),
    });
    await db
      .update(messageFiles)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(messageFiles.id, id));

    let cleanup: Promise<number> | undefined;
    let settled = false;
    await db.transaction(async (tx) => {
      expect(await lockMessageFiles(tx, owner, [id])).toEqual(["a.csv"]);
      const inputId = await webMessage(tx, world, dm);
      await attachMessageFiles(tx, [id], { inputId });
      cleanup = files.dropUnheld({ dryRun: false }).finally(() => {
        settled = true;
      });
      expect(await waitsOn(db, await backendPid(tx), () => settled)).toBe(true);
    });
    expect(await cleanup).toBe(0);
    expect(await files.waiting([id])).toEqual(new Set([id]));
  }, 30_000);
});
