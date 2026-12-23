import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  conversations,
  modelCalls,
  sessionShares,
  sessions,
} from "../schema.ts";
import {
  type ModelCallFilter,
  type ModelCallReader,
  type ModelCallSort,
  modelCallPage,
  modelCallSummary,
  modelCallsNumbered,
} from "./model-call-reads.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // What a call hangs on is not under test: no foreign keys, no triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const SINCE = new Date("2026-12-01T00:00:00Z");
const HOUR = 3_600_000;
const PERIOD = { since: SINCE, until: new Date(SINCE.getTime() + 4 * HOUR) };
const after = (ms: number) => new Date(SINCE.getTime() + ms);

type Call = Partial<typeof modelCalls.$inferInsert>;

/** A workspace with a person, their agent, and what they may see and not. */
async function world() {
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const agentId = randomUUID();
  const session = async (hidden: boolean) => {
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
    });
    if (hidden) {
      await db.insert(sessionShares).values({
        sessionId: id,
        ownerId: workspaceId,
        workspaceId,
        scope: "people",
      });
    }
    return id;
  };
  const dmOf = async (personUserId: string) => {
    const id = randomUUID() as ConversationId;
    await db
      .insert(conversations)
      .values({ id, workspaceId, agentId, kind: "dm", personUserId });
    return id;
  };
  const reader: ModelCallReader = {
    workspaceId,
    viewer: { userId, apiKeyId: null, agentIds: [agentId] },
    agentIds: null,
  };
  return {
    workspaceId,
    agentId,
    reader,
    open: await session(false),
    hidden: await session(true),
    ownDm: await dmOf(userId),
    othersDm: await dmOf(randomUUID()),
    call: async (values: Call): Promise<string> => {
      const exchangeId = values.exchangeId ?? randomUUID();
      await db.insert(modelCalls).values({
        kind: values.conversationId ? "m2" : "session",
        workspaceId,
        agentId,
        connectionId: "conn-a",
        model: "model-a",
        endedAs: "succeeded",
        startedAt: after(HOUR),
        ...values,
        exchangeId,
      });
      return exchangeId;
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

const summary = (reader: ModelCallReader, filter: ModelCallFilter = {}) =>
  modelCallSummary(db, reader, PERIOD, filter, 4);
const total = (ends: { calls: number }[]) =>
  ends.reduce((sum, end) => sum + end.calls, 0);

/** Every page of the calls, `limit` at a time. */
async function listed(it: World, sort: ModelCallSort, limit = 2) {
  const ids: string[] = [];
  let after: Awaited<ReturnType<typeof modelCallPage>>[number] | undefined;
  do {
    const page = await modelCallPage(
      db,
      it.reader,
      PERIOD,
      {},
      {
        sort,
        limit,
        ...(after && { after }),
      },
    );
    ids.push(...page.map((row) => row.exchangeId));
    after = page.length === limit ? page.at(-1) : undefined;
  } while (after !== undefined);
  return ids;
}

test("a call in a session or a conversation the reader may not see is in no figure, list or search, and nothing tells it is there", async () => {
  const it = await world();
  const other = await world();
  const attemptId = `att-${randomUUID()}`;
  const hiddenAttemptId = `att-${randomUUID()}`;
  for (const [id, sessionId] of [
    [attemptId, it.open],
    [hiddenAttemptId, it.hidden],
  ] as const) {
    await db.insert(attempts).values({
      id,
      sessionId,
      executionId: `exec-${id}`,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: after(HOUR),
    });
  }
  const times = { firstHeaderMs: 700, durationMs: 9_000 };
  const seen = [
    await it.call({ sessionId: it.open, attemptId, turnSequence: 1, ...times }),
    await it.call({ conversationId: it.ownDm, ...times }),
  ];
  const answers = async () => ({
    summary: await summary(it.reader),
    lists: await Promise.all(
      (["recent", "longest", "slowest_first_response"] as const).map((sort) =>
        listed(it, sort),
      ),
    ),
  });
  const before = await answers();
  expect(total(before.summary.counts.ends)).toBe(2);
  expect(before.lists.map((ids) => ids.length)).toEqual([2, 2, 2]);

  const theirs = { firstHeaderMs: 90_000, durationMs: 99_000 };
  const unseen = [
    await it.call({
      sessionId: it.hidden,
      attemptId: hiddenAttemptId,
      turnSequence: 1,
      providerRequestId: "req_hidden",
      model: "model-b",
      ...theirs,
    }),
    await it.call({ conversationId: it.othersDm, ...theirs }),
    await it.call({ kind: "m1", ...theirs }),
    await other.call({ sessionId: other.open, ...theirs }),
  ];
  expect(await answers()).toEqual(before);

  const found = async (of: Parameters<typeof modelCallsNumbered>[2]) =>
    (await modelCallsNumbered(db, it.reader, of, 10)).map(
      (row) => row.exchangeId,
    );
  for (const exchangeId of seen) {
    expect(await found({ exchangeId })).toEqual([exchangeId]);
  }
  for (const exchangeId of unseen) {
    expect(await found({ exchangeId })).toEqual([]);
  }
  expect(await found({ attemptId })).toEqual([seen[0] ?? ""]);
  expect(await found({ sessionId: it.open, turnSequence: 1 })).toEqual([
    seen[0] ?? "",
  ]);
  expect(await found({ attemptId: hiddenAttemptId })).toEqual([]);
  expect(await found({ sessionId: it.hidden, turnSequence: 1 })).toEqual([]);
  expect(await found({ providerRequestId: "req_hidden" })).toEqual([]);
});

test("a number finds its own calls alone, newest first and of any time", async () => {
  const it = await world();
  const sessionId = it.open;
  const attemptId = `att-${randomUUID()}`;
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: after(HOUR),
  });
  const old = await it.call({
    sessionId,
    attemptId,
    turnSequence: 1,
    startedAt: after(-99 * HOUR),
  });
  const late = await it.call({
    sessionId,
    attemptId,
    turnSequence: 2,
    providerRequestId: "req_late",
    providerMessageId: "msg_late",
  });
  await it.call({ sessionId, attemptId: "att-other", turnSequence: 3 });
  const found = async (of: Parameters<typeof modelCallsNumbered>[2]) =>
    (await modelCallsNumbered(db, it.reader, of, 10)).map(
      (row) => row.exchangeId,
    );
  expect(await found({ attemptId })).toEqual([late, old]);
  expect(await found({ sessionId, turnSequence: 1 })).toEqual([old]);
  expect(await found({ providerRequestId: "req_late" })).toEqual([late]);
  const newest = await modelCallsNumbered(db, it.reader, { attemptId }, 1);
  expect(newest).toMatchObject([
    {
      exchangeId: late,
      sessionId,
      attemptId,
      turnSequence: 2,
      providerRequestId: "req_late",
      providerMessageId: "msg_late",
      endedAs: "succeeded",
    },
  ]);
});

test("each bucket counts its own calls by how they ended, with the wait of the calls that had an answer", async () => {
  const it = await world();
  const sessionId = it.open;
  const waits = [100, 200, 300, 400, 5_000];
  for (const [index, firstHeaderMs] of waits.entries()) {
    await it.call({ sessionId, firstHeaderMs, startedAt: after(index) });
  }
  await it.call({
    sessionId,
    endedAs: "error",
    httpStatus: 401,
    startedAt: after(2 * HOUR),
  });
  await it.call({
    sessionId,
    endedAs: "busy",
    httpStatus: 429,
    startedAt: after(2 * HOUR),
  });
  // Outside: the period holds its start and not its end.
  await it.call({ sessionId, startedAt: after(-1) });
  await it.call({ sessionId, startedAt: PERIOD.until });
  const read = await summary(it.reader);
  expect(read.buckets.map((bucket) => bucket.since)).toEqual(
    [0, 1, 2, 3].map((hour) => after(hour * HOUR)),
  );
  expect(read.buckets.map(({ ends }) => total(ends))).toEqual([5, 0, 2, 0]);
  expect(read.buckets[0]).toMatchObject({
    ends: [{ endedAs: "succeeded", httpStatus: null, calls: 5 }],
    p50Ms: 300,
    p95Ms: 5_000,
  });
  expect(read.buckets[2]).toMatchObject({ p50Ms: null, p95Ms: null });
  expect(read.buckets[2]?.ends).toHaveLength(2);
  expect(read.buckets[2]?.ends).toEqual(
    expect.arrayContaining([
      { endedAs: "error", httpStatus: 401, calls: 1 },
      { endedAs: "busy", httpStatus: null, calls: 1 },
    ]),
  );
  expect(read.firstResponse).toEqual({ p50Ms: 300, p95Ms: 5_000 });
});

test("a filter narrows the figures and the list, and its own choices keep the counts it would have", async () => {
  const it = await world();
  const sessionId = it.open;
  const otherAgent = randomUUID();
  const kept = await it.call({ sessionId, endedAs: "busy", firstHeaderMs: 9 });
  await it.call({ sessionId, firstHeaderMs: 700 });
  await it.call({ sessionId, endedAs: "busy", model: "model-b" });
  await it.call({ sessionId, endedAs: "busy", connectionId: "conn-b" });
  await it.call({ sessionId, endedAs: "busy", agentId: otherAgent });
  await it.call({ conversationId: it.ownDm, endedAs: "busy" });
  const filter: ModelCallFilter = {
    outcomes: ["failed"],
    models: ["model-a"],
    agentIds: [it.agentId],
    connectionIds: ["conn-a"],
    sessionId,
  };
  const read = await summary(it.reader, filter);
  expect(read.buckets.flatMap(({ ends }) => ends)).toEqual([
    { endedAs: "busy", httpStatus: null, calls: 1 },
  ]);
  expect(read.firstResponse.p50Ms).toBe(9);
  const byKey = (choices: { key: string | null; calls: number }[]) =>
    Object.fromEntries(choices.map(({ key, calls }) => [key, calls]));
  expect(
    Object.fromEntries(read.counts.ends.map((end) => [end.endedAs, end.calls])),
  ).toEqual({ busy: 1, succeeded: 1 });
  expect(byKey(read.counts.models)).toEqual({ "model-a": 1, "model-b": 1 });
  expect(byKey(read.counts.agents)).toEqual({
    [it.agentId]: 1,
    [otherAgent]: 1,
  });
  expect(byKey(read.counts.connections)).toEqual({ "conn-a": 1, "conn-b": 1 });
  const page = await modelCallPage(db, it.reader, PERIOD, filter, {
    sort: "recent",
    limit: 10,
  });
  expect(page.map((row) => row.exchangeId)).toEqual([kept]);
  // An agent whose usage the reader may not read is no choice of a filter.
  const narrow = await summary({ ...it.reader, agentIds: [otherAgent] });
  expect(byKey(narrow.counts.agents)).toEqual({ [otherAgent]: 1 });
});

test("pages in every order hold each call once, those of the same time too", async () => {
  const it = await world();
  const calls: { id: string; at: number; wait: number; took: number }[] = [];
  for (let index = 0; index < 7; index += 1) {
    const call = {
      id: randomUUID(),
      at: Math.floor(index / 3),
      wait: index % 2,
      took: 10 - Math.floor(index / 2),
    };
    calls.push(call);
    await it.call({
      exchangeId: call.id,
      sessionId: it.open,
      startedAt: after(call.at),
      firstHeaderMs: call.wait,
      durationMs: call.took,
    });
  }
  const untimed = await it.call({ sessionId: it.open, startedAt: after(HOUR) });
  const sorted = (of: "at" | "wait" | "took") =>
    calls
      .toSorted((a, b) => b[of] - a[of] || (a.id < b.id ? 1 : -1))
      .map(({ id }) => id);
  expect(await listed(it, "recent")).toEqual([untimed, ...sorted("at")]);
  expect(await listed(it, "slowest_first_response")).toEqual(sorted("wait"));
  expect(await listed(it, "longest")).toEqual(sorted("took"));
});
