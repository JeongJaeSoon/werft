import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "../schema.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import {
  FIRST_TS,
  SECOND_TS,
  slackAcceptanceStage,
  slackMessageAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// The locks the acceptance of a session's input takes, and their order, which
// only two connections can show: what a later change of the acceptance's
// shape must leave as it is.
integration("session input acceptance: its locks on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "input_admission_locks_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const uow = () => createPostgresSessionUnitOfWork(db);

  /** A transaction of another connection, rolled back whatever the test did. */
  async function elsewhere(
    work: (client: PoolClient, pid: number) => Promise<void>,
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      await work(client, pid);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  }

  test("a task's acceptance takes its agent's task lock, and waits for whoever holds it", async () => {
    const s = await slackAcceptanceStage(db);
    await elsewhere(async (client, pid) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('task_open:' || $1::text))",
        [s.agentId],
      );
      let settled = false;
      const accepting = uow()
        .acceptInputAtomic(slackStart(s, { task: slackTask() }))
        .finally(() => {
          settled = true;
        });
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      await client.query("COMMIT");
      expect((await accepting).outcome).toBe("accepted");
    });
  });

  test("a session that is no task takes no task lock", async () => {
    const s = await slackAcceptanceStage(db);
    await elsewhere(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('task_open:' || $1::text))",
        [s.agentId],
      );
      expect((await uow().acceptInputAtomic(slackStart(s))).outcome).toBe(
        "accepted",
      );
    });
  });

  test("two tasks accepted at once for an agent's last open one: one is made, the other refused", async () => {
    const s = await slackAcceptanceStage(db);
    const results = await Promise.all(
      [FIRST_TS, SECOND_TS].map((ts) =>
        uow().acceptInputAtomic(
          slackStart(s, {
            slackMessage: slackMessageAt(ts),
            task: slackTask({
              sources: { direct: [slackPlaceAt(ts)], inherited: [] },
              openLimits: { conversation: 3, agent: 1 },
            }),
          }),
        ),
      ),
    );
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "accepted",
      "task_limit",
    ]);
    expect(results.find((result) => result.outcome === "task_limit")).toEqual({
      outcome: "task_limit",
      scope: "agent",
    });
  });

  test("a judged reply takes its channel's bindings before its session, as an emergency stop does", async () => {
    const s = await slackAcceptanceStage(db);
    const made = await uow().acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    await elsewhere(async (client, pid) => {
      // The stop's order: the binding, then the sessions of its channel.
      await client.query(
        "SELECT 1 FROM surface_bindings WHERE id = $1 FOR UPDATE",
        [s.bindingId],
      );
      let settled = false;
      const replying = uow()
        .appendInputAtomic(
          slackReply(s, sessionId, {
            slackInput: {
              topicId: s.topicId,
              engagement: "bound",
              judgment: {
                rule: { decision: "reply", reason: "default_reply" },
              },
            },
          }),
        )
        .finally(() => {
          settled = true;
        });
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      // The reply waits for the binding holding nothing of the session: a
      // stop that holds the binding takes the session without waiting.
      await client.query(
        "SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE NOWAIT",
        [sessionId],
      );
      await client.query("COMMIT");
      expect((await replying).outcome).toBe("accepted");
    });
  });

  test("a reply nobody judges does not wait for its channel's binding", async () => {
    const s = await slackAcceptanceStage(db);
    const made = await uow().acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    await elsewhere(async (client) => {
      await client.query(
        "SELECT 1 FROM surface_bindings WHERE id = $1 FOR UPDATE",
        [s.bindingId],
      );
      expect(
        (await uow().appendInputAtomic(slackReply(s, made.response.session_id)))
          .outcome,
      ).toBe("accepted");
    });
  });
});
