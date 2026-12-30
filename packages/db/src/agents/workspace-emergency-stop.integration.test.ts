import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Caller } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createSessionUnitOfWorkWithoutSurface } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, workspaces } from "../schema.ts";
import { workspaceStopRefusesStart } from "../sessions/runnable-gates.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { idOf, person } from "../testing/people.ts";
import { slackAcceptanceStage } from "../testing/slack-acceptance.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import {
  plainStart,
  START_ASKERS,
  type StartAsker,
} from "../testing/start-askers.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "./workspace-emergency-stop.ts";

/**
 * What only separate connections show of a workspace's emergency stop: a
 * session start's gate holds the workspace's row shared and the stop waits
 * for it; a stop waits for a turn-on still to commit, and two owners' stops
 * for each other. PGlite runs one statement at a time, so no such wait
 * exists there.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("a workspace's emergency stop on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "workspace_stop_it" });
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

  async function workspace() {
    const workspaceId = randomUUID();
    await makeFixtureRelease(db, { workspaceId });
    const admins = [
      await person(db, workspaceId, "owner"),
      await person(db, workspaceId, "owner"),
    ] as const;
    return { workspaceId, admins };
  }

  const store = () => createPostgresWorkspaceEmergencyStopStore(db);

  const stop = (workspaceId: string, by: Caller) =>
    store().stop({
      principal: by,
      workspaceId,
      actorUserId: idOf(by),
      reason: "a leak suspected",
    });

  async function stoppedSetting(workspaceId: string): Promise<unknown> {
    const [row] = await db
      .select({
        stopped: sql<unknown>`${workspaces.settings} -> 'kill_switch'`,
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    return row?.stopped ?? null;
  }

  const stopReceipts = async (workspaceId: string) =>
    (
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(
          and(
            eq(receipts.operation, "emergency_stop_workspace"),
            eq(receipts.status, "succeeded"),
            eq(receipts.ownerId, workspaceId),
          ),
        )
    ).length;

  async function waitForLockWaiters(count: number) {
    for (let tries = 0; tries < 200; tries++) {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await Bun.sleep(10);
    }
    throw new Error(`fewer than ${count} lock waiters`);
  }

  test("a session start's gate that read the workspace on holds its row shared: the stop waits in pg_locks until that start commits", async () => {
    const { workspaceId, admins } = await workspace();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = (_pid: number) => {};
    const atGate = new Promise<number>((resolve) => {
      reached = resolve;
    });
    const starting = db.transaction(async (tx) => {
      const pid = await backendPid(tx);
      // The gate a session start passes before it writes its session.
      const refused = await workspaceStopRefusesStart(
        tx,
        {
          principal: idOf(admins[0]),
          operation: "create_session",
          resource: "sessions",
          key: randomUUID(),
          actor: null,
          requestId: null,
        },
        workspaceId,
      );
      reached(pid);
      await held;
      return refused;
    });
    try {
      const pid = await atGate;
      let settled = false;
      const stopping = stop(workspaceId, admins[1]).finally(() => {
        settled = true;
      });
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      release();
      expect(await starting).toBe(false);
      expect((await stopping).outcome).toBe("stopped");
    } finally {
      release();
      await starting.catch(() => {});
    }
    expect(await stoppedSetting(workspaceId)).toBe(true);
  }, 60_000);

  test.each(Object.keys(START_ASKERS) as StartAsker[])(
    "a start by %s under way as it runs is refused, and the stop ends on its first try",
    async (asker) => {
      const stage = await slackAcceptanceStage(db);
      const { workspaceId, agentId } = stage;
      const admin = await person(db, workspaceId, "owner");
      const caller = await START_ASKERS[asker](db, stage);
      let attempts = 0;
      const counted = new Proxy(db, {
        get(target, name) {
          const value = Reflect.get(target, name, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (name === "transaction") attempts += 1;
            return Reflect.apply(value, target, args);
          };
        },
      });
      // Whoever holds the agent keeps the stop between its two rows.
      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM agents WHERE id = $1 FOR SHARE", [
          agentId,
        ]);
        const stopping = createPostgresWorkspaceEmergencyStopStore(
          counted,
        ).stop({
          principal: admin,
          workspaceId,
          actorUserId: idOf(admin),
          reason: "a leak suspected",
        });
        await waitForLockWaiters(1);
        const starting = createSessionUnitOfWorkWithoutSurface(
          db,
        ).acceptInputAtomic(plainStart(stage, caller));
        await waitForLockWaiters(2);
        await holder.query("COMMIT");
        const [stopped, started] = await Promise.all([stopping, starting]);
        expect(stopped).toMatchObject({ outcome: "stopped" });
        expect(started).toEqual({
          outcome: "not_runnable",
          reason: "workspace_stopped",
        });
        expect(attempts).toBe(1);
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        holder.release();
      }
    },
    60_000,
  );

  test("a person's input under way as it runs is refused, and both end on their first try", async () => {
    const stage = await slackAcceptanceStage(db);
    const { workspaceId } = stage;
    const admin = await person(db, workspaceId, "owner");
    const uow = () => createSessionUnitOfWorkWithoutSurface(db);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const made = await uow().acceptInputAtomic(
        plainStart(stage, stage.caller),
      );
      if (made.outcome !== "accepted") throw new Error(made.outcome);
      ids.push(made.response.session_id);
    }
    // The stop takes the workspace's sessions in id order.
    const [first, second] = ids.sort();
    if (!first || !second) throw new Error("no sessions");
    let attempts = 0;
    const counted = new Proxy(db, {
      get(target, name) {
        const value = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (name === "transaction") attempts += 1;
          return Reflect.apply(value, target, args);
        };
      },
    });
    // Whoever holds the first session keeps the stop between the workspace's
    // row and the second session's.
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [
        first,
      ]);
      const stopping = createPostgresWorkspaceEmergencyStopStore(counted).stop({
        principal: admin,
        workspaceId,
        actorUserId: idOf(admin),
        reason: "a leak suspected",
      });
      await waitForLockWaiters(1);
      const appending = createSessionUnitOfWorkWithoutSurface(
        counted,
      ).appendInputAtomic({
        sessionId: second,
        principal: stage.caller,
        idempotencyKey: randomUUID(),
        payloadHash: "append",
        message: "more",
        limits: { storageLimitBytes: 1e15 },
      });
      await waitForLockWaiters(2);
      await holder.query("COMMIT");
      const [stopped, appended] = await Promise.all([stopping, appending]);
      expect(stopped).toMatchObject({ outcome: "stopped" });
      expect(appended).toMatchObject({
        outcome: "emergency_stopped",
        workspaceStopped: true,
      });
      expect(attempts).toBe(2);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
  }, 60_000);

  test("a stop sent while a turn-on of the stopped workspace is still to commit waits for it, then stops the workspace again", async () => {
    const { workspaceId, admins } = await workspace();
    expect((await stop(workspaceId, admins[0])).outcome).toBe("stopped");
    const reenabling = await pool.connect();
    try {
      await reenabling.query("BEGIN");
      const { rows } = await reenabling.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      // As the turn-on holds the row and writes it before it commits.
      await reenabling.query(
        "SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE",
        [workspaceId],
      );
      await reenabling.query(
        "UPDATE workspaces SET settings = jsonb_set(settings, '{kill_switch}', 'false'::jsonb) WHERE id = $1",
        [workspaceId],
      );
      let settled = false;
      const stopping = stop(workspaceId, admins[1]).finally(() => {
        settled = true;
      });
      // Not an answer of "already stopped" read before the turn-on lands.
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      await reenabling.query("COMMIT");
      expect((await stopping).outcome).toBe("stopped");
    } finally {
      await reenabling.query("ROLLBACK").catch(() => {});
      reenabling.release();
    }
    expect(await stoppedSetting(workspaceId)).toBe(true);
    expect(await stopReceipts(workspaceId)).toBe(2);
  }, 60_000);

  test("two owners stopping at once: one stops it, the other is told it is stopped already, and one stop receipt is written", async () => {
    const { workspaceId, admins } = await workspace();
    const holder = await pool.connect();
    let outcomes: string[] = [];
    try {
      await holder.query("BEGIN");
      // As a session start's gate holds the row: both stops line up behind it.
      await holder.query("SELECT 1 FROM workspaces WHERE id = $1 FOR SHARE", [
        workspaceId,
      ]);
      const both = [stop(workspaceId, admins[0]), stop(workspaceId, admins[1])];
      await waitForLockWaiters(2);
      await holder.query("COMMIT");
      outcomes = (await Promise.all(both)).map((result) => result.outcome);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
    expect(outcomes.sort()).toEqual(["already_stopped", "stopped"]);
    expect(await stopReceipts(workspaceId)).toBe(1);
    expect(await stoppedSetting(workspaceId)).toBe(true);
  }, 60_000);
});
