import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { ModelCallReader } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { archiveModelCalls } from "../limits/model-call-archives.ts";
import { addUpModelCallDays } from "../limits/model-call-days.ts";
import type { Database } from "../queries.ts";
import {
  RequestDeadlineExceededError,
  runWithRequestSignal,
} from "../request-deadline.ts";
import * as schema from "../schema.ts";
import {
  modelCallAddedDays,
  modelCallArchives,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  sessionShares,
  sessions,
  workspaces,
} from "../schema.ts";
import { memoryBucket } from "../testing/archive-bucket.ts";
import { modelCallHealth, modelCallSummary } from "./model-call-reads.ts";
import { createPostgresModelCallStore } from "./model-call-store.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const DAY = 86_400_000;
const DAYS = 3;
const UNTIL = (Math.floor(Date.now() / DAY) + 1) * DAY;
const SINCE = UNTIL - DAYS * DAY;
const PERIOD = { since: new Date(SINCE), until: new Date(UNTIL), daily: true };

// Transactions that overlap: a test on one connection has none.
integration(
  "days of model calls added up while they are written and read",
  () => {
    let database: TempDatabase;
    let pool: Pool;
    let db: Database;
    let reader: ModelCallReader;
    let open: string;
    let hidden: string;

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "model_call_days_it" });
      pool = new Pool({
        connectionString: database.url,
        max: 4,
        // What a call hangs on is not under test: no foreign keys, no triggers.
        options: "-c session_replication_role=replica -c lock_timeout=5000",
      });
      db = drizzle(pool, { schema }) as unknown as Database;
      const workspaceId = randomUUID();
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
      [open, hidden] = [randomUUID(), randomUUID()];
      for (const id of [open, hidden]) {
        await db.insert(sessions).values({
          id,
          ownerId: workspaceId,
          workspaceId,
          repoUrl: "https://github.com/acme/app.git",
          branch: "main",
        });
      }
      await db.insert(sessionShares).values({
        sessionId: hidden,
        ownerId: workspaceId,
        workspaceId,
        scope: "people",
      });
      reader = {
        workspaceId,
        viewer: { userId: randomUUID(), apiKeyId: null, agentIds: [] },
        agentIds: null,
        hiddenAgentIds: [],
      };
    }, 60_000);

    afterAll(async () => {
      await pool.end();
      await database.drop();
    }, 60_000);

    const call = (
      sessionId: string,
      values: Partial<typeof modelCalls.$inferInsert> = {},
    ) => {
      const endedAt = new Date(SINCE + 1_000);
      return {
        exchangeId: randomUUID(),
        kind: "session" as const,
        workspaceId: reader.workspaceId,
        connectionId: "conn-a",
        model: "model-a",
        endedAs: "succeeded" as const,
        endedAt,
        recordedAt: endedAt,
        firstHeaderMs: 700,
        sessionId,
        ...values,
      };
    };

    beforeEach(async () => {
      for (const table of [
        modelCalls,
        modelCallAddedDays,
        modelCallDayPlaces,
        modelCallDaySums,
        modelCallDayHours,
        modelCallArchives,
      ]) {
        await db.delete(table);
      }
      await db
        .insert(modelCalls)
        .values([
          ...Array.from({ length: 6 }, () => call(open)),
          ...Array.from({ length: 3 }, () => call(hidden)),
        ]);
    });

    const never = (): void => {
      throw new Error("the days added up were not trusted");
    };
    /** Two reads, each of a moment of its own. */
    const told = async (period: typeof PERIOD, onUnlike = never) => [
      JSON.stringify(
        await modelCallSummary(db, reader, period, {}, DAYS, onUnlike),
      ),
      JSON.stringify(
        await modelCallHealth(db, reader, period, period, onUnlike),
      ),
    ];
    /** From the calls: waits alone may differ, and all here are of 700 ms. */
    const byCalls = () => told({ ...PERIOD, daily: false });
    const addUp = () => addUpModelCallDays(db, { budgetMs: 60_000 });

    test("a call whose write ends after its day is added up is in it from the next pass", async () => {
      await db.transaction(async (tx) => {
        await tx.insert(modelCalls).values([call(open), call(hidden)]);
        await addUp();
        expect(await told(PERIOD)).toEqual(await byCalls());
      });
      expect(await addUp()).toMatchObject({ rewritten: 1 });
      expect(await told(PERIOD)).toEqual(await byCalls());
    });

    test("the end that comes of an unreported call while its day is added up is told once", async () => {
      const lost = [open, hidden].map((id) =>
        call(id, { endedAs: "unreported" }),
      );
      await db.insert(modelCalls).values(lost);
      await db.transaction(async (tx) => {
        for (const { exchangeId } of lost) {
          await tx
            .update(modelCalls)
            .set({ endedAs: "busy", recordedAt: new Date() })
            .where(eq(modelCalls.exchangeId, exchangeId));
        }
        await addUp();
        expect(await told(PERIOD)).toEqual(await byCalls());
      });
      expect(await told(PERIOD)).toEqual(await byCalls());
      expect(await addUp()).toMatchObject({ rewritten: 0 });
    });

    test("a read while a day is written anew is of before or after it, never between", async () => {
      await addUp();
      const before = await byCalls();
      await db.insert(modelCalls).values([call(open), call(hidden)]);
      const after = await byCalls();
      let writing = true;
      const written = addUp().finally(() => {
        writing = false;
      });
      const answers: string[][] = [];
      // Its figures lack the late calls until then, so they are not trusted.
      while (writing) answers.push(await told(PERIOD, () => {}));
      await written;
      for (const answer of answers) {
        for (const [nth, read] of answer.entries()) {
          expect([before[nth], after[nth]]).toContain(read);
        }
      }
      expect(await told(PERIOD)).toEqual(after);
    });

    test("a day moved to file storage after a read listed its parts is still told whole by that read", async () => {
      const day = (Math.floor(Date.now() / DAY) - 40) * DAY;
      const endedAt = new Date(day + 1_000);
      await db.update(modelCalls).set({ endedAt, recordedAt: endedAt });
      await addUp();
      await addUp();
      const [added] = await db
        .select()
        .from(modelCallAddedDays)
        .where(eq(modelCallAddedDays.day, endedAt.toISOString().slice(0, 10)));
      expect(added).toMatchObject({ calls: 9, checked: true });
      const bucket = memoryBucket();
      let moves = 0;
      // What moves them runs on a connection of its own, and is done before
      // the read goes on.
      const paused = drizzle(pool, { schema }) as unknown as Database;
      const { transaction } = paused;
      paused.transaction = ((work, config) =>
        transaction.call(
          paused,
          (tx) => {
            const { execute } = tx;
            tx.execute = (async (statement: Parameters<typeof execute>[0]) => {
              const rows = await execute.call(tx, statement);
              if (moves === 0) {
                moves += 1;
                const moved = await archiveModelCalls(db, bucket, {
                  afterDays: 30,
                  dryRun: false,
                  unread: async () => undefined,
                });
                expect(moved).toMatchObject({ calls: 9, failed: 0 });
              }
              return rows;
            }) as typeof execute;
            return work(tx);
          },
          config,
        )) as typeof transaction;
      const period = { since: new Date(day), until: new Date(day + DAY) };
      const store = createPostgresModelCallStore(paused, { archive: bucket });

      const during = await store.summary(reader, period, {}, 1);
      expect(moves).toBe(1);
      expect(await db.$count(modelCalls)).toBe(0);
      expect(during.counts.all).toBe(6);
      expect(await store.summary(reader, period, {}, 1)).toEqual(during);
    });

    test("of the reads of a moved day three have a connection, and one that waits has neither that nor a transaction", async () => {
      const day = (Math.floor(Date.now() / DAY) - 40) * DAY;
      const endedAt = new Date(day + 1_000);
      await db.update(modelCalls).set({ endedAt, recordedAt: endedAt });
      await addUp();
      await addUp();
      const bucket = memoryBucket();
      const moved = await archiveModelCalls(db, bucket, {
        afterDays: 30,
        dryRun: false,
        unread: async () => undefined,
      });
      expect(moved).toMatchObject({ calls: 9, failed: 0 });

      const reads: ReturnType<typeof Promise.withResolvers<void>>[] = [];
      const store = createPostgresModelCallStore(db, {
        archive: {
          async get(key, version) {
            const read = Promise.withResolvers<void>();
            reads.push(read);
            await read.promise;
            return bucket.get(key, version);
          },
        },
      });
      const period = { since: new Date(day), until: new Date(day + DAY) };
      const leaving = new AbortController();
      const read = () => store.took(reader, period, {});
      const reading = async (count: number) => {
        while (reads.length < count) await Bun.sleep(5);
        // Time for one more to begin, if any would.
        await Bun.sleep(200);
        expect(reads.length).toBe(count);
        expect(pool.totalCount - pool.idleCount).toBe(3);
        expect(pool.waitingCount).toBe(0);
        const { rows } = await pool.query(
          `SELECT count(*)::integer AS open FROM pg_stat_activity
            WHERE datname = current_database() AND state = 'idle in transaction'`,
        );
        expect(rows).toEqual([{ open: 3 }]);
      };
      const first = Promise.allSettled(Array.from({ length: 3 }, read));
      await reading(3);
      const left = Promise.allSettled([
        runWithRequestSignal(leaving.signal, read),
      ]);
      const rest = Promise.all([read(), read()]);
      await reading(3);
      leaving.abort();
      expect(await left).toMatchObject([
        { reason: expect.any(RequestDeadlineExceededError) },
      ]);
      // One that fails gives its place to the next.
      reads[0]?.reject(new Error("get refused"));
      await reading(4);
      // The last one finds the part in memory, and asks for no file.
      for (const { resolve } of reads) resolve();
      expect((await first).map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "fulfilled",
        "rejected",
      ]);
      await rest;
      expect(pool.idleCount).toBe(pool.totalCount);
    });
  },
);
