import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { WaitId } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import {
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { cleanupKeepOf } from "../sessions/cleanup-keep.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  armedWait,
  checksSeen,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { getWait } from "./wait-store.ts";

/**
 * Servers side by side on separate connections, which PGlite, one statement
 * at a time, cannot show: each wait is read by one and woken once.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;
const SERVERS = 4;

integration("waits read and woken by several servers on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "wait_wakes_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const atOnce = <T>(run: () => Promise<T>) =>
    Promise.all(Array.from({ length: SERVERS }, run));

  /** Returns once one connection waits for a lock another holds. */
  async function untilBlocked() {
    const blocked = async () =>
      (
        await pool.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        )
      ).rowCount;
    for (let n = 0; n < 200 && (await blocked()) === 0; n += 1) {
      await Bun.sleep(25);
    }
    expect(await blocked()).toBe(1);
  }

  test("one server reads each due wait, and passes at once queue one turn for it", async () => {
    const world = await waitWorld(db);
    const armed: { id: WaitId; at: WaitWorld }[] = [];
    for (let n = 0; n < 5; n += 1) {
      const at = { ...world, sessionId: await waitSession(db, world) };
      armed.push({ id: await armedWait(db, at), at });
    }
    const store = createPostgresWaitReadStore(db);
    const claims = (
      await atOnce(() => store.claimDue({ limit: 10, leaseMs: 120_000 }))
    ).flat();
    expect(claims.map((wait) => wait.id).sort()).toEqual(
      armed.map(({ id }) => id).sort(),
    );
    // Each answer comes twice, as from a server that lost its lease.
    await Promise.all(
      claims.flatMap((wait) => {
        const seen = checksSeen(["lint"]);
        return [store.record(wait, seen), store.record(wait, seen)];
      }),
    );

    const errors: unknown[] = [];
    const passes = await atOnce(() =>
      runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => errors.push(error)),
    );
    expect(errors).toEqual([]);
    expect(passes.reduce((sum, { woken }) => sum + woken, 0)).toBe(5);
    for (const { id, at } of armed) {
      expect(await turnsOf(db, at.sessionId)).toHaveLength(2);
      const events = await createPostgresInboundEventStore(db).listOfWaits(
        world.workspaceId,
        [id],
        10,
      );
      expect(events.map(({ state }) => state)).toEqual(["delivered"]);
    }
  }, 60_000);

  test("an emergency stop and the passes of several servers at once: every wait is held, and no turn is left to run", async () => {
    const world = await waitWorld(db);
    const armed: { id: WaitId; at: WaitWorld }[] = [];
    for (let n = 0; n < 8; n += 1) {
      const at = { ...world, sessionId: await waitSession(db, world) };
      armed.push({ id: await armedWait(db, at), at });
    }
    const store = createPostgresWaitReadStore(db);
    for (const due of await store.claimDue({ limit: 10, leaseMs: 120_000 })) {
      await store.record(due, checksSeen(["lint"]));
    }
    const { asker: principal, workspaceId, agentId } = world;
    const at = { principal, workspaceId, agentId, reason: "a leak suspected" };
    const stops = createPostgresAgentEmergencyStopStore(db);
    const errors: unknown[] = [];
    const wake = () =>
      runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => errors.push(error));
    const [stopped] = await Promise.all([stops.stop(at), wake(), wake()]);
    expect(stopped.outcome).toBe("stopped");
    await stops.reenable(at);
    expect((await wake()).woken).toBe(0);
    expect(errors).toEqual([]);
    for (const { id, at } of armed) {
      expect(await getWait(db, workspaceId, id)).toMatchObject({
        state: "held",
        heldReason: "emergency_stopped",
      });
      const left = (await turnsOf(db, at.sessionId)).map(
        ({ status }) => status,
      );
      expect(left).not.toContain("queued");
      expect(left).not.toContain("running");
    }
  }, 60_000);

  test("a wake that waited for the cleanup hiding its session queues no turn, and one that came first keeps it shown", async () => {
    const world = await waitWorld(db);
    const id = await armedWait(db, world);
    const store = createPostgresWaitReadStore(db);
    const [due] = await store.claimDue({ limit: 1, leaseMs: 120_000 });
    if (due === undefined) throw new Error("the wait is not due");
    await store.record(due, checksSeen(["lint"]));
    const hides = await pool.connect();
    const errors: unknown[] = [];
    const wake = () =>
      runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => errors.push(error));
    try {
      await hides.query("BEGIN");
      await hides.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [
        world.sessionId,
      ]);
      await seedSessionCleanup(
        drizzle(hides, { schema }) as unknown as Database,
        { ...world, state: "deleted" },
      );
      const woken = wake();
      await untilBlocked();
      await hides.query("COMMIT");
      expect((await woken).woken).toBe(0);
    } finally {
      hides.release();
    }
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
    await seedSessionCleanup(db, { ...world, state: "restored" });
    expect((await wake()).woken).toBe(1);
    expect(errors).toEqual([]);
    expect(
      await cleanupKeepOf(db, world.sessionId, slackSessionCloseParticipation),
    ).toBe("running");
    expect((await getWait(db, world.workspaceId, id))?.state).toBe("waking");
  }, 60_000);

  test("turning a wait off as the turn it woke starts leaves that turn to run and says so", async () => {
    const world = await waitWorld(db);
    const id = await armedWait(db, world);
    const store = createPostgresWaitReadStore(db);
    const [due] = await store.claimDue({ limit: 1, leaseMs: 120_000 });
    if (due === undefined) throw new Error("the wait is not due");
    await store.record(due, checksSeen(["lint"]));
    const { woken } = await runWaitWakes(db, WAIT_SESSION_BUDGET, () => {});
    expect(woken).toBe(1);
    const starts = await pool.connect();
    try {
      await starts.query("BEGIN");
      await starts.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [
        world.sessionId,
      ]);
      const off = createPostgresWaitListStore(db).cancelAudited(
        { workspaceId: world.workspaceId, id },
        { principal: world.asker, receiptId: crypto.randomUUID() },
      );
      await untilBlocked();
      await starts.query(
        `UPDATE turns SET status = 'running', started_at = now()
         WHERE session_id = $1 AND sequence = 2`,
        [world.sessionId],
      );
      await starts.query("COMMIT");
      expect(await off).toMatchObject({
        wait: { state: "ended", endReason: "cancelled_by_person" },
        turnGoesOn: true,
      });
    } finally {
      starts.release();
    }
    expect(
      (await turnsOf(db, world.sessionId)).map(({ status }) => status),
    ).toEqual(["completed", "running"]);
  }, 60_000);

  test("ending a wait whose asker is gone waits for the session before it holds the wait, as a wake does", async () => {
    const world = await waitWorld(db);
    const id = await armedWait(db, world);
    const store = createPostgresWaitReadStore(db);
    const [due] = await store.claimDue({ limit: 1, leaseMs: 120_000 });
    if (due === undefined) throw new Error("the wait is not due");
    const wakes = await pool.connect();
    try {
      await wakes.query("BEGIN");
      await wakes.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [
        world.sessionId,
      ]);
      const ended = store.endAskerGone(due);
      await untilBlocked();
      const free = await wakes.query(
        "SELECT id FROM agent_waits WHERE id = $1 FOR UPDATE NOWAIT",
        [id],
      );
      expect(free.rowCount).toBe(1);
      await wakes.query("COMMIT");
      await ended;
    } finally {
      wakes.release();
    }
    expect((await getWait(db, world.workspaceId, id))?.endReason).toBe(
      "asker_gone",
    );
  }, 60_000);
});
