import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { spawnConversationTask, webTaskKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { workTurnEnded } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { createPostgresWebTasks } from "./web-tasks.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// Beginning work and ending it as late hold the same turn: it takes a second
// connection to show.
integration("work begun as it is ended as late, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let world: Awaited<ReturnType<typeof dmTalkWorld>>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "late_work_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 6,
      options: "-c lock_timeout=5000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
    world = await dmTalkWorld(db);
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const late = (turnId: ConversationTurnId) =>
    db.execute(sql`
      UPDATE conversation_turns SET ended_at = now() - interval '25 hours'
      WHERE id = ${turnId}::uuid`);

  /**
   * Runs `other` while a transaction that has done `work` stays open, and says
   * whether it waited for that one.
   */
  async function beside<T>(
    work: (tx: Database) => Promise<unknown>,
    other: () => Promise<T>,
  ) {
    return db.transaction(async (tx) => {
      const pid = await backendPid(tx);
      await work(tx);
      let settled = false;
      const done = other().finally(() => {
        settled = true;
      });
      done.catch(() => {});
      return { done, waited: await waitsOn(db, pid, () => settled) };
    });
  }

  test("its end waits for a session being made, and then leaves it as begun", async () => {
    const dm = await world.person();
    const { turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    const store = createPostgresWebTasks(db, world.secretKey);
    const task = await store.pendingTask(turnId);
    if (task === null) throw new Error("no task");
    await late(turnId);
    const { done, waited } = await beside(
      (tx) =>
        // The session's row is written; the turn's effect is not yet.
        dmWork(tx, world).createSession(dmWork(db, world).effects(dm).caller, {
          idempotencyKey: webTaskKey(turnId),
          taskTurnId: turnId,
          body: { agent_release_id: world.releaseId, message: "look into it" },
          shareScope: "private",
          parentConversationId: dm.conversationId,
        }),
      () =>
        store.settleTask(
          task,
          { effect: "failed", refused: "late" },
          "taskLate",
        ),
    );
    expect({ waited, settled: await done }).toEqual({
      waited: true,
      settled: false,
    });
  }, 60_000);

  test("a notice does not wait for work being begun, nor names it", async () => {
    const dm = await world.person();
    const asked = async () => {
      const { ts, turnId } = await dm.writeInSlack("look into it");
      await dm.askedForWork(turnId);
      await late(turnId);
      return { ts, turnId };
    };
    const told = await asked();
    const beginning = await asked();
    const { done, waited } = await beside(
      (tx) => workTurnEnded(tx, beginning.turnId, "opened"),
      () =>
        spawnConversationTask(
          {
            store: createPostgresConversationTasks(db, world.secretKey),
            logger: { info() {}, warn() {} },
          } as unknown as Parameters<typeof spawnConversationTask>[0],
          told.turnId,
        ),
    );
    expect({ waited, effect: await done }).toEqual({
      waited: false,
      effect: "failed",
    });
    const [notice] = await dm.posted();
    expect(notice?.body).toMatchObject({
      not_started: [{ url: expect.stringContaining(told.ts.replace(".", "")) }],
    });
  }, 60_000);
});
