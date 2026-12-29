import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseSessionId } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresSessionControl,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  egressAccesses,
  providerUsage,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { deliverTurn, testWorkerGateway } from "../testing/gateway.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { claimedSession, sessionRow } from "../testing/sessions.ts";
import {
  addEgressAccessBatch,
  type EgressAccessTally,
  recordEgressAccess,
} from "./egress-accesses.ts";
import { holdSessionKey } from "./session-parent-commands.ts";

/**
 * What writes to one running session at the same moment, on real PostgreSQL:
 * a row that references the session or its attempt (an access record, work
 * handed over) and the worker's own writes do not wait for each other, and a
 * stop waits for both. Each test holds one side open, so a lock put back
 * fails it on lock_timeout and not by chance.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("writes that overlap on one session", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let gateway: ReturnType<typeof testWorkerGateway>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "session_lock_overlap" });
    pool = new Pool({
      connectionString: database.url,
      max: 12,
      options: "-c lock_timeout=3000",
    });
    db = drizzle(pool, { schema });
    gateway = testWorkerGateway(db, CATALOG, {
      pending: createPostgresWorkerPendingStore(db),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 600_000,
        sleep: async () => {},
        pendingTtlMs: 1_800_000,
        timedPark: async () => ({
          parkAfterMs: 300_000,
          parkedTtlMs: 604_800_000,
        }),
      },
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const addBatch = (tallies: EgressAccessTally[]) =>
    addEgressAccessBatch(db, {
      instanceId: randomUUID(),
      sequence: 1,
      tallies,
    });

  /** A session whose worker runs the first turn, and each write it gets. */
  async function running() {
    const caller = testCaller(randomUUID());
    const worker = await claimedSession(db, gateway, caller);
    const turnId = await deliverTurn(gateway, worker);
    const { sessionId } = worker;
    // No person asked it, so a request it raises parks at once.
    await db
      .update(turns)
      .set({ requesterKind: "api_key" })
      .where(eq(turns.sessionId, sessionId));
    const attemptId = worker.scope.attempt_id;
    const scope = { ...worker.scope, turn_id: turnId };
    const work = createPostgresWorkerUnitOfWork(db);
    let sequence = 0;
    let host = 0;
    const address = () => ({
      route: "forward" as const,
      routeRef: null,
      host: `h${++host}.example.com`,
      port: 443,
      network: "public" as const,
    });
    const access = (on: Database = db) =>
      recordEgressAccess(on, { ...address(), attemptId });
    const tally = async () => {
      const [credential] = await db
        .select({ tokenHash: workerCredentials.tokenHash })
        .from(workerCredentials)
        .where(
          and(
            eq(workerCredentials.attemptId, attemptId),
            eq(workerCredentials.purpose, "egress_report"),
          ),
        );
      if (!credential) throw new Error("no egress credential");
      return {
        ...address(),
        tokenHash: credential.tokenHash,
        connections: 1,
        bytesSent: 1,
        bytesReceived: 1,
      };
    };
    return {
      caller,
      sessionId,
      attemptId,
      access,
      tally,
      batch: async () => addBatch([await tally()]),
      "next input": () => deliverTurn(gateway, worker),
      "turn ended at a boundary": () =>
        gateway.finalize(worker.principal, {
          ...scope,
          finalize_key: `${attemptId}:${turnId}`,
          final_source_sequence: 0,
          terminal: {
            status: "interrupted",
            reason: "ran_long",
            result: null,
            usage: null,
          },
          checkpoint: null,
        }),
      usage: () =>
        work.recordProviderUsageAtomic({
          exchangeId: randomUUID(),
          sessionId,
          attemptId,
          usage: {
            model: "claude-sonnet-5",
            inputTokens: 100,
            outputTokens: 20,
            cacheCreationInputTokens: 0,
            cacheCreation1hInputTokens: 0,
            cacheReadInputTokens: 0,
            speed: "standard",
            inferenceGeo: "unknown",
            webSearchRequests: 0,
            webFetchRequests: 0,
            codeExecutionRequests: 0,
            estimated: false,
          },
          priceFor: () => ({ costUsd: 0.001, pricedBy: "table" }),
        }),
      events: () =>
        gateway.appendEvents(worker.principal, {
          ...scope,
          batch_key: randomUUID(),
          events: [
            {
              event: "status",
              data: { phase: "running" },
              source_sequence: ++sequence,
              occurred_at: new Date().toISOString(),
            },
          ],
        }),
      heartbeat: () =>
        gateway.heartbeat(worker.token, {
          ...worker.scope,
          attempt_state: "running",
        }),
      "model cut": () =>
        work.recordModelCutAtomic({
          sessionId,
          attemptId,
          model: "claude-sonnet-5",
          cause: "model_removed",
        }),
      "request that parks at once": () => {
        const requestId = `req_${randomUUID()}`;
        return gateway.registerPending(worker.principal, {
          ...scope,
          request_id: requestId,
          input_hash: "a".repeat(64),
          request: { kind: "permission", tool: "Bash", input: {} },
          announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
          checkpoint: {
            revision: 0,
            manifest_ref: `sessions/${sessionId}/checkpoints/0000000000/${attemptId}/${randomUUID().replaceAll("-", "")}/manifest.json`,
            manifest_sha256: "c".repeat(64),
            answers_through: 0,
          },
          timed_park: true,
        });
      },
      stop: async () =>
        createPostgresSessionControl(db).terminateAtomic({
          principal: caller,
          sessionId,
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          expectedRevision: (await sessionRow(db, sessionId)).revision,
          reason: "operator",
          now: new Date(),
        }),
    };
  }

  /** Commits `body`'s transaction only once `meanwhile` is over. */
  const heldOpen = (
    body: (tx: Database) => Promise<unknown>,
    meanwhile: (pid: number, tx: Database) => Promise<void>,
  ) =>
    db.transaction(async (tx) => {
      await body(tx);
      await meanwhile(await backendPid(tx), tx);
    });

  /** `work` as it is, or a failure after 3 s: a skipped beat never answers. */
  const soon = (work: Promise<unknown>) =>
    Promise.race([
      work,
      Bun.sleep(3_000).then(() => {
        throw new Error("still waiting after 3 s");
      }),
    ]);

  test.each([
    "usage",
    "events",
    "heartbeat",
    "model cut",
    "request that parks at once",
  ] as const)(
    "%s does not wait for an access record under way",
    async (kind) => {
      const session = await running();
      await heldOpen(session.access, async () => {
        await soon(session[kind]());
      });
      if (kind === "request that parks at once") {
        const { admissionState } = await sessionRow(db, session.sessionId);
        expect(admissionState).toBe("pausing");
      }
    },
  );

  test("access records, usage, events and heartbeats at once: no deadlock, and the session's cost is the sum of its calls", async () => {
    const session = await running();
    const until = Date.now() + 3_000;
    const failures: unknown[] = [];
    const loop = async (write: () => Promise<unknown>) => {
      while (Date.now() < until) {
        await write().catch((error) => failures.push(error));
      }
    };
    // A beat that finds its session locked goes again with the next beat to
    // arrive, so another session beats until the last one is back.
    const other = await running();
    let beating = true;
    await Promise.all([
      loop(session.access),
      loop(session.access),
      loop(session.batch),
      loop(session.usage),
      loop(session.usage),
      loop(session.events),
      loop(session.heartbeat).finally(() => {
        beating = false;
      }),
      (async () => {
        while (beating) {
          await other.heartbeat();
          await Bun.sleep(50);
        }
      })(),
    ]);
    expect(failures).toEqual([]);
    const [calls] = await db
      .select({
        cost: sql<string>`sum(${providerUsage.costUsd})::text`,
        n: sql<number>`count(*)::int`,
      })
      .from(providerUsage)
      .where(eq(providerUsage.sessionId, session.sessionId));
    expect(calls?.n).toBeGreaterThan(10);
    const { costUsd } = await sessionRow(db, session.sessionId);
    expect(Number(costUsd)).toBe(Number(calls?.cost));
  }, 20_000);

  test.each(["access", "batch"] as const)(
    "a lease's end that holds the session and then takes the attempt does not deadlock with an access record (%s)",
    async (kind) => {
      const session = await running();
      let settled = false;
      let recorded: Promise<unknown> = Promise.resolve();
      await heldOpen(
        (tx) =>
          tx.execute(
            sql`SELECT 1 FROM sessions WHERE id = ${session.sessionId} FOR UPDATE`,
          ),
        async (pid, tx) => {
          recorded = Promise.allSettled([session[kind]()]).finally(() => {
            settled = true;
          });
          expect(await waitsOn(db, pid, () => settled)).toBe(true);
          await tx.execute(
            sql`SELECT 1 FROM attempts WHERE id = ${session.attemptId} FOR UPDATE`,
          );
        },
      );
      expect(await recorded).toMatchObject([{ status: "fulfilled" }]);
      expect(
        await db.$count(
          egressAccesses,
          eq(egressAccesses.sessionId, session.sessionId),
        ),
      ).toBe(1);
    },
  );

  // The table is one the write comes to once it holds its turn: held there,
  // it lets the access record take the session and wait for the turn.
  test.each([
    ["turn ended at a boundary", "queue_messages IN SHARE MODE", "2"],
    ["next input", "session_pushes IN ACCESS EXCLUSIVE MODE", "1"],
  ] as const)(
    "%s does not deadlock with an access record that waits for its turn",
    async (kind, table, next) => {
      const session = await running();
      let settled = false;
      let both: Promise<unknown> = Promise.resolve();
      await heldOpen(
        (tx) => tx.execute(sql.raw(`LOCK TABLE ${table}`)),
        async (gate) => {
          const write = Promise.allSettled([session[kind]()]);
          expect(await waitsOn(db, gate, () => false)).toBe(true);
          const [worker] = rowsOf<{ pid: number }>(
            await db.execute(sql`SELECT pid FROM pg_stat_activity
              WHERE ${gate}::int = ANY(pg_blocking_pids(pid))`),
          );
          if (!worker) throw new Error("nothing waits at the table");
          const access = Promise.allSettled([session.access()]).finally(() => {
            settled = true;
          });
          both = Promise.all([write, access]);
          expect(await waitsOn(db, worker.pid, () => settled)).toBe(true);
        },
      );
      expect(await both).toMatchObject([
        [{ status: "fulfilled" }],
        [{ status: "fulfilled" }],
      ]);
      expect(await session["next input"]()).toBe(next);
    },
  );

  test("a batch of several sessions takes them in id order, as an emergency stop does", async () => {
    const all = await Promise.all(Array.from({ length: 8 }, running));
    const ids = all.map(({ sessionId }) => sessionId).sort();
    const tallies = await Promise.all(all.map(({ tally }) => tally()));
    let settled = false;
    let added: ReturnType<typeof addBatch> | undefined;
    await heldOpen(
      (tx) =>
        tx.execute(sql`SELECT 1 FROM sessions WHERE id = ${ids[4]} FOR UPDATE`),
      async (pid, tx) => {
        added = addBatch(tallies).finally(() => {
          settled = true;
        });
        expect(await waitsOn(db, pid, () => settled)).toBe(true);
        // It waits for the fifth: the four before it are taken, none after.
        const free = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(inArray(sessions.id, ids))
          .for("update", { skipLocked: true });
        expect(free.map(({ id }) => id).sort()).toEqual(ids.slice(4));
      },
    );
    expect(await added).toMatchObject({ outcome: "added", rows: 8 });
  });

  test.each([
    ["an access record", (session) => session.access],
    [
      "work handed over",
      (session) => (tx) =>
        holdSessionKey(tx, parseSessionId(session.sessionId)),
    ],
  ] as [
    string,
    (
      session: Awaited<ReturnType<typeof running>>,
    ) => (tx: Database) => Promise<unknown>,
  ][])(
    "a stop waits for %s under way and then goes through; a usage report does not wait",
    async (_, hold) => {
      const session = await running();
      let settled = false;
      let stopping: ReturnType<typeof session.stop> | undefined;
      await heldOpen(hold(session), async (pid) => {
        await soon(session.usage());
        stopping = session.stop().finally(() => {
          settled = true;
        });
        expect(await waitsOn(db, pid, () => settled)).toBe(true);
      });
      expect((await stopping)?.outcome).toBe("accepted");
      expect((await sessionRow(db, session.sessionId)).costUsd).toBe(0.001);
    },
  );
});
