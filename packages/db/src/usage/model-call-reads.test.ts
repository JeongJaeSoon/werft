import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallId,
  type ConversationId,
  type ConversationTurnId,
  conversationCallKeySchema,
  type ModelCallEnd,
  type ModelCallResult,
} from "@werft-ai/contracts";
import type {
  ModelCallFilter,
  ModelCallReader,
  ModelCallSort,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  conversationCalls,
  conversations,
  executions,
  modelCalls,
  sessionCleanups,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import {
  modelCallHealth,
  modelCallPage,
  modelCallSummary,
  modelCallsNumbered,
  modelCallTook,
  modelCallUsual,
} from "./model-call-reads.ts";
import { createPostgresModelCallStore } from "./model-call-store.ts";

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
    hiddenAgentIds: [],
  };
  return {
    workspaceId,
    agentId,
    reader,
    session,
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
        endedAt: after(HOUR),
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
    await it.call({ sessionId: it.open, endedAs: "busy", ...times }),
  ];
  const store = createPostgresModelCallStore(db);
  const spell = {
    model: "model-a",
    connectionIds: ["conn-a", "conn-hidden"],
    ...PERIOD,
  };
  const answers = async () => ({
    summary: await summary(it.reader),
    text: await summary(it.reader, { text: "MODEL" }),
    busy: await store.busy(it.reader, [spell], {}, PERIOD.until),
    file: (await store.chunk(it.reader, PERIOD, {}, { limit: 100 })).rows,
    near: await Promise.all(
      (
        await modelCallPage(
          db,
          it.reader,
          PERIOD,
          {},
          { sort: "recent", limit: 9 },
        )
      ).map((row) => store.near(it.reader, row, 5)),
    ),
    health: await modelCallHealth(db, it.reader, PERIOD),
    took: await modelCallTook(db, it.reader, PERIOD, {}),
    usual: await Promise.all(
      ["model-a", "model-b"].map((model) =>
        modelCallUsual(
          db,
          it.reader,
          { connectionId: "conn-a", model },
          PERIOD.until,
        ),
      ),
    ),
    lists: await Promise.all(
      (["recent", "longest", "slowest_first_response"] as const).map((sort) =>
        listed(it, sort),
      ),
    ),
  });
  const before = await answers();
  expect(total(before.summary.counts.ends)).toBe(3);
  expect(before.lists.map((ids) => ids.length)).toEqual([3, 3, 3]);
  expect(before.text).toEqual(before.summary);
  expect(before.busy).toMatchObject([{ calls: 3, failed: 1 }]);
  expect(before.file).toHaveLength(3);
  expect(before.near.map(({ calls }) => calls).sort()).toEqual([1, 2, 2]);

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
    await it.call({
      sessionId: it.hidden,
      connectionId: "conn-hidden",
      endedAs: "busy",
    }),
    await it.call({ kind: "m1", ...theirs }),
    await other.call({ sessionId: other.open, ...theirs }),
  ];
  expect(await answers()).toEqual(before);

  const found = async (of: Parameters<typeof modelCallsNumbered>[2]) =>
    (await modelCallsNumbered(db, it.reader, of, 10)).map(
      (row) => row.exchangeId,
    );
  for (const exchangeId of seen) {
    const exchangeIdStart = exchangeId.slice(0, 8);
    expect(await found({ exchangeId })).toEqual([exchangeId]);
    expect(await found({ exchangeIdStart })).toEqual([exchangeId]);
  }
  for (const exchangeId of unseen) {
    const exchangeIdStart = exchangeId.slice(0, 8);
    expect(await found({ exchangeId })).toEqual([]);
    expect(await found({ exchangeIdStart })).toEqual([]);
  }
  expect(await found({ attemptId })).toEqual([seen[0] ?? ""]);
  expect(new Set(await found({ sessionId: it.open }))).toEqual(
    new Set([seen[0] ?? "", seen[2] ?? ""]),
  );
  expect(new Set(await found({ agentId: it.agentId }))).toEqual(new Set(seen));
  for (const of of [
    { attemptId: hiddenAttemptId },
    { sessionId: it.hidden },
    { agentId: other.agentId },
    { providerRequestId: "req_hidden" },
  ]) {
    expect(await found(of)).toEqual([]);
  }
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
    endedAt: after(-99 * HOUR),
  });
  const late = await it.call({
    sessionId,
    attemptId,
    turnSequence: 2,
    providerRequestId: "req_late",
    providerMessageId: "msg_late",
  });
  const other = await it.call({
    sessionId,
    attemptId: "att-other",
    endedAt: after(-1),
  });
  const executionId = `exec-${attemptId}`;
  await db.insert(executions).values({
    id: executionId,
    sessionId,
    backend: "fake",
    generation: 1,
    desiredState: "running",
    observedState: "running",
  });
  const [answer, step] = [
    await it.call({ conversationId: it.ownDm }),
    await it.call({ conversationId: it.ownDm }),
  ];
  const conversationTurnId = randomUUID() as ConversationTurnId;
  for (const [exchangeId, turn] of [
    [answer, conversationTurnId],
    [step, randomUUID() as ConversationTurnId],
  ] as const) {
    await db.insert(conversationCalls).values({
      id: randomUUID() as ConversationCallId,
      workspaceId: it.workspaceId,
      agentId: it.agentId,
      tokenHash: Buffer.from(exchangeId),
      rootKind: "user",
      connectionId: "conn-a",
      path: "/v1/messages",
      model: "model-a",
      maxTokens: 1,
      maxRequestBytes: 1,
      state: "in_flight",
      exchangeId,
      startedAt: after(0),
      expiresAt: after(HOUR),
      callKey: conversationCallKeySchema.parse(`turn-${turn}:m2`),
      callClass: "m2",
      attempt: 1,
      conversationId: it.ownDm,
      conversationTurnId: turn,
    });
  }
  const found = async (of: Parameters<typeof modelCallsNumbered>[2]) =>
    (await modelCallsNumbered(db, it.reader, of, 10)).map(
      (row) => row.exchangeId,
    );
  expect(await found({ attemptId })).toEqual([late, old]);
  expect(await found({ executionId })).toEqual([late, old]);
  expect(await found({ sessionId })).toEqual([late, other, old]);
  expect(await found({ conversationTurnId })).toEqual([answer]);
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
  const waits = [100, 200, 300, 400, 450, 5_000];
  for (const [index, firstHeaderMs] of waits.entries()) {
    await it.call({ sessionId, firstHeaderMs, endedAt: after(index) });
  }
  await it.call({
    sessionId,
    endedAs: "error",
    httpStatus: 401,
    endedAt: after(2 * HOUR),
  });
  await it.call({
    sessionId,
    endedAs: "busy",
    httpStatus: 429,
    endedAt: after(2 * HOUR),
  });
  // Outside: the period holds its start and not its end.
  await it.call({ sessionId, endedAt: after(-1) });
  await it.call({ sessionId, endedAt: PERIOD.until });
  const read = await summary(it.reader);
  expect(read.buckets.map((bucket) => bucket.since)).toEqual(
    [0, 1, 2, 3].map((hour) => after(hour * HOUR)),
  );
  expect(read.buckets.map(({ ends }) => total(ends))).toEqual([6, 0, 2, 0]);
  expect(read.buckets[0]).toMatchObject({
    ends: [{ endedAs: "succeeded", httpStatus: null, calls: 6 }],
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

test("a bucket holds its first moment and not the next one's, in however many the period is cut", async () => {
  const it = await world();
  // Of these, width_bucket puts the 15th's first moment in the 14th.
  const count = 22;
  for (let nth = 0; nth < count; nth += 1) {
    await it.call({ sessionId: it.open, endedAt: after(nth * HOUR) });
  }
  const read = await modelCallSummary(
    db,
    it.reader,
    { since: SINCE, until: after(count * HOUR) },
    {},
    count,
  );
  expect(read.buckets.map(({ ends }) => total(ends))).toEqual(
    Array.from({ length: count }, () => 1),
  );
});

test("[보안] of the calls about one in its channel, those the reader may not see are of no count, place or row", async () => {
  const it = await world();
  const channel = randomUUID() as ConversationId;
  await db.insert(conversations).values({
    id: channel,
    workspaceId: it.workspaceId,
    agentId: it.agentId,
    kind: "channel",
    teamId: "T1",
    channelId: "C1",
  });
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: it.workspaceId,
    appId: "A1",
    teamId: "T1",
  });
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId: it.workspaceId,
    agentId: it.agentId,
    installationId,
    surfaceKind: "private_channel",
    externalSurfaceId: "C1",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "full",
  });
  const asked = (nth: number, requesterUserId: string | null) =>
    it.call({
      conversationId: channel,
      requesterUserId,
      endedAt: after(nth * 1_000),
    });
  const others = [await asked(0, randomUUID()), await asked(1, randomUUID())];
  const own = await asked(2, it.reader.viewer.userId);
  others.push(await asked(3, randomUUID()));
  const store = createPostgresModelCallStore(db);
  const near = async (more: Partial<ModelCallReader>) => {
    const viewer = { ...it.reader.viewer, privateChannels: [channel] };
    const reader = { ...it.reader, viewer, ...more };
    const { rows } = await store.numbered(
      reader,
      { exchangeId: own },
      { limit: 1 },
    );
    const [row] = rows;
    if (row === undefined) throw new Error("the reader's own is not found");
    const read = await store.near(reader, row, 5);
    return { ...read, rows: read.rows.map(({ exchangeId }) => exchangeId) };
  };
  // In the channel, and told of no other's calls of its agent.
  expect(await near({ agentIds: [], own: true })).toEqual({
    calls: 1,
    position: 1,
    rows: [own],
  });
  expect(await near({ agentIds: [it.agentId] })).toEqual({
    calls: 4,
    position: 3,
    rows: [others[0], others[1], own, others[2]] as string[],
  });
});

test("a bucket's tokens are of the calls it kept whose answer began", async () => {
  const it = await world();
  const used = (inputTokens: number, more: Call = {}) =>
    it.call({
      sessionId: it.open,
      inputTokens,
      outputTokens: 20,
      cacheCreationInputTokens: 300,
      cacheReadInputTokens: 4_000,
      endedAt: after(0),
      ...more,
    });
  await used(1);
  await used(2, { endedAs: "broken" });
  await used(5, { endedAt: after(HOUR) });
  await used(7, { model: "model-b" });
  await used(9, { sessionId: it.hidden });
  await it.call({ sessionId: it.open, endedAs: "busy", endedAt: after(0) });
  const none = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
  const read = await summary(it.reader, { models: ["model-a"] });
  expect(read.buckets.map(({ tokens }) => tokens)).toEqual([
    { input: 3, output: 40, cacheCreation: 600, cacheRead: 8_000 },
    { input: 5, output: 20, cacheCreation: 300, cacheRead: 4_000 },
    none,
    none,
  ]);
});

test("a filter narrows the figures and the list, and its own choices keep the counts it would have", async () => {
  const it = await world();
  const sessionId = it.open;
  const otherAgent = randomUUID();
  const slow = { endedAs: "busy", durationMs: 10_000 } as const;
  const kept = await it.call({ sessionId, ...slow, firstHeaderMs: 15 });
  await it.call({ sessionId, ...slow, endedAs: "succeeded", firstHeaderMs: 5 });
  await it.call({ sessionId, ...slow, model: "model-b" });
  await it.call({ sessionId, ...slow, connectionId: "conn-b" });
  await it.call({ sessionId, ...slow, agentId: otherAgent });
  await it.call({ sessionId, ...slow, kind: "session_title" });
  await it.call({ sessionId, ...slow, durationMs: 9_999, firstHeaderMs: 90 });
  await it.call({ sessionId, ...slow, durationMs: null });
  await it.call({ sessionId, model: "model-c", durationMs: 1 });
  await it.call({ conversationId: it.ownDm, ...slow });
  const filter: ModelCallFilter = {
    results: ["busy"],
    models: ["model-a"],
    agentIds: [it.agentId],
    connectionIds: ["conn-a"],
    kinds: ["session"],
    slow: true,
    sessionId,
  };
  const read = await summary(it.reader, filter);
  const busy = [{ endedAs: "busy", httpStatus: null, calls: 1 }] as const;
  expect(read.buckets.flatMap(({ ends }) => ends)).toEqual([...busy]);
  // To ten milliseconds.
  expect(read.firstResponse).toEqual({ p50Ms: 20, p95Ms: 20 });
  const byKey = (choices: { key: string | null; ends: unknown[] }[]) =>
    Object.fromEntries(choices.map(({ key, ends }) => [key, ends]));
  const { counts } = read;
  expect(counts).toMatchObject({ all: 9, slow: 1 });
  expect(
    Object.fromEntries(counts.ends.map((end) => [end.endedAs, end.calls])),
  ).toEqual({ busy: 1, succeeded: 1 });
  expect(byKey(counts.models)).toEqual({
    "model-a": busy,
    "model-b": busy,
    // In the period, and none of it left by the other filters.
    "model-c": [],
  });
  expect(byKey(counts.agents)).toEqual({
    [it.agentId]: busy,
    [otherAgent]: busy,
  });
  expect(byKey(counts.connections)).toEqual({ "conn-a": busy, "conn-b": busy });
  expect(byKey(counts.kinds)).toEqual({ session: busy, session_title: busy });
  const page = await modelCallPage(db, it.reader, PERIOD, filter, {
    sort: "recent",
    limit: 10,
  });
  expect(page.map((row) => row.exchangeId)).toEqual([kept]);
  const talk = await summary(it.reader, { conversationId: it.ownDm });
  expect(talk.counts.all).toBe(1);
  // An agent whose usage the reader may not read is no choice of a filter.
  const narrow = await summary({ ...it.reader, agentIds: [otherAgent] });
  expect(narrow.counts.agents.map(({ key }) => key)).toEqual([otherAgent]);
});

test("a result filter tells a refused key from the model's own error, and holds every failure", async () => {
  const it = await world();
  const sessionId = it.open;
  const ended = async (endedAs: ModelCallEnd, httpStatus: number | null) =>
    it.call({ sessionId, endedAs, httpStatus });
  const refused = [await ended("error", 401), await ended("error", 403)];
  const failed = [await ended("error", 500), await ended("unreached", null)];
  const unknown = [await ended("cut", 200), await ended("unreported", null)];
  const stopped = [await ended("stopped", 200)];
  const kept = async (...results: ModelCallResult[]) => {
    const page = await modelCallPage(
      db,
      it.reader,
      PERIOD,
      { results },
      { sort: "recent", limit: 10 },
    );
    const { buckets } = await summary(it.reader, { results });
    expect(total(buckets.flatMap(({ ends }) => ends))).toBe(page.length);
    return new Set(page.map((row) => row.exchangeId));
  };
  expect(await kept("refused")).toEqual(new Set(refused));
  expect(await kept("model_error")).toEqual(new Set(failed));
  expect(await kept("refused", "model_error")).toEqual(
    new Set([...refused, ...failed]),
  );
  expect(await kept("unknown")).toEqual(new Set(unknown));
  expect(await kept("stopped")).toEqual(new Set(stopped));
});

test("a reader's own calls are of the sessions they started and the conversations' made for them, beside those of the agents they read", async () => {
  const it = await world();
  const { userId } = it.reader.viewer;
  const managed = randomUUID();
  await db
    .update(sessions)
    .set({ createdByUserId: userId })
    .where(eq(sessions.id, it.open));
  const others = await it.session(false);
  const own = [
    await it.call({ sessionId: it.open }),
    await it.call({ conversationId: it.ownDm, requesterUserId: userId }),
  ];
  const ofManaged = await it.call({ sessionId: others, agentId: managed });
  await it.call({ sessionId: others });
  await it.call({ conversationId: it.ownDm, requesterUserId: randomUUID() });
  // Made for them where they may no longer look.
  await it.call({ conversationId: it.othersDm, requesterUserId: userId });
  const read = async (reach: Pick<ModelCallReader, "agentIds" | "own">) => {
    const page = await modelCallPage(
      db,
      { ...it.reader, ...reach },
      PERIOD,
      {},
      { sort: "recent", limit: 10 },
    );
    return new Set(page.map((row) => row.exchangeId));
  };
  expect(await read({ agentIds: [], own: true })).toEqual(new Set(own));
  expect(await read({ agentIds: [managed], own: true })).toEqual(
    new Set([...own, ofManaged]),
  );
  expect(await read({ agentIds: [managed] })).toEqual(new Set([ofManaged]));
  expect(await read({ agentIds: [] })).toEqual(new Set());
});

test("the median time taken is of the calls the filters keep, to a tenth of a second", async () => {
  const it = await world();
  const took = (filter: ModelCallFilter = {}) =>
    modelCallTook(db, it.reader, PERIOD, filter);
  expect(await took()).toBeNull();
  for (const durationMs of [1_000, 2_049, 2_050, 60_000]) {
    await it.call({ sessionId: it.open, durationMs });
  }
  await it.call({ sessionId: it.open, model: "model-b", durationMs: 90_000 });
  await it.call({ sessionId: it.hidden, durationMs: 90_000 });
  await it.call({ sessionId: it.open, endedAs: "unreported" });
  await it.call({
    sessionId: it.open,
    durationMs: 90_000,
    endedAt: PERIOD.until,
  });
  await it.call({ conversationId: it.ownDm, durationMs: 90_000 });
  expect(await took({ models: ["model-a"], sessionId: it.open })).toBe(2_000);
  expect(await took({ sessionId: it.open })).toBe(2_100);
});

test("an hour is busy from two calls turned away and over one in five, and a connection's counts are of the picked time", async () => {
  const it = await world();
  const many = async (count: number, values: Call) => {
    for (let index = 0; index < count; index += 1) {
      await it.call({ sessionId: it.open, ...values });
    }
  };
  const busy = { endedAs: "busy", httpStatus: 429 } as const;
  // One in five, then over it, then a lone one.
  await many(2, { ...busy, endedAt: after(1) });
  await many(8, { endedAt: after(2), firstHeaderMs: 50 });
  await many(2, { ...busy, endedAt: after(HOUR + 2) });
  await many(1, { endedAt: after(HOUR + 1), firstHeaderMs: 10 });
  await many(3, { endedAt: after(HOUR + 1), firstHeaderMs: 100 });
  await many(2, { endedAt: after(HOUR + 1), firstHeaderMs: 900 });
  await many(1, { endedAt: after(HOUR + 3), firstHeaderMs: 900 });
  // Counted in, they would make the hour's two busy no more than one in five.
  for (const endedAs of ["stopped", "cut", "unreported"] as const) {
    await many(1, { endedAs, endedAt: after(HOUR + 3) });
  }
  await many(1, { model: "model-b", endedAt: after(HOUR + 4) });
  await many(1, { ...busy, model: "model-b", endedAt: after(2 * HOUR) });
  await many(3, { model: "model-b", endedAt: after(2 * HOUR + 1) });
  await many(1, {
    model: "model-b",
    endedAs: "cut",
    endedAt: after(2 * HOUR + 2),
  });
  await many(1, { connectionId: null, endedAt: after(HOUR) });
  for (const [endedAs, httpStatus] of [
    ["error", 401],
    ["broken", 200],
  ] as const) {
    await many(1, {
      connectionId: "conn-b",
      endedAs,
      httpStatus,
      endedAt: after(HOUR),
    });
  }
  await many(1, { connectionId: "conn-b", endedAt: after(0) });
  await many(1, { connectionId: "conn-b", endedAt: after(2 * HOUR) });
  const picked = { since: after(HOUR), until: after(2 * HOUR) };
  const health = await modelCallHealth(db, it.reader, PERIOD, picked);
  expect(
    health.busyHours.map(({ hour, ...of }) => ({
      ...of,
      hour: new Date(hour),
    })),
  ).toEqual([
    {
      connectionId: "conn-a",
      model: "model-a",
      hour: after(HOUR),
      calls: 9,
      busy: 2,
      failed: 2,
    },
  ]);
  expect(health.connections).toEqual([
    {
      connectionId: "conn-a",
      every: 13,
      calls: 10,
      busy: 2,
      failed: 2,
      p50Ms: 100,
    },
    {
      connectionId: "conn-b",
      every: 2,
      calls: 2,
      busy: 0,
      failed: 2,
      p50Ms: null,
    },
  ]);
  expect(
    health.models.map(({ lastFailedAt, ...of }) => ({
      ...of,
      lastFailedAt: lastFailedAt && new Date(lastFailedAt),
    })),
  ).toEqual([
    {
      connectionId: "conn-a",
      model: "model-a",
      calls: 9,
      busy: 2,
      failed: 2,
      lastFailedAt: after(HOUR + 2),
      succeededSince: 1,
    },
    {
      connectionId: "conn-a",
      model: "model-b",
      calls: 1,
      busy: 0,
      failed: 0,
      lastFailedAt: after(2 * HOUR),
      succeededSince: 3,
    },
    {
      connectionId: "conn-b",
      model: "model-a",
      calls: 2,
      busy: 0,
      failed: 2,
      lastFailedAt: after(HOUR),
      succeededSince: 1,
    },
  ]);
});

test("the usual is of the same connection and model's successes of seven days", async () => {
  const it = await world();
  const sessionId = it.open;
  const until = after(0);
  const DAY = 24 * HOUR;
  const usual = (connectionId = "conn-a") =>
    modelCallUsual(db, it.reader, { connectionId, model: "model-a" }, until);
  expect(await usual()).toEqual({
    calls: 0,
    firstResponseMs: null,
    answerMs: null,
    cacheRead: null,
  });
  for (const [firstHeaderMs, durationMs, cacheReadInputTokens] of [
    [100, 1_100, 0],
    [200, 5_200, 12],
    [900, 3_900, 196],
  ]) {
    const times = { endedAt: after(-DAY), firstHeaderMs, durationMs };
    await it.call({
      sessionId,
      ...times,
      inputTokens: 1,
      outputTokens: 500,
      cacheCreationInputTokens: 3,
      cacheReadInputTokens,
    });
  }
  const far = { sessionId, firstHeaderMs: 1, durationMs: 2 };
  await it.call({ ...far, endedAt: after(-7 * DAY - 1) });
  await it.call({ ...far, endedAt: until });
  for (const other of [
    { model: "model-b" },
    { connectionId: "conn-b" },
    { endedAs: "broken" },
  ] as const) {
    await it.call({ ...far, endedAt: after(-DAY), ...other });
  }
  expect(await usual()).toEqual({
    calls: 3,
    firstResponseMs: 200,
    answerMs: 3_000,
    cacheRead: 0.75,
  });
});

test("a session's call knows which of its turn's calls it was", async () => {
  const it = await world();
  const own = { sessionId: it.open, turnSequence: 2 };
  const ids = [
    await it.call({ ...own, endedAt: after(0), kind: "session_title" }),
    await it.call({ ...own, endedAt: after(1) }),
    await it.call({ ...own, endedAt: after(2), endedAs: "busy" }),
    await it.call({ ...own, endedAt: after(3) }),
    await it.call({ ...own, endedAt: after(4), turnSequence: 3 }),
    await it.call({ sessionId: it.open, endedAt: after(5) }),
  ];
  await it.call({ ...own, sessionId: it.hidden, endedAt: after(0) });
  const page = await modelCallPage(
    db,
    it.reader,
    PERIOD,
    {},
    {
      sort: "recent",
      limit: 10,
    },
  );
  expect(page.map((row) => [row.exchangeId, row.turnCall])).toEqual(
    ids.map((id, index) => [id, [null, 1, 2, 3, 1][index] ?? null]).reverse(),
  );
});

test("a session the cleanup hid takes its calls out of the figures and the list", async () => {
  const it = await world();
  await it.call({ sessionId: it.open });
  expect(await listed(it, "recent")).toHaveLength(1);
  await db.insert(sessionCleanups).values({
    sessionId: it.open,
    state: "deleted",
    noticeId: randomUUID(),
    periodDays: 30,
    lastUsedAt: SINCE,
    notifiedAt: SINCE,
    slackNotice: "sent",
    deletedAt: SINCE,
    purgeAfter: PERIOD.until,
  });
  expect(await listed(it, "recent")).toEqual([]);
  expect(total((await summary(it.reader)).counts.ends)).toBe(0);
});

test("the newest page is found behind any number of hidden calls", async () => {
  const it = await world();
  const old = await it.call({ sessionId: it.open, endedAt: after(0) });
  await db.insert(modelCalls).values(
    Array.from({ length: 1_001 }, () => ({
      exchangeId: randomUUID(),
      kind: "session" as const,
      workspaceId: it.workspaceId,
      sessionId: it.hidden,
      model: "model-a",
      endedAs: "succeeded" as const,
      endedAt: after(1),
    })),
  );
  expect(await listed(it, "recent")).toEqual([old]);
});

test("[보안] the busy hours of a text looked for leave out the calls of places the reader may not see", async () => {
  const it = await world();
  await it.call({ sessionId: it.open, endedAs: "busy" });
  const spell = { model: "model-a", connectionIds: ["conn-a"], ...PERIOD };
  const read = () =>
    createPostgresModelCallStore(db).busy(
      it.reader,
      [spell],
      { text: "MODEL" },
      PERIOD.until,
    );
  const before = await read();
  expect(before).toMatchObject([{ calls: 1, failed: 1 }]);
  await it.call({ sessionId: it.hidden, endedAs: "busy" });
  await it.call({ conversationId: it.othersDm, endedAs: "busy" });
  expect(await read()).toEqual(before);
});

test("pages in every order hold each call once, those of the same time too", async () => {
  const it = await world();
  // Each of the four counts decides a place among them.
  const used = [
    [9, 0, 0, 0],
    [0, 8, 0, 0],
    [0, 0, 7, 0],
    [0, 0, 0, 6],
    [2, 1, 1, 1],
    [1, 1, 2, 1],
    [1, 1, 1, 1],
  ] as const;
  type Placed = Record<"at" | "wait" | "took" | "tokens", number>;
  const calls: (Placed & { id: string })[] = [];
  for (const [index, [input, output, created, read]] of used.entries()) {
    const call = {
      id: randomUUID(),
      at: Math.floor(index / 3),
      wait: index % 2,
      took: 10 - Math.floor(index / 2),
      tokens: input + output + created + read,
    };
    calls.push(call);
    await it.call({
      exchangeId: call.id,
      sessionId: it.open,
      endedAt: after(call.at),
      firstHeaderMs: call.wait,
      durationMs: call.took,
      inputTokens: input,
      outputTokens: output,
      cacheCreationInputTokens: created,
      cacheReadInputTokens: read,
    });
  }
  const untimed = await it.call({ sessionId: it.open, endedAt: after(HOUR) });
  const sorted = (of: keyof Placed) =>
    [...calls]
      .sort((a, b) => b[of] - a[of] || (a.id < b.id ? 1 : -1))
      .map(({ id }) => id);
  expect(await listed(it, "recent")).toEqual([untimed, ...sorted("at")]);
  expect(await listed(it, "slowest_first_response")).toEqual(sorted("wait"));
  expect(await listed(it, "longest")).toEqual(sorted("took"));
  expect(await listed(it, "most_tokens")).toEqual(sorted("tokens"));
});
