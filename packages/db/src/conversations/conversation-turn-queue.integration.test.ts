import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationRuntimeTurn,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import {
  CONVERSATION_TOPIC_HOLDER_HEAD_START_MS,
  type ConversationTurnWakeup,
  createConversationRuntimeTurns,
  createM1Judge,
  createTopicSessionChecks,
  fitContext,
  liveRuntimes,
  type M1Subject,
  type QueuedConversationTurn,
  SecretKey,
} from "@werft-ai/platform";
import { conversationRuntimeTokenContract } from "@werft-ai/platform/testing/conversation-runtime-tokens";
import { conversationTurnQueueContract } from "@werft-ai/platform/testing/conversation-turn-queue";
import { topicSessionChecksContract } from "@werft-ai/platform/testing/topic-session-checks";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresM1JudgmentStore } from "../surface/m1-judgments.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import {
  conversationTurnQueueFixture,
  heldReply,
} from "../testing/conversation-turn-queue.ts";
import { staleOverheardTurnScene } from "../testing/stale-overheard-turn.ts";
import { turnReported, turnTaken } from "../testing/topic-turn-rows.ts";
import { createPostgresTopicTurnContexts } from "./context-fragments.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { createPostgresConversationRuntimeTokenStore } from "./runtime-tokens.ts";
import { createPostgresTopicSessionLedger } from "./topic-session-ledger.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const now = new Date("2026-11-24T00:00:00.000Z");
const lease = {
  now,
  leaseMs: CONVERSATION_TURN_LEASE_MS,
};
const entry = (
  attempt = 1,
  inputId = conversationInputIdSchema.parse(crypto.randomUUID()),
) => ({
  inputId,
  attempt,
  priorityClass: "called" as const,
  requester: { kind: "user" as const, id: "U0QUEUE" },
  takeBy: new Date(now.getTime() + 30_000),
  now,
});
const runtime = () => conversationRuntimeIdSchema.parse(crypto.randomUUID());

let database: Promise<TempDatabase> | undefined;
const pools: Pool[] = [];
/** One API process: its own pool on the shared database. */
async function apiProcess(max = 4): Promise<{ db: Database; pool: Pool }> {
  database ??= createTempDatabase({ prefix: "turn_queue" });
  const pool = new Pool({ connectionString: (await database).url, max });
  pools.push(pool);
  return { db: drizzle(pool, { schema }), pool };
}

/**
 * Every test opens pools of its own (up to 8 connections each). Closing them
 * only after the file would keep the idle connections of all ~35 tests open at
 * once, past PostgreSQL's default of 100 ("too many clients already").
 */
async function closePools(): Promise<void> {
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
}

afterEach(closePools, 60_000);

afterAll(async () => {
  await closePools();
  await (await database)?.drop();
}, 60_000);

if (testDatabaseUrl()) {
  conversationTurnQueueContract("database (Postgres)", async () => {
    const { db, pool } = await apiProcess();
    // The queue is one for the installation: no turn of another test waits.
    await pool.query("DELETE FROM conversation_turn_queue");
    await pool.query("DELETE FROM conversation_runtime_reports");
    const fixture = await conversationTurnQueueFixture(db);
    return {
      queue: createPostgresConversationTurnQueue(db, key),
      turn: fixture.turn,
      token: fixture.token,
      asked: fixture.asked,
      takeBack: fixture.takeBack,
    };
  });

  topicSessionChecksContract("database (Postgres)", async () => {
    const { db } = await apiProcess();
    await db.delete(schema.conversationTopicSessions);
    const fixture = await conversationTurnQueueFixture(db);
    return {
      ledger: createPostgresTopicSessionLedger(db),
      topic: async () => (await fixture.turn()).scope,
      taken: (turn, runtimeId, at) => turnTaken(db, turn, runtimeId, at),
      reported: (turnId, completed, at) =>
        turnReported(db, turnId, completed, at),
      size: () => db.$count(schema.conversationTopicSessions),
    };
  });

  conversationRuntimeTokenContract("database (Postgres)", async () => {
    const { db, pool } = await apiProcess();
    // The queue and the tokens are one for the installation: nothing of
    // another test waits or stands.
    await pool.query("DELETE FROM conversation_turn_queue");
    await pool.query("DELETE FROM conversation_runtime_tokens");
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key);
    return {
      queue,
      tokens: createPostgresConversationRuntimeTokenStore(db, {
        endHeldByTokenIn: queue.endHeldByTokenIn,
      }),
      turn: () => fixture.turn(),
    };
  });
}

integration("the conversation turn queue across API processes (0355)", () => {
  test("two API processes agree a runtime is there, whichever one it asked", async () => {
    const [asked, other] = [await apiProcess(), await apiProcess()];
    await asked.pool.query("DELETE FROM conversation_turn_queue");
    await asked.pool.query("DELETE FROM conversation_runtime_tokens");
    const of = ({ db }: { db: Database }) => {
      const queue = createPostgresConversationTurnQueue(db, key);
      return {
        queue,
        rows: createPostgresConversationRuntimeTokenStore(db, queue),
      };
    };
    const first = of(asked);
    const second = of(other);
    const enrolled = await first.rows.enroll({
      tokenHash: randomBytes(32),
      seat: "runtime-a",
      runtimeId: runtime(),
      via: { kind: "socket" },
      now,
    });
    if (enrolled.outcome !== "enrolled") throw new Error(enrolled.outcome);
    expect((await liveRuntimes({ ...second, now })).runtimes).toBe(0);

    await first.rows.used({ id: enrolled.token.id, now, turnsAtOnce: 8 });

    expect(await liveRuntimes({ ...second, now })).toEqual({
      runtimes: 1,
      turnsAtOnce: 8,
      reportedAt: now,
    });
  });

  test("two API processes answer the same runtime report, whichever one the runtime asked", async () => {
    const asked = await apiProcess();
    await asked.pool.query("DELETE FROM conversation_runtime_reports");
    const other = await apiProcess();
    const first = createPostgresConversationTurnQueue(asked.db, key);
    const second = createPostgresConversationTurnQueue(other.db, key);
    expect(await second.runtimeReport()).toBeNull();

    await first.reportRuntime({
      turnsAtOnce: 30,
      reportedAt: new Date("2026-12-08T03:00:00.000Z"),
    });
    expect(await second.runtimeReport()).toEqual({
      turnsAtOnce: 30,
      reportedAt: new Date("2026-12-08T03:00:00.000Z"),
    });
    await second.reportRuntime({
      turnsAtOnce: 8,
      reportedAt: new Date("2026-12-08T03:00:20.000Z"),
    });
    expect(await first.runtimeReport()).toEqual({
      turnsAtOnce: 8,
      reportedAt: new Date("2026-12-08T03:00:20.000Z"),
    });
  });

  test("a turn queued before a restart is still there, and the next runtime takes it", async () => {
    const before = await apiProcess();
    await before.pool.query("DELETE FROM conversation_turn_queue");
    const fixture = await conversationTurnQueueFixture(before.db);
    const turn = await fixture.turn();
    expect(
      await createPostgresConversationTurnQueue(before.db, key).enqueue(
        turn,
        entry(),
      ),
    ).toBe("queued");
    await before.pool.end();
    pools.splice(pools.indexOf(before.pool), 1);

    const after = await apiProcess();
    const queue = createPostgresConversationTurnQueue(after.db, key);
    const runtimeId = runtime();
    const taken = await queue.lease({ runtimeId, ...lease });
    expect(taken).toMatchObject({
      turn_id: turn.turn_id,
      provider: turn.provider,
      fresh_input: turn.fresh_input,
    });
    if (taken === null) throw new Error("not taken");
    expect(
      await queue.report({
        turnId: turn.turn_id,
        leaseId: taken.lease_id,
        runtimeId,
        result: { outcome: "completed", text: "answer" },
        now,
      }),
    ).toBe("recorded");
    expect(await queue.outcome(turn.turn_id, now)).toEqual({
      outcome: "completed",
      text: "answer",
    });
  }, 60_000);

  test("two API processes see one queue, and each turn is leased to one runtime once", async () => {
    const a = await apiProcess();
    const b = await apiProcess();
    await a.pool.query("DELETE FROM conversation_turn_queue");
    const fixture = await conversationTurnQueueFixture(a.db);
    const queues = [
      createPostgresConversationTurnQueue(a.db, key),
      createPostgresConversationTurnQueue(b.db, key),
    ];
    const turns = await Promise.all(
      Array.from({ length: 8 }, () => fixture.turn()),
    );
    for (const [index, turn] of turns.entries()) {
      await queues[index % 2]?.enqueue(turn, entry());
    }

    const taken = await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        queues[index % 2]?.lease({ runtimeId: runtime(), ...lease }),
      ),
    );
    const ids = taken.flatMap((turn) => (turn ? [turn.turn_id] : []));
    expect(ids).toHaveLength(8);
    expect(new Set(ids)).toEqual(new Set(turns.map((turn) => turn.turn_id)));
  }, 60_000);

  test("two processes leasing at once hand out one turn of a topic, not both", async () => {
    const a = await apiProcess();
    const b = await apiProcess();
    await a.pool.query("DELETE FROM conversation_turn_queue");
    const fixture = await conversationTurnQueueFixture(a.db);
    const first = await fixture.turn();
    const second = await fixture.turn(first);
    const queueA = createPostgresConversationTurnQueue(a.db, key);
    const queueB = createPostgresConversationTurnQueue(b.db, key);
    await queueA.enqueue(first, entry());
    await queueB.enqueue(second, entry());

    const taken = await Promise.all([
      queueA.lease({ runtimeId: runtime(), ...lease }),
      queueB.lease({ runtimeId: runtime(), ...lease }),
    ]);
    expect(taken.flatMap((turn) => (turn ? [turn.turn_id] : []))).toEqual([
      first.turn_id,
    ]);
  }, 60_000);

  test("one event delivered twice to two processes queues one first attempt, and its retry goes in apart", async () => {
    const a = await apiProcess();
    const b = await apiProcess();
    await a.pool.query("DELETE FROM conversation_turn_queue");
    const fixture = await conversationTurnQueueFixture(a.db);
    const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
    const first = await fixture.turn();
    const again = await fixture.turn(first);
    const retry = await fixture.turn(first);
    const queueA = createPostgresConversationTurnQueue(a.db, key);
    const queueB = createPostgresConversationTurnQueue(b.db, key);

    const results = await Promise.all([
      queueA.enqueue(first, entry(1, inputId)),
      queueB.enqueue(again, entry(1, inputId)),
      queueB.enqueue(retry, entry(2, inputId)),
    ]);
    expect([...results].sort()).toEqual(["duplicate", "queued", "queued"]);
    const rows = await a.pool.query<{ attempt: number }>(
      "SELECT attempt FROM conversation_turn_queue WHERE input_id = $1 ORDER BY attempt",
      [inputId],
    );
    expect(rows.rows.map((row) => row.attempt)).toEqual([1, 2]);
  }, 60_000);
});

/** Whether `atLeast` backends of the database other than `except` wait on a lock, looked at for five seconds. */
async function waitsOnLock(
  pool: Pool,
  except: number,
  atLeast = 1,
): Promise<boolean> {
  for (let tries = 0; tries < 100; tries += 1) {
    const { rows } = await pool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> $1
         AND wait_event_type = 'Lock'`,
      [except],
    );
    if ((rows[0]?.waiting ?? 0) >= atLeast) return true;
    await Bun.sleep(50);
  }
  return false;
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, Bun.sleep(ms).then(() => "still waiting" as const)]);

/**
 * `db`, with `then` run once, right after the first of its transactions that
 * tried a lock another call held and did not get it.
 */
function afterFirstRefusedLock(db: Database, then: () => Promise<unknown>) {
  const state = { refused: false, ran: false };
  const watched = (tx: Database) =>
    new Proxy(tx, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop !== "execute") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (query: Parameters<Database["execute"]>[0]) => {
          const result = await target.execute(query);
          const rows = (result as { rows?: { taken?: unknown }[] }).rows ?? [];
          if (rows.some((row) => row.taken === false)) state.refused = true;
          return result;
        };
      },
    });
  const wrapped = new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop !== "transaction") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (
        work: (tx: Database) => Promise<unknown>,
        config?: Parameters<Database["transaction"]>[1],
      ) => {
        const result = await target.transaction(
          (tx) => work(watched(tx as Database)),
          config,
        );
        if (state.refused && !state.ran) {
          state.ran = true;
          await then();
        }
        return result;
      };
    },
  });
  return { db: wrapped, state };
}

integration(
  "the conversation turn queue locks one topic, not the whole queue",
  () => {
    test("two processes lease turns of two topics at once: a lease held on one topic does not hold up the other", async () => {
      const a = await apiProcess();
      const b = await apiProcess();
      await a.pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(a.db);
      const first = await fixture.turn();
      const other = await fixture.turn();
      const queueA = createPostgresConversationTurnQueue(a.db, key);
      const queueB = createPostgresConversationTurnQueue(b.db, key);
      await queueA.enqueue(first, entry());
      await queueA.enqueue(other, entry());
      const holder = await a.pool.connect();
      try {
        await holder.query("BEGIN");
        const { rows } = await holder.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        // A's lease of the first stops part way, its topic's lock held.
        await holder.query(
          "SELECT 1 FROM conversation_turn_queue WHERE turn_id = $1 FOR UPDATE",
          [first.turn_id],
        );
        const leasingFirst = queueA.lease({ runtimeId: runtime(), ...lease });
        expect(await waitsOnLock(a.pool, rows[0]?.pid ?? 0)).toBe(true);

        const taken = await within(
          queueB.lease({ runtimeId: runtime(), ...lease }),
          5_000,
        );
        expect(taken === "still waiting" ? taken : taken?.turn_id).toBe(
          other.turn_id,
        );
        await holder.query("ROLLBACK");
        expect((await leasingFirst)?.turn_id).toBe(first.turn_id);
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        holder.release();
      }
    }, 60_000);

    test("a lease held on a topic keeps that topic's next turn from another process until it ends", async () => {
      const a = await apiProcess();
      const b = await apiProcess();
      await a.pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(a.db);
      const first = await fixture.turn();
      const second = await fixture.turn(first);
      const queueA = createPostgresConversationTurnQueue(a.db, key);
      const queueB = createPostgresConversationTurnQueue(b.db, key);
      await queueA.enqueue(first, entry());
      await queueA.enqueue(second, entry());
      const holder = await a.pool.connect();
      try {
        await holder.query("BEGIN");
        const { rows } = await holder.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        await holder.query(
          "SELECT 1 FROM conversation_turn_queue WHERE turn_id = $1 FOR UPDATE",
          [first.turn_id],
        );
        const leasingFirst = queueA.lease({ runtimeId: runtime(), ...lease });
        expect(await waitsOnLock(a.pool, rows[0]?.pid ?? 0)).toBe(true);
        const leasingSecond = queueB.lease({ runtimeId: runtime(), ...lease });
        expect(await within(leasingSecond, 1_000)).toBe("still waiting");
        await holder.query("ROLLBACK");
        expect(
          (await Promise.all([leasingFirst, leasingSecond])).map(
            (turn) => turn?.turn_id ?? null,
          ),
        ).toEqual([first.turn_id, null]);
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        holder.release();
      }
    }, 60_000);

    test("with its runtime busy till past it, an overheard post's turn three minutes after the post ends unrun: nothing handed out, its judgment answered no_decision, one more on its channel's stale count, nothing for Slack", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      expect(await staleOverheardTurnScene(db, key)).toEqual({
        issued: "issued",
        out: 2,
        atLeaseBy: "pending",
        offered: null,
        past: { outcome: "failed", reason: "stale" },
        ended: "recorded",
        written: [true, false],
        answer: "no_decision",
        staleCount: [1],
        outbox: 0,
      });
    }, 60_000);

    test("M1 that chose a thread's reply while a lease of the thread's turn was part way does not claim it: under the topic's lock it sees the turn out", async () => {
      const a = await apiProcess();
      const b = await apiProcess();
      await a.pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(a.db);
      const turn = await fixture.turn();
      const queue = createPostgresConversationTurnQueue(a.db, key);
      const judgments = createPostgresM1JudgmentStore(b.db);
      await queue.enqueue(turn, entry());
      const reply = await heldReply(a.db, turn);
      const holder = await a.pool.connect();
      try {
        await holder.query("BEGIN");
        const { rows } = await holder.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        const pid = rows[0]?.pid ?? 0;
        // The lease stops part way: its topic's lock held, the turn not out.
        await holder.query(
          "SELECT 1 FROM conversation_turn_queue WHERE turn_id = $1 FOR UPDATE",
          [turn.turn_id],
        );
        const leasing = queue.lease({ runtimeId: runtime(), ...lease });
        expect(await waitsOnLock(a.pool, pid)).toBe(true);
        // M1 reads no turn out, chooses the reply, and waits for the lock.
        const claiming = judgments.claimReplies({ now });
        expect(await waitsOnLock(a.pool, pid, 2)).toBe(true);
        await holder.query("ROLLBACK");

        expect((await leasing)?.turn_id).toBe(turn.turn_id);
        await claiming;
        const { rows: judgment } = await a.pool.query<{ claimed: boolean }>(
          "SELECT claimed_at IS NOT NULL AS claimed FROM conversation_judgments WHERE input_id = $1",
          [reply],
        );
        expect(judgment).toEqual([{ claimed: false }]);
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        holder.release();
      }
    }, 60_000);

    test("a topic's first queued turn goes first, though its lock was held when the lease tried it and free a moment on", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const first = await fixture.turn();
      const second = await fixture.turn(first);
      const enqueuer = createPostgresConversationTurnQueue(db, key);
      await enqueuer.enqueue(first, entry());
      await enqueuer.enqueue(second, entry());
      const holder = await pool.connect();
      try {
        // Another call on the topic (an enqueue, a report) holds its lock.
        await holder.query("BEGIN");
        await holder.query(
          "SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'), hashtext($1::text))",
          [first.scope.topic_id],
        );
        // It lets go right after the lease's first try at the topic.
        const leasing = afterFirstRefusedLock(db, () => holder.query("COMMIT"));
        const taken = await createPostgresConversationTurnQueue(
          leasing.db,
          key,
        ).lease({ runtimeId: runtime(), ...lease });
        expect(leasing.state).toEqual({ refused: true, ran: true });
        expect(taken?.turn_id).toBe(first.turn_id);
        const { rows } = await pool.query(
          "SELECT turn_id, state FROM conversation_turn_queue ORDER BY seq",
        );
        expect(rows).toEqual([
          { turn_id: first.turn_id, state: "leased" },
          { turn_id: second.turn_id, state: "queued" },
        ]);
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        holder.release();
      }
    }, 60_000);

    test("a called turn whose topic's lock was held when the lease tried it is handed out, not an overheard turn whose topic was free", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const enqueuer = createPostgresConversationTurnQueue(db, key);
      const called = await fixture.turn();
      const overheard = await fixture.turn();
      await enqueuer.enqueue(called, entry());
      await enqueuer.enqueue(overheard, {
        ...entry(),
        priorityClass: "overheard",
        requester: { kind: "agent", id: "agent-overheard" },
      });
      const holder = await pool.connect();
      try {
        // Another call on the called turn's topic (an enqueue, a report)
        // holds its lock, and lets go right after the lease's first try.
        await holder.query("BEGIN");
        await holder.query(
          "SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'), hashtext($1::text))",
          [called.scope.topic_id],
        );
        const leasing = afterFirstRefusedLock(db, () => holder.query("COMMIT"));
        const taken = await createPostgresConversationTurnQueue(
          leasing.db,
          key,
        ).lease({ runtimeId: runtime(), ...lease });
        expect(leasing.state).toEqual({ refused: true, ran: true });
        expect(taken?.turn_id).toBe(called.turn_id);
        const { rows } = await pool.query(
          "SELECT state FROM conversation_turn_queue WHERE turn_id = $1",
          [overheard.turn_id],
        );
        expect(rows).toEqual([{ state: "queued" }]);
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        holder.release();
      }
    }, 60_000);

    test("eight connections leasing and ending thirty times each hand out every topic's turns in the order queued, each once", async () => {
      const { db, pool } = await apiProcess(8);
      const watcher = await apiProcess(1);
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const queue = createPostgresConversationTurnQueue(db, key);
      const topics: Awaited<ReturnType<typeof fixture.turn>>[][] = [];
      for (let t = 0; t < 4; t += 1) {
        const head = await fixture.turn();
        topics.push([head]);
        for (let i = 1; i < 30; i += 1) {
          topics[t]?.push(await fixture.turn(head));
        }
      }
      // Queued in turn across topics, so each topic's turns are spread out.
      for (let i = 0; i < 30; i += 1) {
        for (const turns of topics) {
          const turn = turns[i];
          if (turn) await queue.enqueue(turn, entry());
        }
      }
      const leasedInOrder = new Map<string, string[]>();
      const leased: string[] = [];
      let running = true;
      let twoOut = 0;
      const watching = (async () => {
        while (running) {
          const { rows } = await watcher.pool.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM (
               SELECT topic_id FROM conversation_turn_queue
               WHERE state = 'leased' GROUP BY topic_id HAVING count(*) > 1) two`,
          );
          twoOut += rows[0]?.n ?? 0;
          await Bun.sleep(1);
        }
      })();
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          for (let round = 0; round < 30; round += 1) {
            const runtimeId = runtime();
            const turn = await queue.lease({ runtimeId, ...lease });
            if (turn === null) continue;
            leased.push(turn.turn_id);
            const topic = turn.scope.topic_id;
            leasedInOrder.set(topic, [
              ...(leasedInOrder.get(topic) ?? []),
              turn.turn_id,
            ]);
            expect(
              await queue.report({
                turnId: turn.turn_id,
                leaseId: turn.lease_id,
                runtimeId,
                result: { outcome: "completed", text: "answer" },
                now,
              }),
            ).toBe("recorded");
          }
        }),
      );
      running = false;
      await watching;

      expect(twoOut).toBe(0);
      expect(new Set(leased).size).toBe(leased.length);
      expect(leased.length).toBeGreaterThanOrEqual(30);
      for (const turns of topics) {
        const topic = turns[0]?.scope.topic_id ?? "";
        const order = leasedInOrder.get(topic) ?? [];
        // Each topic's leases are the first of its turns, as queued.
        expect(order).toEqual(
          turns.slice(0, order.length).map((turn) => turn.turn_id),
        );
      }
    }, 120_000);

    test("a queued turn's row says who waits on it and who it is for, as its enqueue said", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const queue = createPostgresConversationTurnQueue(db, key);
      const mention = await fixture.turn();
      const unasked = await fixture.turn();
      await queue.enqueue(mention, {
        ...entry(),
        priorityClass: "called",
        requester: { kind: "user", id: "U0P2REQ" },
      });
      await queue.enqueue(unasked, {
        ...entry(),
        priorityClass: "overheard",
        requester: { kind: "agent", id: "agent-p2" },
      });
      const { rows } = await pool.query(
        `SELECT turn_id, priority_class, requester_kind, requester_id
       FROM conversation_turn_queue ORDER BY seq`,
      );
      expect(rows).toEqual([
        {
          turn_id: mention.turn_id,
          priority_class: "called",
          requester_kind: "user",
          requester_id: "U0P2REQ",
        },
        {
          turn_id: unasked.turn_id,
          priority_class: "overheard",
          requester_kind: "agent",
          requester_id: "agent-p2",
        },
      ]);
      // A class without who it is for, or one not known, is no row.
      await expect(
        pool.query(
          "UPDATE conversation_turn_queue SET requester_id = NULL WHERE turn_id = $1",
          [mention.turn_id],
        ),
      ).rejects.toThrow(/conversation_turn_queue_priority_check/);
      await expect(
        pool.query(
          "UPDATE conversation_turn_queue SET priority_class = 'urgent' WHERE turn_id = $1",
          [mention.turn_id],
        ),
      ).rejects.toThrow(/conversation_turn_queue_priority_check/);
    }, 60_000);

    test("a turn queued with no class and no requester, as an older API image queues it, is handed out as a called turn of nobody", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const queue = createPostgresConversationTurnQueue(db, key);
      const caller = { kind: "user", id: "U0P3CALLER" } as const;
      const [held, engaged, old, called] = [
        await fixture.turn(),
        await fixture.turn(),
        await fixture.turn(),
        await fixture.turn(),
      ];
      await queue.enqueue(held, { ...entry(), requester: caller });
      const runtimeId = runtime();
      // The caller has one turn out from here on.
      expect((await queue.lease({ runtimeId, ...lease }))?.turn_id).toBe(
        held.turn_id,
      );
      await queue.enqueue(engaged, {
        ...entry(),
        priorityClass: "engaged",
        requester: { kind: "agent", id: "agent-p3" },
      });
      await queue.enqueue(called, { ...entry(), requester: caller });
      await queue.enqueue(old, entry());
      await pool.query(
        `UPDATE conversation_turn_queue
         SET priority_class = NULL, requester_kind = NULL, requester_id = NULL
         WHERE turn_id = $1`,
        [old.turn_id],
      );

      const taken = [];
      for (let i = 0; i < 3; i += 1) {
        taken.push((await queue.lease({ runtimeId, ...lease }))?.turn_id);
      }

      expect(taken).toEqual([
        // Queued last, and still before the engaged turn, as a called turn,
        // and before the called turn of a requester with a turn out, as
        // nobody's.
        old.turn_id,
        called.turn_id,
        engaged.turn_id,
      ]);
    }, 60_000);

    test("one runtime holds the turns of two topics at once, and the first topic's second turn stays queued until its first ends", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const queue = createPostgresConversationTurnQueue(db, key);
      const first = await fixture.turn();
      const second = await fixture.turn(first);
      const other = await fixture.turn();
      for (const turn of [first, second, other]) {
        await queue.enqueue(turn, entry());
      }
      const runtimeId = runtime();
      const states = async () =>
        (
          await pool.query(
            `SELECT turn_id, state, runtime_id FROM conversation_turn_queue ORDER BY seq`,
          )
        ).rows;

      const a = await queue.lease({ runtimeId, ...lease });
      const b = await queue.lease({ runtimeId, ...lease });

      expect([a?.turn_id, b?.turn_id]).toEqual([first.turn_id, other.turn_id]);
      expect(await queue.lease({ runtimeId, ...lease })).toBeNull();
      expect(await states()).toEqual([
        { turn_id: first.turn_id, state: "leased", runtime_id: runtimeId },
        { turn_id: second.turn_id, state: "queued", runtime_id: null },
        { turn_id: other.turn_id, state: "leased", runtime_id: runtimeId },
      ]);

      if (a === null) throw new Error("the first turn was not leased");
      await queue.report({
        turnId: a.turn_id,
        leaseId: a.lease_id,
        runtimeId,
        result: { outcome: "completed", text: "answer" },
        now,
      });
      expect((await queue.lease({ runtimeId, ...lease }))?.turn_id).toBe(
        second.turn_id,
      );
      expect(await states()).toEqual([
        { turn_id: first.turn_id, state: "ended", runtime_id: runtimeId },
        { turn_id: second.turn_id, state: "leased", runtime_id: runtimeId },
        { turn_id: other.turn_id, state: "leased", runtime_id: runtimeId },
      ]);
    }, 60_000);

    test("turns of three topics are handed out in the order they were queued", async () => {
      const a = await apiProcess();
      const b = await apiProcess();
      await a.pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(a.db);
      const queueA = createPostgresConversationTurnQueue(a.db, key);
      const queueB = createPostgresConversationTurnQueue(b.db, key);
      const turns = [
        await fixture.turn(),
        await fixture.turn(),
        await fixture.turn(),
      ];
      for (const turn of turns) await queueA.enqueue(turn, entry());
      const taken = [];
      for (const queue of [queueB, queueA, queueB]) {
        taken.push(
          (await queue.lease({ runtimeId: runtime(), ...lease }))?.turn_id,
        );
      }
      expect(taken).toEqual(turns.map((turn) => turn.turn_id));
    }, 60_000);

    test("a lease of one topic's turn first ends another topic's turn whose lease ran out, and a waiting one past its leaseBy", async () => {
      const { db, pool } = await apiProcess();
      await pool.query("DELETE FROM conversation_turn_queue");
      const fixture = await conversationTurnQueueFixture(db);
      const queue = createPostgresConversationTurnQueue(db, key);
      const expiring = await fixture.turn();
      const running = await fixture.turn();
      const late = await fixture.turn(running);
      const next = await fixture.turn();
      await queue.enqueue(expiring, entry());
      await queue.enqueue(running, entry());
      await queue.enqueue(late, {
        ...entry(),
        // Handed out now it would be in time, and no longer twenty seconds on.
        leaseBy: new Date(now.getTime() + 10_000),
      });
      await queue.enqueue(next, {
        ...entry(),
        takeBy: new Date(now.getTime() + 60_000),
      });
      expect(
        (
          await queue.lease({
            runtimeId: runtime(),
            now,
            leaseMs: 1_000,
          })
        )?.turn_id,
      ).toBe(expiring.turn_id);
      expect(
        (await queue.lease({ runtimeId: runtime(), ...lease }))?.turn_id,
      ).toBe(running.turn_id);
      const states = async () =>
        (
          await pool.query(
            "SELECT turn_id, state, outcome FROM conversation_turn_queue ORDER BY seq",
          )
        ).rows;
      expect(await states()).toEqual([
        { turn_id: expiring.turn_id, state: "leased", outcome: null },
        { turn_id: running.turn_id, state: "leased", outcome: null },
        { turn_id: late.turn_id, state: "queued", outcome: null },
        { turn_id: next.turn_id, state: "queued", outcome: null },
      ]);

      const later = new Date(now.getTime() + 20_000);
      expect(
        (
          await queue.lease({
            runtimeId: runtime(),
            now: later,
            leaseMs: CONVERSATION_TURN_LEASE_MS,
          })
        )?.turn_id,
      ).toBe(next.turn_id);
      expect(await states()).toEqual([
        {
          turn_id: expiring.turn_id,
          state: "ended",
          outcome: { outcome: "failed", reason: "lease_expired" },
        },
        { turn_id: running.turn_id, state: "leased", outcome: null },
        {
          turn_id: late.turn_id,
          state: "ended",
          outcome: { outcome: "failed", reason: "stale" },
        },
        { turn_id: next.turn_id, state: "leased", outcome: null },
      ]);
    }, 60_000);
  },
);

integration("turns and judgments across API processes", () => {
  test("two processes leasing at once, twenty-four asks for eleven turns no person called, hand out each turn once", async () => {
    const a = await apiProcess(8);
    const b = await apiProcess(8);
    await a.pool.query("DELETE FROM conversation_turn_queue");
    const fixture = await conversationTurnQueueFixture(a.db);
    const queues = [
      createPostgresConversationTurnQueue(a.db, key),
      createPostgresConversationTurnQueue(b.db, key),
    ];
    for (let i = 0; i < 11; i += 1) {
      await queues[i % 2]?.enqueue(await fixture.turn(), {
        ...entry(),
        priorityClass: "engaged",
        requester: { kind: "agent", id: "agent-asks" },
      });
    }

    const taken = await Promise.all(
      Array.from({ length: 24 }, (_, index) =>
        queues[index % 2]?.lease({ runtimeId: runtime(), ...lease }),
      ),
    );
    const handed = taken.flatMap((turn) =>
      turn == null ? [] : [turn.turn_id],
    );
    const { rows } = await a.pool.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM conversation_turn_queue WHERE state = 'leased'`,
    );

    expect([handed.length, new Set(handed).size]).toEqual([11, 11]);
    expect(rows).toEqual([{ total: 11 }]);
  }, 60_000);

  test("two processes leasing at once the last turn queued hand it out once", async () => {
    const a = await apiProcess(8);
    const b = await apiProcess(8);
    await a.pool.query("DELETE FROM conversation_turn_queue");
    const fixture = await conversationTurnQueueFixture(a.db);
    const queueA = createPostgresConversationTurnQueue(a.db, key);
    const queueB = createPostgresConversationTurnQueue(b.db, key);
    for (let round = 0; round < 10; round += 1) {
      await a.pool.query("DELETE FROM conversation_turn_queue");
      for (let i = 0; i < 4; i += 1) {
        await queueA.enqueue(await fixture.turn(), {
          ...entry(),
          requester: { kind: "user", id: `U0LAST${round}x${i}` },
        });
      }
      // Three of four out: both processes ask for the last at once.
      for (let i = 0; i < 3; i += 1) {
        await queueA.lease({ runtimeId: runtime(), ...lease });
      }
      const taken = await Promise.all([
        queueA.lease({ runtimeId: runtime(), ...lease }),
        queueB.lease({ runtimeId: runtime(), ...lease }),
      ]);
      expect([round, taken.filter((turn) => turn !== null).length]).toEqual([
        round,
        1,
      ]);
    }
  }, 120_000);

  test("a thread's turn leased by one process as the reply's judgment comes back from its 429 wait on another: where the turn went out the judgment makes no other call, and where the judgment took its thread back first the turn is not handed out; never both", async () => {
    const a = await apiProcess(8);
    const b = await apiProcess(8);
    const fixture = await conversationTurnQueueFixture(a.db);
    const queue = createPostgresConversationTurnQueue(a.db, key);
    const store = createPostgresM1JudgmentStore(b.db);
    for (let round = 0; round < 10; round += 1) {
      await a.pool.query("DELETE FROM conversation_turn_queue");
      const turn = await fixture.turn();
      const input = await heldReply(a.db, turn);
      // Claimed on the database's clock, which its thread's turns are read
      // against; a person's mention of the thread waits queued behind it.
      const { rows } = await a.pool.query<{ id: string }>(
        `UPDATE conversation_judgments SET claimed_at = now()
         WHERE input_id = $1 RETURNING id`,
        [input],
      );
      const on = { reply: rows[0]?.id as never };
      await queue.enqueue(turn, {
        ...entry(),
        takeBy: new Date(Date.now() + 30_000),
        now: new Date(),
      });
      // The thread is what one of them must leave to the other.
      let elapsed = 0;
      const calls: number[] = [];
      let leasing: ReturnType<typeof queue.lease> | undefined;
      const judge = createM1Judge({
        gate: async () => true,
        bots: async () => {
          throw new Error("no post names anyone");
        },
        release: async () => ({
          outcome: "ready",
          releaseId: "release-race",
          connectionId: "connection-race",
          model: "model-race",
          instructions: "",
        }),
        context: {
          assemble: async (_ref, fitted) => ({
            ...fitContext({ ...fitted, fragments: [] }),
            unreadable: 0,
            summaryVersion: 0,
          }),
        },
        executor: {
          run: (async (call: { attempt: number }) => {
            calls.push(call.attempt);
            return calls.length === 1
              ? {
                  outcome: "provider_error",
                  callId: crypto.randomUUID(),
                  status: 429,
                  retryable: true,
                }
              : {
                  outcome: "answered",
                  callId: crypto.randomUUID(),
                  // What a second call on the old context could answer.
                  value: {
                    decision: "speak",
                    reason: "needs_agent",
                    reply_to: null,
                  },
                };
          }) as never,
        },
        clock: () => Date.now() + elapsed,
        // Its wait is over at once, and the other process leases the
        // thread's turn as the judgment asks for its thread back.
        sleep: async (ms) => {
          elapsed += ms;
          leasing ??= queue.lease({
            runtimeId: runtime(),
            now: new Date(),
            leaseMs: CONVERSATION_TURN_LEASE_MS,
          });
        },
      });
      const subject: M1Subject = {
        grade: "m1",
        workspaceId: turn.scope.workspace_id,
        agentId: turn.scope.agent_id,
        conversationId: turn.scope.conversation_id,
        teamId: "T0QUEUE",
        channelId: "C0QUEUE",
        topicId: turn.scope.topic_id,
        key: input,
        posts: [
          {
            inputId: input,
            ts: "1700000900.000001",
            body: "a reply",
            receivedAt: new Date(),
            editMark: null,
            sources: [],
          },
        ],
      };
      const judgment = await judge.judge(subject, {
        wait: {
          till: new Date(Date.now() + 120_000),
          start: (until) => store.waiting(on, until),
          resume: () => store.waited(on),
        },
      });
      const handedOut = (await leasing) != null;

      // The turn out: one call. The thread taken back first: no turn out.
      expect([round, handedOut, calls]).toEqual(
        handedOut ? [round, true, [1]] : [round, false, [1, 2]],
      );
      if (handedOut) {
        // Left to the turn: not called, and no failure of the provider's.
        expect(judgment.record?.verdict).toEqual({
          outcome: "not_called",
          decision: "quiet",
          reason: "concurrency_limited",
        });
      }
      await store.finishReply(on.reply, null);
    }
  }, 120_000);
});

integration(
  "a runtime token taken back while its runtime asks for a turn",
  () => {
    test("B8 leaves no turn leased under it, whichever of the two got there first", async () => {
      const asking = await apiProcess();
      const revoking = await apiProcess();
      await asking.pool.query("DELETE FROM conversation_turn_queue");
      await asking.pool.query("DELETE FROM conversation_runtime_tokens");
      const fixture = await conversationTurnQueueFixture(asking.db);
      const queue = createPostgresConversationTurnQueue(asking.db, key);
      const revokingQueue = createPostgresConversationTurnQueue(
        revoking.db,
        key,
      );
      const tokens = createPostgresConversationRuntimeTokenStore(revoking.db, {
        endHeldByTokenIn: revokingQueue.endHeldByTokenIn,
      });
      const outcomes = new Set<string>();
      for (let round = 0; round < 12; round += 1) {
        const runtimeId = runtime();
        const enrolled = await tokens.enroll({
          tokenHash: randomBytes(32),
          seat: `runtime-${round}`,
          runtimeId,
          via: { kind: "socket" },
          now,
        });
        if (enrolled.outcome !== "enrolled") throw new Error(enrolled.outcome);
        const { id, seat, origin } = enrolled.token;
        const turn = await fixture.turn();
        expect(await queue.enqueue(turn, entry())).toBe("queued");

        const [leased, revoked] = await Promise.all([
          queue.lease({ runtimeId, ...lease, token: { id, seat, origin } }),
          tokens.revoke({ id, reason: "operator", now }),
        ]);

        const { rows } = await asking.pool.query<{ state: string }>(
          "SELECT state FROM conversation_turn_queue WHERE turn_id = $1",
          [turn.turn_id],
        );
        const state = rows[0]?.state;
        // Leased first: the revoke ended it. Revoked first: it was never leased.
        expect(state).not.toBe("leased");
        expect(revoked?.endedTurnIds).toEqual(
          leased === null ? [] : [turn.turn_id],
        );
        expect(state).toBe(leased === null ? "queued" : "ended");
        outcomes.add(leased === null ? "revoked first" : "leased first");
        await asking.pool.query("DELETE FROM conversation_turn_queue");
      }
      expect(outcomes.size).toBeGreaterThan(0);
    }, 120_000);
  },
);

integration("a topic's engine across API processes", () => {
  /** An API process's half of the runtime protocol, as the API wires it. */
  async function api(
    options: { pollMs?: number; wakeup?: ConversationTurnWakeup } = {},
  ) {
    const { db } = await apiProcess();
    const queue = createPostgresConversationTurnQueue(db, key);
    return createConversationRuntimeTurns({
      queue,
      topicSessions: createTopicSessionChecks({
        contexts: createPostgresTopicTurnContexts(db, async () => "internal"),
        turns: createPostgresConversationReadToolStore(db),
        ledger: createPostgresTopicSessionLedger(db),
        progress: async () => ({ threadOnly: false, unseen: [] }),
        outsidersRead: async () => false,
        instructions: async () => "",
      }),
      ...options,
    });
  }
  type Api = Awaited<ReturnType<typeof api>>;

  /** A topic, two runtimes, and what the server and a runtime do of a turn. */
  async function scene() {
    const { db, pool } = await apiProcess();
    await pool.query("DELETE FROM conversation_turn_queue");
    await pool.query("DELETE FROM conversation_runtime_tokens");
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key);
    const seated = async (seat: string) => {
      const token = await fixture.token(seat, "enrolled");
      return { runtimeId: runtime(), token };
    };
    type Seated = Awaited<ReturnType<typeof seated>>;
    let topic: QueuedConversationTurn | undefined;
    return {
      a: await seated("runtime-a"),
      b: await seated("runtime-b"),
      async queued() {
        const turn = await fixture.turn(topic);
        topic ??= turn;
        const at = new Date();
        await queue.enqueue(turn, {
          ...entry(),
          now: at,
          takeBy: new Date(at.getTime() + 30_000),
        });
        return turn.turn_id;
      },
      async take(on: Api, by: Seated, waitMs = 0) {
        await fixture.asked(by.token, new Date());
        return on.nextTurn({ ...by, waitMs });
      },
      /** Its decision ended the turn, and then its runtime reports it. */
      async report(on: Api, by: Seated, turn: ConversationRuntimeTurn) {
        await endedConversationTurn(db, {
          turnId: turn.turn_id,
          end: {
            state: "decided",
            decision: "reply",
            reason: null,
            answer: "",
          },
        });
        const recorded = await on.turnResult({
          ...by,
          turnId: turn.turn_id,
          leaseId: turn.lease_id,
          result: { outcome: "completed", text: "answer" },
        });
        expect(recorded).toBe("recorded");
      },
    };
  }

  test("two API processes keep one topic's session: handed out by one, reported to the other, kept by either", async () => {
    const [one, two] = [await api(), await api()];
    const s = await scene();
    const sessions: (string | undefined)[] = [];
    for (const [handing, told, by] of [
      [one, two, s.a],
      [two, one, s.a],
      [one, two, s.a],
      [one, one, s.a],
      [two, two, s.a],
      // Another runtime starts anew, and keeps it from then on.
      [one, two, s.b],
      [two, one, s.b],
    ] as const) {
      await s.queued();
      // Another runtime takes it only once its head start is over.
      const turn = await s.take(handing, by, 5_000);
      if (turn === null) throw new Error("no turn was taken");
      sessions.push(turn.topic_session);
      await s.report(told, by, turn);
    }
    expect(sessions).toEqual([
      "drop",
      "keep",
      "keep",
      "keep",
      "keep",
      "drop",
      "keep",
    ]);
  }, 60_000);

  test("a topic's next turn goes to the runtime with its engine, each asking another API process, and to the other within a moment of the head start once that one stops asking", async () => {
    // Told of no change: only the time a head start ends wakes its wait.
    const deaf: ConversationTurnWakeup = {
      listening: true,
      wait: (signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
    };
    const [one, two] = [await api({ pollMs: 20 }), await api({ pollMs: 20 })];
    const waiting = await api({ wakeup: deaf });
    const s = await scene();
    await s.queued();
    let turn = await s.take(one, s.a);
    for (let round = 0; round < 5; round += 1) {
      if (turn === null) throw new Error("no turn was taken");
      await s.report(one, s.a, turn);
      const asks = [s.take(two, s.b, 700), s.take(one, s.a, 700)] as const;
      const next = await s.queued();
      const [other, holder] = await Promise.all(asks);
      expect([other, holder?.turn_id, holder?.topic_session]).toEqual([
        null,
        next,
        "keep",
      ]);
      turn = holder;
    }
    if (turn === null) throw new Error("no turn was taken");
    await s.report(one, s.a, turn);
    const from = Date.now();
    const last = await s.queued();
    const moved = await s.take(waiting, s.b, 20_000);
    const waited = Date.now() - from;
    expect([moved?.turn_id, moved?.topic_session]).toEqual([last, "drop"]);
    expect(waited).toBeGreaterThanOrEqual(
      CONVERSATION_TOPIC_HOLDER_HEAD_START_MS,
    );
    // Well before the look a wait makes every 5 s on its own.
    expect(waited).toBeLessThan(3_500);
  }, 60_000);
});
