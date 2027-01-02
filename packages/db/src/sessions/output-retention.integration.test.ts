import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { WorkerGateway } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  checkpointOutputExpiries,
  sessions,
  turns,
  workspaces,
} from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { markEndedOutputs } from "./output-expiry.ts";
import { createPostgresOutputRetentionSetting } from "./output-retention.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const CATALOG = testSessionCatalog({
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

/**
 * The period changed while a save or a cleanup is under way on another
 * connection: once the change to "not deleted" is answered, neither leaves an
 * end or a deletion mark behind. PGlite has one connection, so these need
 * PostgreSQL. Who waits is read from pg_locks, never assumed from a delay.
 */
integration("the period of output files, changed on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let gateway: WorkerGateway;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "output_period_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema });
    gateway = testWorkerGateway(db, CATALOG);
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** Until one connection waits for a lock of the kind. */
  async function waits(kind: "advisory" | "transactionid"): Promise<void> {
    for (let looked = 0; looked < 200; looked += 1) {
      const { rows } = await pool.query(
        `SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING (pid)
         WHERE NOT l.granted AND l.locktype = $1
           AND a.datname = current_database()`,
        [kind],
      );
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`nobody waited for a lock of the kind ${kind}`);
  }

  /** Runs `work` in a transaction that stays open until `commit`. */
  async function held(work: (tx: Database) => Promise<unknown>) {
    const done = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const transaction = db.transaction(async (tx) => {
      await work(tx);
      done.resolve();
      await release.promise;
    });
    transaction.catch(done.reject);
    await done.promise;
    return {
      commit() {
        release.resolve();
        return transaction;
      },
    };
  }

  /** A workspace with a period of 7 days, and a session with one output. */
  async function scene() {
    const owner = await newWorkspaceAdmin(db);
    const workspaceId = owner.ownerId;
    await db
      .update(workspaces)
      .set({ primaryOwnerUserId: idOf(owner) })
      .where(eq(workspaces.id, workspaceId));
    const worker = await claimedSession(db, gateway, { ownerId: workspaceId });
    const { sessionId } = worker;
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, sessionId));
    const { kind: _kind, ...fence } = worker.principal as Extract<
      typeof worker.principal,
      { kind: "session" }
    >;
    const choose = (days: 7 | null) =>
      createPostgresOutputRetentionSetting(db).setOutputRetentionDays({
        workspaceId,
        actorUserId: idOf(owner),
        principal: owner,
        days,
      });
    let revision = -1;
    /** Commits the next checkpoint with one output at the path. */
    async function save(on: Database, path: string, stored?: string) {
      revision += 1;
      const directory = `sessions/${sessionId}/checkpoints/${revision}/a/p/`;
      const key = stored ?? `${directory}outputs/${revision}`;
      const committed = await commitCheckpoint(on, {
        checkpoint: {
          revision,
          manifest_ref: `${directory}manifest.json`,
          manifest_sha256: "a".repeat(64),
        },
        fence,
        now: new Date(),
        outputs: [{ key, bytes: 10, paths: [path] }],
        sessionId,
        turnId: null,
      });
      expect(committed).toEqual({ outcome: "committed", revision });
      return key;
    }
    const rows = () =>
      db
        .select({
          key: checkpointOutputExpiries.objectKey,
          deletedAt: checkpointOutputExpiries.deletedAt,
        })
        .from(checkpointOutputExpiries)
        .where(eq(checkpointOutputExpiries.sessionId, sessionId));
    /** The end of every output so far, brought to this moment. */
    const endNow = () =>
      db
        .update(checkpointOutputExpiries)
        .set({ expiresAt: sql`clock_timestamp()` })
        .where(eq(checkpointOutputExpiries.sessionId, sessionId));
    /** Keeps whoever changes the output's end waiting. */
    const holdEnds = () =>
      held((tx) =>
        tx
          .select()
          .from(checkpointOutputExpiries)
          .where(eq(checkpointOutputExpiries.sessionId, sessionId))
          .for("update"),
      );

    expect(await choose(7)).not.toBeNull();
    const key = await save(db, "out/a");
    expect(await rows()).toEqual([{ key, deletedAt: null }]);
    return { choose, endNow, holdEnds, key, rows, save, sessionId };
  }

  test("a change waits for a save that read the old period, and takes its ends off too", async () => {
    const { choose, rows, save } = await scene();
    const saving = await held((tx) => save(tx, "out/b"));
    const change = choose(null);
    await waits("advisory");
    await saving.commit();
    expect(await change).not.toBeNull();
    expect(await rows()).toEqual([]);
  }, 30_000);

  test("a save waits for a change under way, and gives no end by the old period", async () => {
    const { choose, holdEnds, rows, save } = await scene();
    const ends = await holdEnds();
    const change = choose(null);
    await waits("transactionid");
    const saving = save(db, "out/b");
    await waits("advisory");
    await ends.commit();
    expect(await change).not.toBeNull();
    await saving;
    expect(await rows()).toEqual([]);
  }, 30_000);

  test("a cleanup waits for a change under way, and marks nothing as deleted", async () => {
    const { choose, endNow, holdEnds, rows, sessionId } = await scene();
    await endNow();
    const ends = await holdEnds();
    const change = choose(null);
    await waits("transactionid");
    const marking = markEndedOutputs(db, sessionId);
    await waits("advisory");
    await ends.commit();
    expect(await change).not.toBeNull();
    expect([...(await marking)]).toEqual([]);
    expect(await rows()).toEqual([]);
  }, 30_000);

  test("a change waits for a cleanup under way, and no mark follows its answer", async () => {
    const { choose, endNow, holdEnds, key, rows, sessionId } = await scene();
    await endNow();
    const ends = await holdEnds();
    const marking = markEndedOutputs(db, sessionId);
    await waits("transactionid");
    const change = choose(null);
    await waits("advisory");
    await ends.commit();
    expect([...(await marking)]).toEqual([key]);
    expect(await change).not.toBeNull();
    // Marked before the answer, which is when the deletion began.
    expect(await rows()).toEqual([{ key, deletedAt: expect.any(Date) }]);
    expect([...(await markEndedOutputs(db, sessionId))]).toEqual([key]);
  }, 30_000);

  test("a cleanup waits for a save that names an output again, and leaves it", async () => {
    const { endNow, key, rows, save, sessionId } = await scene();
    const saving = await held(async (tx) => {
      // The transaction's time is before the end, the cleanup's after it.
      await tx.select({ id: turns.id }).from(turns).limit(1);
      await endNow();
      await save(tx, "out/copy", key);
    });
    const marking = markEndedOutputs(db, sessionId);
    await waits("transactionid");
    await saving.commit();
    expect([...(await marking)]).toEqual([]);
    expect(await rows()).toEqual([
      { key, deletedAt: null },
      { key, deletedAt: null },
    ]);
  }, 30_000);
});
