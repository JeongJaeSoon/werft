import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationCallId,
  ConversationCallKey,
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  ModelCallEnd,
} from "@werft-ai/contracts";
import type {
  ModelCallFilter,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallRow,
  ModelCallSort,
  ModelCallStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  archiveModelCalls,
  MODEL_CALL_KEEP_DAYS,
} from "../limits/model-call-archives.ts";
import { addUpModelCallDays } from "../limits/model-call-days.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  conversationCalls,
  conversations,
  conversationTopics,
  events,
  executions,
  hiddenConversations,
  modelCallAddedDays,
  modelCallArchives,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  providerUsage,
  sessionCleanups,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  workspaces,
} from "../schema.ts";
import { LOST_VERSION } from "../sessions/archive-objects.ts";
import { projectToolCalls } from "../sessions/tool-calls.ts";
import { memoryBucket } from "../testing/archive-bucket.ts";
import { createPostgresModelCallStore } from "./model-call-store.ts";

let client: PGlite;
let db: Database;
let bucket: ReturnType<typeof memoryBucket>;
let store: ModelCallStore;

beforeAll(async () => {
  client = await migratedPGlite();
  // What a call hangs on is not under test: no foreign keys, no triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  bucket = memoryBucket();
  store = createPostgresModelCallStore(db, { archive: bucket });
  for (const table of [
    modelCallAddedDays,
    modelCallArchives,
    modelCallDayHours,
    modelCallDayPlaces,
    modelCallDaySums,
    modelCalls,
  ]) {
    await db.delete(table);
  }
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TODAY = Math.floor(Date.now() / DAY) * DAY;
/** The first of the two days moved, and what is read of them. */
const FIRST = TODAY - 41 * DAY;
const at = (ms: number) => new Date(FIRST + ms);
const dayOf = (ms: number) => at(ms).toISOString().slice(0, 10);
const WHOLE = { since: at(0), until: at(DAY), daily: true };
const ACROSS = { since: at(6 * HOUR), until: at(30 * HOUR) };
const EVERY = { since: at(-DAY), until: new Date(TODAY + DAY) };
const SORTS: ModelCallSort[] = [
  "recent",
  "longest",
  "slowest_first_response",
  "most_tokens",
];

/** A workspace, its places and two people who see different ones of them. */
async function world() {
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId.slice(0, 8)}`,
    name: "ws",
  });
  const [ann, ben] = [randomUUID(), randomUUID()];
  const [agentId, helper] = [randomUUID(), randomUUID()];
  for (const [id, name] of [
    [agentId, "Porter"],
    [helper, "Helper"],
  ] as const) {
    await db.insert(agents).values({
      id,
      workspaceId,
      slug: name.toLowerCase(),
      name,
      managingTeamId: randomUUID(),
    });
  }
  const session = async (title: string, sharedWith?: string) => {
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      title,
      ownerId: workspaceId,
      workspaceId,
      createdByUserId: sharedWith ?? null,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
    });
    if (sharedWith !== undefined) await share(id);
    return id;
  };
  const share = (sessionId: string) =>
    db.insert(sessionShares).values({
      sessionId,
      ownerId: workspaceId,
      workspaceId,
      scope: "people",
    });
  const dm = async (personUserId: string) => {
    const id = randomUUID() as ConversationId;
    await db
      .insert(conversations)
      .values({ id, workspaceId, agentId, kind: "dm", personUserId });
    return id;
  };
  const places = {
    open: await session("Open talk"),
    own: await session("A talk of Ann's", ann),
    dm: await dm(ann),
    other: await dm(ben),
  };
  await db.insert(turns).values(
    [1, 2].map((sequence) => ({
      sessionId: places.open,
      sequence,
      message: "go",
      status: "completed" as const,
      actorId: ann,
      createdAt: at(-HOUR),
    })),
  );
  const reader = (
    userId: string,
    of: Partial<ModelCallReader> = {},
  ): ModelCallReader => ({
    workspaceId,
    viewer: { userId, apiKeyId: null, agentIds: [agentId] },
    agentIds: null,
    hiddenAgentIds: [],
    ...of,
  });
  const readers = {
    ann: reader(ann),
    // Not told of the helper.
    ben: reader(ben, { hiddenAgentIds: [helper] }),
    // Only what Ann started or asked for.
    own: reader(ann, { agentIds: [], own: true }),
  };
  const call = async (
    endedAt: Date,
    values: Partial<typeof modelCalls.$inferInsert>,
  ) => {
    const exchangeId = randomUUID();
    await db.insert(modelCalls).values({
      kind: values.conversationId ? "m2" : "session",
      workspaceId,
      agentId,
      connectionId: "conn-a",
      model: "model-a",
      endedAs: "succeeded",
      httpStatus: 200,
      ...values,
      endedAt,
      recordedAt: endedAt,
      exchangeId,
    });
    return exchangeId;
  };
  /** What a session's call cost, which tells its day. */
  const charge = async (exchangeId: string, sessionId: string, ended: Date) => {
    await db.insert(providerUsage).values({
      exchangeId,
      sessionId,
      attemptId: "att-1",
      model: "model-a",
      inputTokens: 1,
      outputTokens: 1,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      estimated: false,
      costUsd: 0.25,
      pricedBy: "table",
      recordedAt: ended,
    });
  };
  return {
    workspaceId,
    ann,
    ben,
    agentId,
    helper,
    places,
    readers,
    call,
    charge,
    share,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const ENDS: [ModelCallEnd, number | null][] = [
  ["succeeded", 200],
  ["succeeded", 200],
  ["busy", 429],
  ["succeeded", 200],
  ["error", 500],
  ["stopped", 200],
  ["unreached", null],
];

/** Two days of calls of every kind, and some of a day that is never moved. */
async function filled(it: World) {
  const { places, helper, ann } = it;
  const ids: string[] = [];
  for (let nth = 0; nth < 84; nth += 1) {
    const [endedAs, httpStatus] = ENDS[nth % ENDS.length] ?? ["cut", null];
    // Every third with the one before it at one moment, the last few recent.
    const ms = nth < 78 ? Math.floor(nth / 3) * 1.8 * HOUR : 35 * DAY + nth;
    const place = [
      {
        sessionId: places.open,
        turnSequence: 1 + (nth % 2),
        attemptId: "att-1",
      },
      { sessionId: places.own, turnSequence: 1 },
      { conversationId: places.dm, requesterUserId: ann },
      { conversationId: places.other },
      { sessionId: places.open, agentId: helper },
    ][nth % 5];
    const ended = at(ms);
    const answered = endedAs === "succeeded";
    // No two alike, and not in the order of time: a sort has to mix the days.
    const size = (nth * 37) % 84;
    const exchangeId = await it.call(ended, {
      ...place,
      endedAs,
      httpStatus,
      model: nth % 4 ? "model-a" : "model-b",
      connectionId: nth % 6 ? "conn-a" : "conn-b",
      providerRequestId: `req_${nth}`,
      firstHeaderMs: answered ? 400 + 137 * size : null,
      durationMs: 1_000 + 211 * size,
      ...(answered && {
        inputTokens: size,
        outputTokens: 2 * size,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 3,
      }),
    });
    if (place?.sessionId && answered) {
      await it.charge(exchangeId, place.sessionId, ended);
    }
    ids.push(exchangeId);
  }
  return ids;
}

async function moved() {
  for (const _ of ["added up", "checked"]) {
    await addUpModelCallDays(db, { budgetMs: 60_000 });
  }
  const told = await archiveModelCalls(db, bucket, {
    afterDays: 30,
    dryRun: false,
    unread: async () => undefined,
  });
  expect(told.failed).toBe(0);
  return told;
}

/** Every page of a sort, `limit` at a time. */
async function listed(
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter = {},
  sort: ModelCallSort = "recent",
  limit = 7,
) {
  const rows: ModelCallRow[] = [];
  let after: string | undefined;
  do {
    const page = await store.page(reader, period, filter, {
      sort,
      limit,
      ...(after !== undefined && { after }),
    });
    expect(page.rows.length).toBeLessThanOrEqual(limit);
    rows.push(...page.rows);
    after = page.next ?? undefined;
  } while (after !== undefined);
  return rows;
}

async function filed(
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter = {},
) {
  const rows: ModelCallRow[] = [];
  let after: string | undefined;
  do {
    const chunk = await store.chunk(reader, period, filter, {
      limit: 11,
      ...(after !== undefined && { after }),
    });
    rows.push(...chunk.rows);
    after = chunk.next ?? undefined;
  } while (after !== undefined);
  return rows;
}

const idsOf = (rows: readonly ModelCallRow[]) =>
  rows.map(({ exchangeId }) => exchangeId);

describe("what is told of a day is the same before and after it is moved", () => {
  type Told = Record<string, unknown>;
  type Reader = keyof World["readers"];
  // Whose calls each may see, as their places take turns in `filled`: the open
  // session, Ann's, her DM, Ben's DM, and the helper in the open session.
  const SEEN: [Reader, number[]][] = [
    ["ann", [0, 1, 2, 4]],
    ["ben", [0, 3, 4]],
    ["own", [1, 2]],
  ];

  async function sameAfterTheMove(told: () => Promise<Told>) {
    const before = await told();
    expect(await moved()).toMatchObject({ days: 2, calls: 78 });
    const after = await told();
    expect(Object.keys(after)).toEqual(Object.keys(before));
    for (const [what, answer] of Object.entries(before)) {
      expect([what, after[what]]).toEqual([what, answer]);
    }
  }

  test.each(
    SEEN.flatMap(([who]) => [
      [who, "a day", WHOLE] as const,
      [who, "24 hours across two", ACROSS] as const,
    ]),
  )(
    "to %s, of %s",
    async (who, _, period) => {
      const it = await world();
      await filled(it);
      const { places } = it;
      const reader = it.readers[who];
      const filters: ModelCallFilter[] = [
        {},
        { models: ["model-b"], slow: true },
        { results: ["busy", "model_error"], kinds: ["session"] },
        { sessionId: places.own },
        { conversationId: places.dm },
        { text: "talk" },
        { text: "helper" },
      ];
      await sameAfterTheMove(async () => {
        const told: Told = {
          health: await store.health(reader, period, period),
          file: await filed(reader, period),
        };
        for (const [nth, filter] of filters.entries()) {
          // The day's own median is to a tenth of a second when it is daily.
          told[`summary ${nth}`] = await store.summary(
            reader,
            period,
            filter,
            1,
          );
          told[`took ${nth}`] = await store.took(reader, period, filter);
          // Page after page is looked at once: it does not hang on the filter.
          const limit = nth === 0 ? 9 : 100;
          for (const sort of nth < 2 ? SORTS : SORTS.slice(0, 1)) {
            const rows = await listed(reader, period, filter, sort, limit);
            told[`${sort} ${nth}`] = rows;
          }
        }
        return told;
      });
    },
    60_000,
  );

  test.each(SEEN)(
    "to %s, of each call they may see",
    async (who, seen) => {
      const it = await world();
      const ids = await filled(it);
      const { places, agentId } = it;
      const reader = it.readers[who];
      await sameAfterTheMove(async () => {
        const all = await listed(reader, EVERY);
        expect(new Set(idsOf(all))).toEqual(
          new Set(ids.filter((_, nth) => seen.includes(nth % 5))),
        );
        const names = await store.names(reader, all);
        const told: Told = {
          since: await store.recordedSince(it.workspaceId),
          every: all,
          "every in the file": await filed(reader, EVERY),
          names: all.map(({ exchangeId }) => names.get(exchangeId)),
        };
        for (const row of all.filter((_, nth) => nth % 9 === 0)) {
          told[`near ${row.exchangeId}`] = await store.near(reader, row, 5);
        }
        for (const [nth, exchangeId] of ids.slice(20, 30).entries()) {
          const page = { limit: 1, period: ACROSS };
          const found = await store.numbered(reader, { exchangeId }, page);
          told[`number ${nth}`] = found;
        }
        for (const of of [{ sessionId: places.open }, { agentId }]) {
          const page = await store.numbered(reader, of, { limit: 100 });
          told[`of ${Object.keys(of)}`] = page;
        }
        return told;
      });
    },
    60_000,
  );
});

test("a channel whose calls were all moved is among those looked for by name, to who may see it", async () => {
  const it = await world();
  const { workspaceId, agentId } = it;
  const installationId = randomUUID();
  await db
    .insert(slackInstallations)
    .values({ id: installationId, workspaceId, appId: "A1", teamId: "T1" });
  const channel = async (
    channelId: string,
    kind: "public_channel" | "private_channel",
  ) => {
    const id = randomUUID() as ConversationId;
    await db.insert(conversations).values({
      id,
      workspaceId,
      agentId,
      kind: "channel",
      teamId: "T1",
      channelId,
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      installationId,
      surfaceKind: kind,
      externalSurfaceId: channelId,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "full",
    });
    return id;
  };
  const open = await channel("C1", "public_channel");
  const closed = await channel("C2", "private_channel");
  const call = await it.call(at(HOUR), { conversationId: open });
  await it.call(at(HOUR), { conversationId: closed });
  await moved();
  const { ann } = it.readers;
  const next = { since: at(DAY), until: at(2 * DAY) };

  expect(await store.channelsCalling(ann, WHOLE)).toEqual([
    { id: open, agentId, channelId: "C1" },
  ]);
  expect(await store.channelsCalling(ann, next)).toEqual([]);
  const found = await listed(ann, WHOLE, {
    text: "a name no call has",
    channelsNamed: [open],
  });
  expect(idsOf(found)).toEqual([call]);
}, 60_000);

test("a call on the table and one moved of the same day are each counted once", async () => {
  const it = await world();
  await it.call(at(HOUR), { sessionId: it.places.open });
  await moved();
  await it.call(at(2 * HOUR), { sessionId: it.places.open });
  const { ann } = it.readers;

  const summary = await store.summary(ann, WHOLE, {}, 1);
  expect(summary.counts.all).toBe(2);
  expect(await listed(ann, WHOLE)).toHaveLength(2);
  expect(await filed(ann, WHOLE)).toHaveLength(2);
});

describe("the days that are read one at a time", () => {
  test("over 24 hours with a moved day in it, what every call is counted for is refused, and a list and a file are not", async () => {
    const it = await world();
    await it.call(at(HOUR), { sessionId: it.places.other as string });
    await moved();
    const { ann } = it.readers;
    const long = { since: at(0), until: at(DAY + 1) };
    const refused = {
      code: "BAD_REQUEST",
      message:
        "This period includes calls moved to file storage, which are read at most 24 hours at a time. Shorten the period, or list with sort=recent or export the CSV.",
    };
    const asked = [
      () => store.summary(ann, long, {}, 1),
      () => store.took(ann, long, {}),
      () => store.health(ann, long, long),
      () => store.page(ann, long, {}, { sort: "longest", limit: 5 }),
      // Whatever narrows it, or the refusal would tell of a hidden session.
      () => store.summary(ann, long, { sessionId: randomUUID() }, 1),
      () => store.summary(ann, long, { sessionId: it.places.own }, 1),
    ];
    for (const read of asked) {
      await expect(read()).rejects.toMatchObject(refused);
    }
    expect(await listed(ann, long)).toEqual([]);
    expect(await filed(ann, long)).toEqual([]);
    // As much of the time with nothing moved in it.
    const later = { since: at(DAY), until: at(4 * DAY) };
    expect((await store.summary(ann, later, {}, 1)).counts.all).toBe(0);
    // Nor is another workspace told that this one has moved calls.
    const { ann: outsider } = (await world()).readers;
    bucket.fail = "get";
    expect((await store.summary(outsider, long, {}, 1)).counts.all).toBe(0);
    expect(await listed(outsider, long)).toEqual([]);
  });

  test("the first day of the longest period is never a moved one", async () => {
    const it = await world();
    // As the service cuts 30 days of them, at any time of a day.
    const until = Math.ceil(Date.now() / DAY) * DAY;
    const since = until - MODEL_CALL_KEEP_DAYS * DAY;
    const month = {
      since: new Date(since),
      until: new Date(until),
      daily: true,
    };
    for (const ended of [since, since - DAY, since - DAY - 1]) {
      await it.call(new Date(ended), { sessionId: it.places.open });
    }
    // The newest day moved leaves one whole day before the period.
    expect(await moved()).toMatchObject({ calls: 1 });
    const [part] = await db.select().from(modelCallArchives);
    expect(part?.lastEndedAt).toEqual(new Date(since - DAY - 1));
    const summary = await store.summary(it.readers.ann, month, {}, 30);
    expect(summary.counts.all).toBe(1);
  });
});

describe("a file that cannot be read", () => {
  const broken: [string, () => void][] = [
    ["is gone", () => bucket.objects.clear()],
    ["is another", () => Object.assign(bucket, { tamper: true })],
    ["does not answer", () => Object.assign(bucket, { fail: "get" })],
    [
      "has no store here",
      () => {
        store = createPostgresModelCallStore(db);
      },
    ],
  ];
  test.each(broken)(
    "one that %s is told of, and never as nothing",
    async (_, breakIt) => {
      const it = await world();
      const { open } = it.places;
      const exchangeId = await it.call(at(HOUR), { sessionId: open });
      await it.charge(exchangeId, open, at(HOUR));
      // One on the table, which would be all there is.
      await moved();
      await it.call(at(2 * HOUR), { sessionId: open });
      const { ann } = it.readers;
      breakIt();
      const unreadable = {
        code: "BACKEND_UNAVAILABLE",
        details: { reason_code: "archived_calls_unreadable" },
      };
      for (const read of [
        () => store.summary(ann, WHOLE, {}, 1),
        () => store.took(ann, WHOLE, {}),
        () => store.health(ann, WHOLE, WHOLE),
        () => listed(ann, WHOLE),
        () => listed(ann, WHOLE, {}, "longest"),
        () => filed(ann, WHOLE),
        () => store.numbered(ann, { exchangeId }, { limit: 1 }),
      ]) {
        await expect(read()).rejects.toMatchObject(unreadable);
      }
      // What was not moved is still told.
      const today = { since: new Date(TODAY), until: new Date(TODAY + DAY) };
      expect((await store.summary(ann, today, {}, 1)).counts.all).toBe(0);
    },
  );
});

test("a file given up as lost is told of by its day, and the days around it are read", async () => {
  const it = await world();
  const { ann } = it.readers;
  for (const day of [0, 1]) {
    await it.call(at(day * DAY + HOUR), { sessionId: it.places.open });
  }
  await moved();
  const lost = at(0).toISOString().slice(0, 10);
  await db
    .update(modelCallArchives)
    .set({ versionId: LOST_VERSION })
    .where(eq(modelCallArchives.day, lost));
  const day = (n: number) => ({ since: at(n * DAY), until: at((n + 1) * DAY) });
  await expect(store.summary(ann, day(0), {}, 1)).rejects.toMatchObject({
    code: "BACKEND_UNAVAILABLE",
    details: { reason_code: "archived_calls_lost", day: lost },
  });
  expect((await store.summary(ann, day(1), {}, 1)).counts.all).toBe(1);
});

test("the calls that remain are read beside a lost day, and what cannot be counted is told as unknown", async () => {
  const it = await world();
  const { ann } = it.readers;
  const { open, own } = it.places;
  const attemptId = "att-1";
  const asked = async (ms: number, sessionId: string, nth: number) => {
    const providerMessageId = `msg_${nth}`;
    const call = await it.call(at(ms), {
      sessionId,
      turnSequence: 1,
      attemptId,
      providerMessageId,
    });
    const [use] = await db
      .insert(events)
      .values({
        sessionId,
        type: "tool_use",
        attemptId,
        sourceSequence: nth,
        createdAt: at(ms),
        payload: {
          type: "assistant",
          tool_call: { id: `use-${nth}`, name: "Bash", input: {} },
        },
        neutral: { provider_message_id: providerMessageId },
      })
      .returning({ id: events.id });
    return { call, use: Number(use?.id) };
  };
  await asked(DAY - HOUR / 2, open, 1);
  const older = await it.call(at(-HOUR / 4), { sessionId: open });
  await it.charge(older, open, at(-HOUR / 4));
  // Of the turn the lost day began, within the hour and hours later.
  const soon = await asked(DAY + HOUR / 4, open, 2);
  const later = await asked(DAY + 5 * HOUR, open, 3);
  const apart = await asked(DAY + 6 * HOUR, own, 4);
  await projectToolCalls(db, {
    batchSize: 1000,
    budgetMs: 60_000,
    marginSeconds: 0,
  });
  await moved();
  await db
    .update(turns)
    .set({ createdAt: at(35 * DAY - HOUR) })
    .where(and(eq(turns.sessionId, open), eq(turns.sequence, 2)));
  const kept = await it.call(at(35 * DAY), {
    sessionId: open,
    turnSequence: 2,
  });
  await db
    .update(modelCallArchives)
    .set({ versionId: LOST_VERSION })
    .where(eq(modelCallArchives.day, at(0).toISOString().slice(0, 10)));

  const second = { since: at(DAY), until: at(2 * DAY) };
  const rows = await listed(ann, second);
  for (const told of [rows, await filed(ann, second)]) {
    expect(new Map(told.map((row) => [row.exchangeId, row.turnCall]))).toEqual(
      new Map([
        [soon.call, null],
        [later.call, null],
        [apart.call, 1],
      ]),
    );
  }
  const row = (id: string) =>
    rows.find(({ exchangeId }) => exchangeId === id) as (typeof rows)[number];

  const [recent] = (
    await store.numbered(ann, { exchangeId: kept }, { limit: 1 })
  ).rows;
  if (recent === undefined) throw new Error("The kept call was not found");
  expect(recent.turnCall).toBe(1);
  const near = await store.near(ann, recent, 5);
  expect(near).toMatchObject({ calls: null, position: null });
  expect(idsOf(near.rows)).toEqual([older, soon.call, later.call, kept]);
  expect(await store.near(ann, row(apart.call), 5)).toMatchObject({
    calls: 1,
    position: 1,
  });
  // One from before the lost day is found by its number.
  const found = await store.numbered(ann, { exchangeId: older }, { limit: 1 });
  expect(idsOf(found.rows)).toEqual([older]);

  // Another call of the number may have been among the lost ones.
  expect(await store.ofTools(ann, [soon.use, later.use, apart.use])).toEqual(
    new Map([
      [later.use, later.call],
      [apart.use, apart.call],
    ]),
  );
  expect(await store.tools(ann, row(soon.call))).toEqual([]);
  expect(await store.tools(ann, row(later.call))).toHaveLength(1);

  // What is newer than the lost day is told before it is refused.
  const first = await store.numbered(ann, { sessionId: open }, { limit: 5 });
  expect(idsOf(first.rows)).toEqual([kept, later.call, soon.call]);
  const next = { limit: 5, after: first.next ?? "" };
  await expect(
    store.numbered(ann, { sessionId: open }, next),
  ).rejects.toMatchObject({ details: { reason_code: "archived_calls_lost" } });
});

describe("[보안] who sees a moved call", () => {
  /** What each read tells `reader` of the calls of `ids`. */
  async function seen(reader: ModelCallReader, ids: readonly string[]) {
    const { counts } = await store.summary(reader, WHOLE, {}, 1);
    const all = await listed(reader, WHOLE);
    for (const sort of SORTS.slice(1)) {
      expect(new Set(idsOf(await listed(reader, WHOLE, {}, sort)))).toEqual(
        new Set(idsOf(all)),
      );
    }
    expect(new Set(idsOf(await filed(reader, WHOLE)))).toEqual(
      new Set(idsOf(all)),
    );
    expect(counts.all).toBe(all.length);
    const numbered: string[] = [];
    for (const exchangeId of ids) {
      const whole = { limit: 5, period: WHOLE };
      for (const of of [
        { exchangeId },
        { exchangeIdStart: exchangeId.slice(0, 8) },
      ]) {
        numbered.push(...idsOf((await store.numbered(reader, of, whole)).rows));
      }
    }
    expect(new Set(numbered)).toEqual(new Set(idsOf(all)));
    return new Set(idsOf(all));
  }
  const full = {
    firstHeaderMs: 5,
    durationMs: 9,
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
  };

  test("a right that changed after the move is as it is now, both ways", async () => {
    const it = await world();
    const { open, own } = it.places;
    const calls = [
      await it.call(at(HOUR), { ...full, sessionId: open }),
      await it.call(at(HOUR), { ...full, sessionId: own }),
    ];
    const [ofOpen, ofOwn] = calls as [string, string];
    await moved();
    expect(await seen(it.readers.ann, calls)).toEqual(new Set(calls));
    expect(await seen(it.readers.ben, calls)).toEqual(new Set([ofOpen]));

    await it.share(open);
    await db.delete(sessionShares).where(eq(sessionShares.sessionId, own));
    expect(await seen(it.readers.ben, calls)).toEqual(new Set([ofOwn]));
  });

  test("a deleted session's and a hidden thread's calls are in no figure, list, file or number", async () => {
    const it = await world();
    const { open, dm, own } = it.places;
    const kept = await it.call(at(HOUR), { ...full, sessionId: open });
    const deleted = await it.call(at(HOUR), { ...full, sessionId: own });
    const topicId = randomUUID() as ConversationTopicId;
    const hidden = await it.call(at(HOUR), { ...full, conversationId: dm });
    const beside = await it.call(at(HOUR), { ...full, conversationId: dm });
    await db.insert(conversationTopics).values({
      id: topicId,
      workspaceId: it.workspaceId,
      agentId: it.agentId,
      conversationId: dm,
      conversationKind: "dm",
    });
    const conversationTurnId = randomUUID() as ConversationTurnId;
    await db.insert(conversationCalls).values({
      id: randomUUID() as ConversationCallId,
      workspaceId: it.workspaceId,
      agentId: it.agentId,
      conversationId: dm,
      conversationTurnId,
      topicId,
      callClass: "m2",
      callKey: `${topicId}:m2` as ConversationCallKey,
      attempt: 1,
      tokenHash: randomBytes(32),
      rootKind: "user",
      connectionId: "conn-a",
      path: "/v1/messages",
      model: "model-a",
      maxTokens: 1,
      maxRequestBytes: 1,
      state: "resolved",
      exchangeId: hidden,
      startedAt: at(HOUR),
      endedAt: at(HOUR),
      expiresAt: at(HOUR),
    });
    const calls = [kept, deleted, hidden, beside];
    await moved();
    const { ann } = it.readers;
    expect(await seen(ann, calls)).toEqual(new Set(calls));
    const ofTurn = () =>
      store.numbered(ann, { conversationTurnId }, { limit: 5 });
    expect(idsOf((await ofTurn()).rows)).toEqual([hidden]);

    const now = new Date();
    await db.insert(sessionCleanups).values({
      sessionId: own,
      state: "deleted",
      noticeId: randomUUID(),
      periodDays: 30,
      lastUsedAt: now,
      notifiedAt: now,
      slackNotice: "sent",
      deletedAt: now,
      purgeAfter: now,
    });
    await db.insert(hiddenConversations).values({
      id: randomUUID(),
      workspaceId: it.workspaceId,
      topicId,
      state: "hidden",
      reason: "sensitive",
      hiderSaw: true,
      hiddenAt: now,
    });

    expect(await seen(ann, calls)).toEqual(new Set([kept, beside]));
    expect(idsOf((await ofTurn()).rows)).toEqual([]);
    const [row] = (
      await store.numbered(
        ann,
        { exchangeId: beside },
        { limit: 1, period: WHOLE },
      )
    ).rows;
    if (row === undefined) throw new Error("no call beside the hidden one");
    expect(await store.near(ann, row, 5)).toMatchObject({
      calls: 1,
      position: 1,
    });
  });

  test("no statement names the table with its schema: that reads the table, and not the part in its place", async () => {
    const it = await world();
    await it.call(at(HOUR), { sessionId: it.places.open });
    await moved();
    const { ann, ben, own } = it.readers;
    const statements: string[] = [];
    store = createPostgresModelCallStore(
      drizzle(client, {
        schema,
        logger: { logQuery: (statement) => statements.push(statement) },
      }) as unknown as Database,
      { archive: bucket },
    );
    for (const reader of [ann, ben, own]) {
      for (const filter of [{}, { text: "talk", slow: true }]) {
        await store.summary(reader, WHOLE, filter, 1);
        await store.took(reader, WHOLE, filter);
        await listed(reader, WHOLE, filter);
        await listed(reader, WHOLE, filter, "longest");
      }
      await store.health(reader, WHOLE, WHOLE);
      await filed(reader, WHOLE);
      const { agentId } = it;
      await store.numbered(reader, { agentId }, { limit: 1 });
    }
    const [row] = await listed(ann, WHOLE);
    if (row === undefined) throw new Error("no moved call");
    await store.near(ann, row, 5);

    const read = statements.filter((of) => of.includes('"model_calls"'));
    expect(read.filter((of) => of.startsWith("WITH")).length).toBeGreaterThan(
      30,
    );
    expect(read.filter((of) => of.includes('."model_calls"'))).toEqual([]);
  });
});

describe("a moved call by its number", () => {
  test("the number of a session or conversation its reader cannot see answers empty", async () => {
    const it = await world();
    const { own, other, dm } = it.places;
    const topicId = randomUUID() as ConversationTopicId;
    const talked = async (conversationId: ConversationId) => {
      const conversationTurnId = randomUUID() as ConversationTurnId;
      const exchangeId = await it.call(at(HOUR), { conversationId });
      await db.insert(conversationCalls).values({
        id: randomUUID() as ConversationCallId,
        workspaceId: it.workspaceId,
        agentId: it.agentId,
        conversationId,
        conversationTurnId,
        topicId,
        callClass: "m2",
        callKey: `${conversationTurnId}:m2` as ConversationCallKey,
        attempt: 1,
        tokenHash: randomBytes(32),
        rootKind: "user",
        connectionId: "conn-a",
        path: "/v1/messages",
        model: "model-a",
        maxTokens: 1,
        maxRequestBytes: 1,
        state: "resolved",
        exchangeId,
        startedAt: at(HOUR),
        endedAt: at(HOUR),
        expiresAt: at(HOUR),
      });
      return { exchangeId, conversationTurnId };
    };
    // Ben sees none of these: a session of Ann's, a direct talk of hers and,
    // in his own, a thread that was hidden. Nor is he told of the helper.
    const ofOwn = await it.call(at(HOUR), {
      sessionId: own,
      attemptId: "att-hid",
      agentId: it.helper,
    });
    await it.charge(ofOwn, own, at(HOUR));
    const ofDm = await talked(dm);
    const ofThread = await talked(other);
    await db.insert(attempts).values({
      id: "att-hid",
      sessionId: own,
      executionId: "exec-hid",
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "finished",
      leaseExpiresAt: at(HOUR),
    });
    await db.insert(executions).values({
      id: "exec-hid",
      sessionId: own,
      backend: "fake",
      generation: 1,
      desiredState: "terminated",
      observedState: "terminated",
    });
    // His own to see, in the same part.
    await it.call(at(HOUR), { sessionId: it.places.open });
    await moved();
    await db.insert(conversationTopics).values({
      id: topicId,
      workspaceId: it.workspaceId,
      agentId: it.agentId,
      conversationId: other,
      conversationKind: "dm",
    });
    await db.insert(hiddenConversations).values({
      id: randomUUID(),
      workspaceId: it.workspaceId,
      topicId,
      state: "hidden",
      reason: "sensitive",
      hiderSaw: true,
      hiddenAt: new Date(),
    });

    bucket.fail = "get";
    const { ben, ann } = it.readers;
    const none = { rows: [], next: null };
    const numbers = [
      { sessionId: own },
      { attemptId: "att-hid" },
      { executionId: "exec-hid" },
      { exchangeId: ofOwn },
      { exchangeIdStart: ofOwn.slice(0, 8) },
      { exchangeId: ofDm.exchangeId },
      { conversationTurnId: ofDm.conversationTurnId },
      { exchangeId: ofThread.exchangeId },
      { conversationTurnId: ofThread.conversationTurnId },
      { agentId: it.helper },
    ];
    for (const number of numbers) {
      expect(await store.numbered(ben, number, { limit: 5 })).toEqual(none);
    }
    const nowhere = randomUUID();
    for (const filter of [{ sessionId: own }, { conversationId: dm }]) {
      const absent =
        "sessionId" in filter
          ? { sessionId: nowhere }
          : { conversationId: nowhere };
      expect(await store.summary(ben, WHOLE, filter, 1)).toEqual(
        await store.summary(ben, WHOLE, absent, 1),
      );
      expect(await store.took(ben, WHOLE, filter)).toEqual(
        await store.took(ben, WHOLE, absent),
      );
      for (const sort of SORTS) {
        expect(await listed(ben, WHOLE, filter, sort)).toEqual([]);
      }
      expect(await filed(ben, WHOLE, filter)).toEqual([]);
    }
    for (const number of [{ sessionId: own }, { exchangeId: ofOwn }]) {
      await expect(
        store.numbered(ann, number, { limit: 5 }),
      ).rejects.toMatchObject({ code: "BACKEND_UNAVAILABLE" });
    }
  });

  test("its cost tells the day; one with none is found by its day alone", async () => {
    const it = await world();
    const { open, dm } = it.places;
    const charged = await it.call(at(HOUR), {
      sessionId: open,
      attemptId: "att-1",
      providerRequestId: "req_charged",
    });
    await it.charge(charged, open, at(HOUR));
    const failed = await it.call(at(2 * HOUR), {
      conversationId: dm,
      endedAs: "error",
      httpStatus: 500,
      providerRequestId: "req_failed",
    });
    expect(await store.movedThrough(it.workspaceId)).toBeNull();
    await moved();
    await db.insert(attempts).values({
      id: "att-1",
      sessionId: open,
      executionId: "exec-1",
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "finished",
      leaseExpiresAt: at(HOUR),
    });
    await db.insert(executions).values({
      id: "exec-1",
      sessionId: open,
      backend: "fake",
      generation: 1,
      desiredState: "terminated",
      observedState: "terminated",
    });
    expect(await store.movedThrough(it.workspaceId)).toBe(dayOf(0));
    const find = async (
      of: Parameters<ModelCallStore["numbered"]>[1],
      period?: ModelCallPeriod,
    ) =>
      idsOf(
        (await store.numbered(it.readers.ann, of, { limit: 5, period })).rows,
      );

    for (const of of [
      { exchangeId: charged },
      { exchangeIdStart: charged.slice(0, 8) },
      { sessionId: open },
      { attemptId: "att-1" },
      { executionId: "exec-1" },
    ]) {
      expect(await find(of)).toEqual([charged]);
    }
    expect(await find({ agentId: it.agentId })).toEqual([failed, charged]);
    for (const [of, id] of [
      [{ exchangeId: failed }, failed],
      [{ providerRequestId: "req_failed" }, failed],
      [{ providerRequestId: "req_charged" }, charged],
    ] as const) {
      expect(await find(of)).toEqual([]);
      expect(await find(of, WHOLE)).toEqual([id]);
      const next = { since: at(DAY), until: at(2 * DAY) };
      expect(await find(of, next)).toEqual([]);
    }
  });

  test("the calls about one are of its session whenever, and of its conversation that day", async () => {
    const it = await world();
    const { open, dm } = it.places;
    for (const ms of [HOUR, 2 * HOUR, DAY + HOUR, 35 * DAY]) {
      await it.call(at(ms), { sessionId: open, turnSequence: 1 });
      await it.call(at(ms), { conversationId: dm });
    }
    await moved();
    const { ann } = it.readers;
    const near = async (filter: ModelCallFilter) => {
      const told = [];
      for (const row of await filed(ann, EVERY)) {
        const place = row.sessionId ?? row.conversationId;
        if (place !== (filter.sessionId ?? filter.conversationId)) continue;
        const { calls, position, rows } = await store.near(ann, row, 3);
        expect(idsOf(rows)).toContain(row.exchangeId);
        told.push([position, calls, rows.length, row.turnCall]);
      }
      return told;
    };
    expect(await near({ sessionId: open })).toEqual([
      [1, 4, 3, 1],
      [2, 4, 3, 2],
      [3, 4, 3, 3],
      [4, 4, 3, 4],
    ]);
    expect(await near({ conversationId: dm })).toEqual([
      [1, 2, 2, null],
      [2, 2, 2, null],
      [1, 1, 1, null],
      [1, 1, 1, null],
    ]);
  });

  test("its tools are found, and it is by its tool", async () => {
    const it = await world();
    const { open, own } = it.places;
    const calls: string[] = [];
    const tools: number[] = [];
    for (const [nth, sessionId] of [open, own].entries()) {
      calls.push(
        await it.call(at(HOUR), {
          sessionId,
          attemptId: "att-1",
          providerMessageId: `msg_${nth}`,
        }),
      );
      const [row] = await db
        .insert(events)
        .values({
          sessionId,
          type: "tool_use",
          attemptId: "att-1",
          sourceSequence: 1 + nth,
          createdAt: at(HOUR),
          payload: {
            type: "assistant",
            tool_call: { id: `use-${nth}`, name: "Bash", input: {} },
          },
          neutral: { provider_message_id: `msg_${nth}` },
        })
        .returning({ id: events.id });
      tools.push(Number(row?.id));
    }
    await projectToolCalls(db, {
      batchSize: 1000,
      budgetMs: 60_000,
      marginSeconds: 0,
    });
    await moved();
    const [first, second] = calls as [string, string];

    const { ann, ben } = it.readers;
    for (const row of await listed(ann, WHOLE)) {
      expect(await store.tools(ann, row)).toMatchObject([{ name: "Bash" }]);
    }
    expect(new Set((await store.ofTools(ann, tools)).values())).toEqual(
      new Set([first, second]),
    );
    expect([...(await store.ofTools(ben, tools)).values()]).toEqual([first]);
  });
});
