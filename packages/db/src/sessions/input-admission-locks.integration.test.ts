import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import {
  FIRST_TS,
  SECOND_TS,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackOriginAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// The locks the acceptance of a session's input takes and their order, which
// take a second connection to show: what a later change of the acceptance's
// shape must leave as it is.
integration("session input acceptance: its locks on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "input_admission_locks_it" });
    // A write that waits for a lock it should not take fails here, instead
    // of holding its connection past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=5000",
    });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const uow = () => createPostgresSessionUnitOfWork(db);

  type Held = {
    client: PoolClient;
    pid: number;
    /** A write begun while the lock is held; awaited before the test ends. */
    begun<T>(write: Promise<T>): { result: Promise<T>; settled(): boolean };
  };

  /**
   * A transaction of another connection, for a test to hold a lock in. Ended
   * when the test does, whatever it did, and before the writes it began are
   * waited for.
   */
  async function elsewhere(work: (held: Held) => Promise<void>) {
    const client = await pool.connect();
    const writes: Promise<unknown>[] = [];
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      await work({
        client,
        pid,
        begun(write) {
          let settled = false;
          const result = write.finally(() => {
            settled = true;
          });
          writes.push(result.catch(() => {}));
          return { result, settled: () => settled };
        },
      });
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      await Promise.all(writes);
    }
  }

  const bindingLock = (client: PoolClient, s: SlackAcceptanceStage) =>
    client.query("SELECT 1 FROM surface_bindings WHERE id = $1 FOR UPDATE", [
      s.bindingId,
    ]);

  const judged = (s: SlackAcceptanceStage) => ({
    origin: slackOriginAt(SECOND_TS, {
      topic: {
        topicId: s.topicId,
        engagement: "bound",
        judgment: { rule: { decision: "reply", reason: "default_reply" } },
      },
    }),
  });

  async function session(s: SlackAcceptanceStage) {
    const made = await uow().acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    return made.response.session_id;
  }

  test("two tasks of one agent accepted at once are both made", async () => {
    const s = await slackAcceptanceStage(db);
    const results = await Promise.all(
      [FIRST_TS, SECOND_TS].map((ts) =>
        uow().acceptInputAtomic(
          slackStart(s, {
            origin: slackOriginAt(ts, {
              topic: { topicId: s.topicId, engagement: "mention" },
              sources: { direct: [slackPlaceAt(ts)], inherited: [] },
              standings: [],
            }),
            task: slackTask(),
          }),
        ),
      ),
    );
    expect(results.map((result) => result.outcome)).toEqual([
      "accepted",
      "accepted",
    ]);
  }, 30_000);

  test("a Slack start waits for an emergency stop that holds its channel's binding, and is refused by it once the stop commits", async () => {
    const s = await slackAcceptanceStage(db);
    await elsewhere(async ({ client, pid, begun }) => {
      // The stop, written but not yet committed: its binding's row is held.
      await client.query(
        `UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(),
           emergency_stop_reason = 'a leak suspected' WHERE id = $1`,
        [s.bindingId],
      );
      const starting = begun(uow().acceptInputAtomic(slackStart(s)));
      // Read without the binding held, the start would not wait: it would
      // read the binding as it was before the stop and be accepted before
      // the stop commits.
      expect(await waitsOn(db, pid, starting.settled)).toBe(true);
      await client.query("COMMIT");
      expect(await starting.result).toEqual({ outcome: "emergency_stopped" });
    });
    const [made] = rowsOf<{ n: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS n FROM sessions s
        JOIN agent_releases r ON r.id = s.agent_release_id
        WHERE r.agent_id = ${s.agentId}::uuid`),
    );
    expect(made?.n).toBe(0);
  }, 30_000);

  test("[보안] a start in a topic waits for a hide that holds it, and is refused once the hide commits", async () => {
    const s = await slackAcceptanceStage(db);
    await elsewhere(async ({ client, pid, begun }) => {
      await client.query(
        "SELECT 1 FROM conversation_topics WHERE id = $1 FOR UPDATE",
        [s.topicId],
      );
      await client.query(
        `INSERT INTO hidden_conversations
           (id, workspace_id, topic_id, state, reason, hider_saw, hidden_at)
         SELECT $1::uuid, workspace_id, id, 'hidden', 'sensitive', true, now()
         FROM conversation_topics WHERE id = $2`,
        [randomUUID(), s.topicId],
      );
      const starting = begun(
        uow().acceptInputAtomic(
          slackStart(s, {
            origin: slackOriginAt(FIRST_TS, {
              topic: { topicId: s.topicId, engagement: "mention" },
              sources: { direct: [slackPlaceAt(FIRST_TS)], inherited: [] },
              standings: [],
            }),
            task: slackTask(),
          }),
        ),
      );
      expect(await waitsOn(db, pid, starting.settled)).toBe(true);
      await client.query("COMMIT");
      expect(await starting.result).toEqual({ outcome: "emergency_stopped" });
    });
  }, 30_000);

  test("a judged reply takes its channel's bindings before its session's row, as an emergency stop does", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await session(s);
    await elsewhere(async ({ client, pid, begun }) => {
      // The stop's order: the binding, then the sessions of its channel.
      await bindingLock(client, s);
      const replying = begun(
        uow().appendInputAtomic(slackReply(s, sessionId, judged(s))),
      );
      expect(await waitsOn(db, pid, replying.settled)).toBe(true);
      // The waiting reply holds no lock on its session's row that a stop
      // would wait for: the holder of the binding takes the row at once.
      const taken = await client.query(
        "SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE NOWAIT",
        [sessionId],
      );
      expect(taken.rowCount).toBe(1);
      await client.query("COMMIT");
      expect((await replying.result).outcome).toBe("accepted");
    });
  }, 30_000);

  test("a judged reply sent again is answered without waiting for its channel's binding", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await session(s);
    const reply = slackReply(s, sessionId, judged(s));
    const first = await uow().appendInputAtomic(reply);
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    await elsewhere(async ({ client, begun }) => {
      await bindingLock(client, s);
      const again = begun(uow().appendInputAtomic(reply));
      expect(await again.result).toEqual({
        outcome: "replayed",
        response: first.response,
      });
    });
  }, 30_000);

  test("a reply nobody judges does not wait for its channel's binding", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await session(s);
    await elsewhere(async ({ client, begun }) => {
      await bindingLock(client, s);
      const replying = begun(uow().appendInputAtomic(slackReply(s, sessionId)));
      expect((await replying.result).outcome).toBe("accepted");
    });
  }, 30_000);
});
