import { describe, expect, test } from "bun:test";
import { TURN_SLOT_YIELDED_REASON } from "@werft-ai/contracts";
import type { SessionCatalog } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { turns, workerLaunches } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { requestBoundaryStop, withdrawBoundaryStop } from "./boundary-stop.ts";
import { createPostgresWorkerPendingStore } from "./pending-control.ts";

/**
 * What only separate connections show of a boundary stop: two asks at once,
 * and an ask against the finalize that ends its turn. PGlite runs one
 * statement at a time, so neither order nor lock wait exists there.
 */

const OWNER = testCaller("00000000-0000-4000-8000-0000000000b6");
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("a boundary stop on PostgreSQL", () => {
  async function open() {
    const database = await createTempDatabase({ prefix: "boundary_stop_it" });
    const pool = new Pool({ connectionString: database.url, max: 8 });
    const db = drizzle(pool, { schema });
    const gateway = testWorkerGateway(db, CATALOG, {
      pending: createPostgresWorkerPendingStore(db),
    });

    /** A claimed session whose first turn runs. */
    async function runningTurn() {
      const worker = await claimedSession(db, gateway, OWNER);
      const next = await gateway.nextInput(worker.principal, worker.scope);
      if (!next.input) throw new Error("no input delivered");
      const scope = { ...worker.scope, turn_id: next.input.turn_id };
      const [turn] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(eq(turns.sessionId, worker.sessionId));
      const [launch] = await db
        .select({ generation: workerLaunches.generation })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, worker.executionId));
      if (!turn || !launch) throw new Error("no turn running");
      const ref = {
        executionId: worker.executionId,
        generation: launch.generation,
      };
      return {
        ...worker,
        scope,
        turnRowId: turn.id,
        ask: () =>
          requestBoundaryStop(db, { ref, turnRowId: turn.id, reason: "yield" }),
      };
    }

    /** Holds a row lock on a connection of its own until `release`. */
    async function holdRow(statement: string, id: string) {
      const holder = await pool.connect();
      await holder.query("BEGIN");
      await holder.query(statement, [id]);
      return {
        release: async () => {
          await holder.query("ROLLBACK");
          holder.release();
        },
      };
    }

    /** Backends of this database that wait for a lock someone else holds. */
    async function lockWaiters(): Promise<number> {
      const { rows } = await pool.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      return rows[0]?.waiting ?? 0;
    }

    async function bothWaiting(what: string) {
      for (let tries = 0; tries < 200; tries += 1) {
        if ((await lockWaiters()) === 2) return;
        await Bun.sleep(25);
      }
      throw new Error(`never reached: ${what}`);
    }

    return {
      db,
      gateway,
      runningTurn,
      holdRow,
      bothWaiting,
      close: async () => {
        await pool.end();
        await database.drop();
      },
    };
  }

  test("two requests at once ask a turn once", async () => {
    const s = await open();
    try {
      const worker = await s.runningTurn();

      // Both judge the launch with its row held elsewhere, and wait for it.
      const holder = await s.holdRow(
        "SELECT 1 FROM worker_launches WHERE execution_id = $1 FOR UPDATE",
        worker.executionId,
      );
      const both = Promise.all([worker.ask(), worker.ask()]);
      await s.bothWaiting("both requests waiting for the launch row");
      await holder.release();

      // The second, judged again under the lock, reads the first one's ask.
      expect((await both).sort()).toEqual(["moved_on", "requested"]);
      const polled = await s.gateway.pendingControl(worker.principal, {
        ...worker.scope,
        capabilities: { boundary_stop: true },
        answers_after: 0,
      });
      expect(polled.control).toMatchObject({
        kind: "boundary_stop",
        target_turn_id: worker.scope.turn_id,
      });
    } finally {
      await s.close();
    }
  });

  test("a request racing the turn's end neither deadlocks nor asks an ended turn", async () => {
    const s = await open();
    try {
      // Either may win the session row; several rounds see both orders.
      for (let round = 0; round < 4; round += 1) {
        const worker = await s.runningTurn();

        // The request holds the launch row and waits for the session; the
        // finalize waits for the session too. A finalize that went on to
        // the launch row would be a deadlock, which PostgreSQL ends by
        // failing one of the two.
        const holder = await s.holdRow(
          "SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE",
          worker.sessionId,
        );
        const both = Promise.all([
          worker.ask(),
          s.gateway.finalize(worker.principal, {
            ...worker.scope,
            finalize_key: `${worker.scope.attempt_id}:${worker.scope.turn_id}`,
            final_source_sequence: 0,
            terminal: {
              status: "completed",
              reason: null,
              result: "done",
              usage: null,
            },
            checkpoint: null,
          }),
        ]);
        await s.bothWaiting("the request and the finalize waiting");
        await holder.release();

        const [asked] = await both;
        const rows = await s.db
          .select({
            status: turns.status,
            requestedAt: turns.boundaryStopRequestedAt,
          })
          .from(turns)
          .where(eq(turns.sessionId, worker.sessionId));
        // The turn ended as its worker said, and nothing carries it on.
        expect(rows.map((row) => row.status)).toEqual(["completed"]);
        // An ask written is one that was judged before the end; an ask
        // judged after it wrote nothing.
        expect(["requested", "moved_on"]).toContain(asked);
        expect(rows[0]?.requestedAt !== null).toBe(asked === "requested");
        const polled = await s.gateway.pendingControl(worker.principal, {
          ...worker.scope,
          capabilities: { boundary_stop: true },
          answers_after: 0,
        });
        expect(polled.control).toBeNull();
      }
    } finally {
      await s.close();
    }
  });

  test("an ask taken back as its turn stops is taken back or left on the ended turn, and the turn is carried on once either way", async () => {
    const s = await open();
    try {
      // Either may win the turn's row; several rounds see both orders.
      for (let round = 0; round < 4; round += 1) {
        const worker = await s.runningTurn();
        expect(await worker.ask()).toBe("requested");

        // The finalize holds its session and waits for the turn's row; the
        // withdrawal is one statement on that row and takes no other lock.
        const holder = await s.holdRow(
          "SELECT 1 FROM turns WHERE id = $1 FOR UPDATE",
          String(worker.turnRowId),
        );
        const both = Promise.all([
          withdrawBoundaryStop(s.db, worker.turnRowId, "yield"),
          s.gateway.finalize(worker.principal, {
            ...worker.scope,
            finalize_key: `${worker.scope.attempt_id}:${worker.scope.turn_id}`,
            final_source_sequence: 0,
            terminal: {
              status: "interrupted",
              reason: TURN_SLOT_YIELDED_REASON,
              result: null,
              usage: null,
            },
            checkpoint: null,
          }),
        ]);
        await s.bothWaiting("the withdrawal and the finalize waiting");
        await holder.release();

        const [withdrawn] = await both;
        const rows = await s.db
          .select({ status: turns.status, reason: turns.boundaryStopReason })
          .from(turns)
          .where(eq(turns.sessionId, worker.sessionId))
          .orderBy(turns.sequence);
        // The worker had cut already: its turn is carried on whoever won.
        expect(rows.map((row) => row.status)).toEqual([
          "interrupted",
          "queued",
        ]);
        // Taken back only from a turn still running; an ended turn keeps it.
        expect(rows[0]?.reason).toBe(withdrawn ? null : "yield");
      }
    } finally {
      await s.close();
    }
  });
});
