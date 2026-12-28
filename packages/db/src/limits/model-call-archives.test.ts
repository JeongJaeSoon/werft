import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationCallId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementJudgmentExchanges,
  budgetReservations,
  conversationCalls,
  modelCallAddedDays,
  modelCallArchives,
  modelCallDaySums,
  modelCalls,
  providerExchanges,
  workspaces,
} from "../schema.ts";
import { readArchiveLines } from "../sessions/archive-objects.ts";
import { memoryBucket } from "../testing/archive-bucket.ts";
import {
  archiveModelCalls,
  MODEL_CALL_ARCHIVE_PREFIX,
  MODEL_CALLS_A_PART,
} from "./model-call-archives.ts";
import { addUpModelCallDays } from "./model-call-days.ts";

let client: PGlite;
let db: Database;
let bucket: ReturnType<typeof memoryBucket>;

beforeEach(async () => {
  client = await migratedPGlite();
  // What a call hangs on is not under test: no foreign keys, no triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  bucket = memoryBucket();
});

afterEach(async () => {
  await client.close();
});

const DAY = 86_400_000;
const TODAY = Math.floor(Date.now() / DAY) * DAY;
/** Within the day that many days ago. */
const on = (daysAgo: number, ms = 0) => new Date(TODAY - daysAgo * DAY + ms);
const dayOf = (at: Date) => at.toISOString().slice(0, 10);

async function workspace() {
  const id = randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  return id;
}

async function call(workspaceId: string, endedAt: Date) {
  const exchangeId = randomUUID();
  await db.insert(modelCalls).values({
    exchangeId,
    kind: "session",
    workspaceId,
    sessionId: randomUUID(),
    model: 'a "model"\nof two lines',
    endedAs: "succeeded",
    endedAt,
    recordedAt: endedAt,
    inputTokens: 7,
  });
  return exchangeId;
}

/** As two passes leave the days: added up, and counted again. */
async function checkDays() {
  await addUpModelCallDays(db, { budgetMs: 60_000 });
  await addUpModelCallDays(db, { budgetMs: 60_000 });
}

const move = (options: Partial<Parameters<typeof archiveModelCalls>[2]> = {}) =>
  archiveModelCalls(db, bucket, {
    afterDays: 30,
    dryRun: false,
    unread: async () => undefined,
    ...options,
  });

const LINE = sql<string>`row_to_json(${modelCalls})::text`;
/** Every call, as text, on the table and in the parts recorded. */
async function everywhere() {
  const kept = await db.select({ line: LINE }).from(modelCalls);
  const parts = await db.select().from(modelCallArchives);
  const moved = await Promise.all(
    parts.map(({ callCount: count, ...part }) =>
      readArchiveLines(bucket, { ...part, count }),
    ),
  );
  return [...kept.map(({ line }) => line), ...moved.flat()].sort();
}
const left = () => db.$count(modelCalls);

describe("moving a day of model calls", () => {
  test("the calls of a checked day leave the table and are in its part, each once and to the microsecond", async () => {
    const [one, other] = [await workspace(), await workspace()];
    for (const ms of [0, 1, DAY - 1]) await call(one, on(40, ms));
    await call(other, on(40));
    await call(one, on(41));
    await db.execute(sql`UPDATE ${modelCalls}
      SET ended_at = ended_at + interval '123 microseconds'`);
    await checkDays();
    const before = await everywhere();
    const sums = await db.select().from(modelCallDaySums);

    expect(await move()).toMatchObject({
      days: 3,
      calls: 5,
      parts: 3,
      failed: 0,
    });

    expect(await left()).toBe(0);
    expect(await everywhere()).toEqual(before);
    expect(await db.select().from(modelCallDaySums)).toEqual(sums);
    const parts = await db.select().from(modelCallArchives);
    const day = dayOf(on(40));
    const own = parts.find(
      (part) => part.workspaceId === one && part.day === day,
    );
    expect(own).toMatchObject({ part: 1, callCount: 3 });
    expect(own?.namedIds).toHaveLength(3);
    expect(own?.objectKey).toStartWith(
      `${MODEL_CALL_ARCHIVE_PREFIX}${one}/${day}/`,
    );
    for (const [object] of bucket.objects.values()) {
      expect(object?.held).toBe(true);
    }
    // Nothing is added up again for want of its calls, and nothing is left.
    await checkDays();
    expect(await db.select().from(modelCallDaySums)).toEqual(sums);
    expect(await move()).toMatchObject({ days: 0, calls: 0, failed: 0 });
  });

  test("whatever step it stops at, no call is lost or in two places, and the next pass goes on", async () => {
    const id = await workspace();
    for (let nth = 0; nth < 4; nth += 1) await call(id, on(40, nth));
    await checkDays();
    const before = await everywhere();
    const errors: string[] = [];
    const stopped = async () => {
      expect(
        await move({
          onDay: (_, result) => {
            if ("error" in result) errors.push(String(result.error));
          },
        }),
      ).toMatchObject({ calls: 0, parts: 0, failed: 1 });
      expect(await left()).toBe(4);
      expect(await db.$count(modelCallArchives)).toBe(0);
      expect(await everywhere()).toEqual(before);
    };

    for (const step of [
      "put",
      "duplicate",
      "unversioned",
      "hold",
      "get",
    ] as const) {
      bucket.fail = step;
      await stopped();
    }
    bucket.fail = undefined;
    bucket.tamper = true;
    await stopped();
    bucket.tamper = false;

    // The rows are deleted, and what records them is then refused.
    await db.execute(sql`ALTER TABLE ${modelCallArchives}
      ADD CONSTRAINT refuse CHECK (call_count < 4)`);
    await stopped();
    await db.execute(sql`ALTER TABLE ${modelCallArchives}
      DROP CONSTRAINT refuse`);
    expect(errors).toHaveLength(7);
    // Nothing is held or read back that has no version of its own.
    const refused = expect.stringContaining("was not created as a new version");
    expect(errors.slice(1, 3)).toEqual([refused, refused]);

    expect(await move()).toMatchObject({ calls: 4, parts: 1, failed: 0 });
    expect(await left()).toBe(0);
    expect(await everywhere()).toEqual(before);
  });

  test.each([
    ["changed", 2, sql`UPDATE ${modelCalls} SET input_tokens = 8`],
    ["was deleted", 1, sql`DELETE FROM ${modelCalls}`],
  ])(
    "a call that %s after it was read is in no part of what was read",
    async (_, kept, statement) => {
      const id = await workspace();
      const one = await call(id, on(40));
      await call(id, on(40, 1));
      await checkDays();
      const { hold } = bucket;
      bucket.hold = async (...of) => {
        await hold(...of);
        await db.execute(sql`${statement} WHERE exchange_id = ${one}`);
      };

      expect(await move()).toMatchObject({ calls: 0, failed: 1 });

      expect(await left()).toBe(kept);
      expect(await db.$count(modelCallArchives)).toBe(0);
      bucket.hold = hold;
      expect(await move()).toMatchObject({ calls: kept, failed: 0 });
      expect(await everywhere()).toHaveLength(kept);
    },
  );

  test("a part recorded without the answer coming back is moved once", async () => {
    const id = await workspace();
    await call(id, on(40));
    await checkDays();
    const before = await everywhere();
    const { transaction } = db;
    db.transaction = (async (...of: Parameters<typeof transaction>) => {
      await transaction.apply(db, of);
      throw new Error("the connection is gone");
    }) as typeof transaction;

    expect(await move()).toMatchObject({ calls: 0, failed: 1 });
    db.transaction = transaction;

    expect(await move()).toMatchObject({ calls: 0, failed: 0 });
    expect(await left()).toBe(0);
    expect(await everywhere()).toEqual(before);
  });

  test("a day that fails holds up no other", async () => {
    const [one, other] = [await workspace(), await workspace()];
    await call(one, on(40));
    await call(other, on(40));
    await checkDays();
    const { putImmutable } = bucket;
    bucket.putImmutable = (key, body) =>
      key.includes(one)
        ? Promise.reject(new Error("refused"))
        : putImmutable(key, body);

    expect(await move()).toMatchObject({ days: 1, calls: 1, failed: 1 });

    const [part] = await db.select().from(modelCallArchives);
    expect(part?.workspaceId).toBe(other);
    expect(await left()).toBe(1);
  });

  test("a day over one part's size is more parts, and a call that came later is one of its own", async () => {
    const id = await workspace();
    const many = MODEL_CALLS_A_PART + 1;
    await db.execute(sql`INSERT INTO ${modelCalls}
        (exchange_id, kind, workspace_id, session_id, model, ended_as, ended_at,
         recorded_at)
      SELECT gen_random_uuid()::text, 'session', ${id}::uuid, gen_random_uuid(),
        'model-a', 'succeeded', at, at
      FROM (SELECT ${on(40).toISOString()}::timestamptz
        + n * interval '1 second' AS at
        FROM generate_series(1, ${many}::integer) n) made`);
    await checkDays();
    expect(await move()).toMatchObject({ days: 1, calls: many, parts: 2 });

    await call(id, on(40));
    expect(await move()).toMatchObject({ days: 1, calls: 1, parts: 1 });

    const parts = await db
      .select({
        part: modelCallArchives.part,
        calls: modelCallArchives.callCount,
      })
      .from(modelCallArchives)
      .orderBy(modelCallArchives.part);
    expect(parts).toEqual([
      { part: 1, calls: MODEL_CALLS_A_PART },
      { part: 2, calls: 1 },
      { part: 3, calls: 1 },
    ]);
  });
});

describe("what is not moved", () => {
  test("a day whose turn comes once a server that cannot read it is there, until none is", async () => {
    const id = await workspace();
    for (const daysAgo of [40, 41, 42]) await call(id, on(daysAgo));
    await checkDays();
    const before = await everywhere();
    // An older server comes up while the first day is moved.
    let old: string | undefined;
    const unread = async () => old;
    const onDay = () => {
      old = "an older release";
    };

    expect(await move({ unread, onDay })).toMatchObject({
      days: 1,
      calls: 1,
      failed: 0,
      waiting: "an older release",
    });
    expect(await left()).toBe(2);
    expect(await everywhere()).toEqual(before);
    expect(await move({ unread })).toMatchObject({ days: 0 });
    await expect(
      move({ unread: () => Promise.reject(new Error("no answer")) }),
    ).rejects.toThrow("no answer");
    expect(await left()).toBe(2);

    old = undefined;
    const told = await move({ unread });
    expect(told).toMatchObject({ days: 2, calls: 2 });
    expect(told).not.toHaveProperty("waiting");
    expect(await everywhere()).toEqual(before);
  });

  test("a day whose sums were not counted again, whichever way it is not", async () => {
    const id = await workspace();
    await call(id, on(40));
    expect(await move()).toMatchObject({ days: 0 });
    // Added up once, and not counted again yet.
    await addUpModelCallDays(db, { budgetMs: 60_000 });
    const [day] = await db
      .select()
      .from(modelCallAddedDays)
      .where(eq(modelCallAddedDays.day, dayOf(on(40))));
    expect(day).toMatchObject({ calls: 1, checked: false });
    expect(await move()).toMatchObject({ days: 0 });
    expect(await left()).toBe(1);
  });

  test("a call of the last 30 days, however few days the setting has, and one the setting keeps longer", async () => {
    const id = await workspace();
    for (const daysAgo of [8, 29, 30, 31, 60, 61]) {
      await call(id, on(daysAgo, DAY / 2));
    }
    await checkDays();

    await move({ afterDays: 0 });
    expect(await left()).toBe(6);
    await move({ afterDays: 60 });
    expect(await left()).toBe(5);
    await move({ afterDays: 7 });

    const kept = await db.select().from(modelCalls);
    expect(kept.map(({ endedAt }) => dayOf(endedAt)).sort()).toEqual(
      [30, 29, 8].map((daysAgo) => dayOf(on(daysAgo))),
    );
  });

  test("a call that may still be written to or charged, whatever holds it, until it is settled", async () => {
    const workspaceId = await workspace();
    const [session, judgment, charged, asking, late] = [
      await call(workspaceId, on(40)),
      await call(workspaceId, on(40)),
      await call(workspaceId, on(40)),
      await call(workspaceId, on(40)),
      await call(workspaceId, on(40)),
    ];
    await call(workspaceId, on(40));
    const [at, unknown] = [on(40), { model: "model-a" } as never];
    const open = { reserve: unknown, openedAt: at, leaseExpiresAt: at };
    await db.insert(providerExchanges).values({
      ...open,
      exchangeId: session,
      sessionId: randomUUID(),
      attemptId: "att-1",
    });
    await db.insert(achievementJudgmentExchanges).values({
      ...open,
      exchangeId: judgment,
      judgmentId: randomUUID(),
      connectionId: "conn-a",
    });
    const talk = (exchangeId: string, state: "in_flight" | "timed_out") => ({
      id: randomUUID() as ConversationCallId,
      workspaceId,
      agentId: randomUUID(),
      tokenHash: randomBytes(32),
      rootKind: "none" as const,
      connectionId: "conn-a",
      path: "/v1/messages",
      model: "model-a",
      maxTokens: 1,
      maxRequestBytes: 1,
      state,
      exchangeId,
      expiresAt: at,
      startedAt: at,
      endedAt: state === "in_flight" ? null : at,
      unknownAt: state === "in_flight" ? null : at,
    });
    const reported = talk(late, "timed_out");
    await db
      .insert(conversationCalls)
      .values([talk(asking, "in_flight"), reported]);
    await db.insert(budgetReservations).values(
      [charged, reported.id].map((callId) => ({
        callId,
        workspaceId,
        rootKind: "none" as const,
        unmetered: false,
        costUsd: 0.01,
        tokens: 1,
      })),
    );
    await checkDays();
    const kept = async () =>
      new Set(
        (await db.select().from(modelCalls)).map(
          ({ exchangeId }) => exchangeId,
        ),
      );
    expect(await move()).toMatchObject({ calls: 1, failed: 0 });
    expect(await kept()).toEqual(
      new Set([session, judgment, charged, asking, late]),
    );

    await db.update(providerExchanges).set({ releasedAt: at });
    await db.update(achievementJudgmentExchanges).set({ releasedAt: at });
    await db.update(budgetReservations).set({ state: "released", endedAt: at });
    await db.update(conversationCalls).set({ state: "resolved", endedAt: at });
    expect(await move()).toMatchObject({ calls: 5, failed: 0 });
  });

  test("anything in a dry run, which counts what would be", async () => {
    const id = await workspace();
    for (const daysAgo of [40, 41, 41, 10]) await call(id, on(daysAgo));
    await checkDays();
    const days: string[] = [];
    const told = await move({
      dryRun: true,
      onDay: ({ day }) => days.push(day),
    });
    expect(told).toMatchObject({ days: 2, calls: 3, parts: 0, failed: 0 });
    expect(told.bytes).toBeGreaterThan(3 * 100);
    expect(days).toEqual([dayOf(on(41)), dayOf(on(40))]);
    expect(bucket.objects.size).toBe(0);
    expect(await left()).toBe(4);
    expect(await db.$count(modelCallArchives)).toBe(0);
  });
});
