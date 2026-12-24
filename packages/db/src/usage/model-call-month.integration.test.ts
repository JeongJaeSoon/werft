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
import { addUpModelCallDays } from "../limits/model-call-days.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  modelCallAddedDays,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  sessionShares,
  sessions,
  workspaces,
} from "../schema.ts";
import { modelCallHealth, modelCallSummary } from "./model-call-reads.ts";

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
  },
);
