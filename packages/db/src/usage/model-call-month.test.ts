import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationCallId,
  ConversationCallKey,
  ConversationId,
  ConversationTopicId,
  ModelCallEnd,
} from "@werft-ai/contracts";
import type { ModelCallFilter, ModelCallReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { eq, not, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { addUpModelCallDays } from "../limits/model-call-days.ts";
import type { Database } from "../queries.ts";
import {
  RequestDeadlineExceededError,
  runWithRequestSignal,
} from "../request-deadline.ts";
import * as schema from "../schema.ts";
import {
  agents,
  conversationCalls,
  conversations,
  conversationTopics,
  deletedSources,
  hiddenConversations,
  modelCallAddedDays,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  sessionCleanups,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  modelCallHealth,
  modelCallPage,
  modelCallSummary,
  modelCallsNumbered,
  modelCallTook,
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DAYS = 5;
// The last day is today, which is never added up.
const UNTIL = (Math.floor(Date.now() / DAY) + 1) * DAY;
const SINCE = UNTIL - DAYS * DAY;
const PERIOD = { since: new Date(SINCE), until: new Date(UNTIL), daily: true };
/** One whole day of it, and three hours of another. */
const PICKED = [
  {
    since: new Date(SINCE + DAY),
    until: new Date(SINCE + 2 * DAY),
    daily: true,
  },
  {
    since: new Date(SINCE + 2 * DAY + 5 * HOUR),
    until: new Date(SINCE + 2 * DAY + 8 * HOUR),
  },
];
/** From within a day to within another. */
const ACROSS = {
  since: new Date(SINCE + 10 * HOUR),
  until: new Date(SINCE + 2 * DAY + 8 * HOUR),
};
/** Whole days of it, `from` the first of them, in `count` buckets. */
type Cut = { from: number; days: number; count: number };
/** In fewer buckets than days, in as many and in more, of whole days or not. */
const CUTS: Cut[] = [
  { from: 0, days: 4, count: 1 },
  { from: 0, days: 4, count: 2 },
  { from: 1, days: 4, count: 3 },
  { from: 1, days: 2, count: 2 },
  { from: 0, days: 2, count: 4 },
];
const daysOf = ({ from, days }: Cut) => ({
  since: new Date(SINCE + from * DAY),
  until: new Date(SINCE + (from + days) * DAY),
  daily: true,
});
const FILTERS: ModelCallFilter[] = [
  {},
  { models: ["model-a"] },
  { results: ["refused", "busy"], slow: true },
  { kinds: ["m2"], connectionIds: ["conn-a", "conn-b"] },
];
/**
 * Of a model, a connection, an agent, sessions and a channel, of a model and
 * a session at once, whose calls count once, and of none.
 */
const TEXTS = [
  "Model-A",
  "CONN-b",
  "helper",
  "talk",
  "model-b",
  "no such name",
];
const TABLES = [
  modelCallAddedDays,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCallDayHours,
] as const;

/** Of one session, another and the channel: who may see them follows. */
type Doors = {
  shared: boolean;
  gone: boolean;
  kind: "public_channel" | "private_channel" | null;
};

/** Two workspaces' sessions and conversations, and who reads them. */
async function world() {
  const [workspaceId, other] = [randomUUID(), randomUUID()];
  const [ann, ben, agentId] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [workspaceId, other]) {
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  }
  const helper = randomUUID();
  await db.insert(agents).values({
    id: helper,
    workspaceId,
    slug: "helper",
    name: "Helper",
    managingTeamId: randomUUID(),
  });
  const session = async (
    of: string,
    sharedWith: string | null,
    title?: string,
  ) => {
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      title: title ?? null,
      ownerId: of,
      workspaceId: of,
      createdByUserId: sharedWith,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
    });
    if (sharedWith !== null) {
      await db.insert(sessionShares).values({
        sessionId: id,
        ownerId: of,
        workspaceId: of,
        scope: "people",
      });
    }
    return id;
  };
  const dm = async (personUserId: string) => {
    const id = randomUUID() as ConversationId;
    await db
      .insert(conversations)
      .values({ id, workspaceId, agentId, kind: "dm", personUserId });
    return id;
  };
  const channel = randomUUID() as ConversationId;
  await db.insert(conversations).values({
    id: channel,
    workspaceId,
    agentId,
    kind: "channel",
    teamId: "T1",
    channelId: "C1",
    channelName: "small-talk",
  });
  // Its title was made from a message since deleted: it is served without it.
  const untitled = await session(workspaceId, null, "Talk of what is withheld");
  await db
    .update(sessions)
    .set({ titleSource: "generated" })
    .where(eq(sessions.id, untitled));
  const source = { team_id: "T1", channel_id: "C2", ts: "1700000001.000001" };
  await db.insert(turns).values({
    sessionId: untitled,
    sequence: 1,
    message: "go",
    status: "completed",
    actorId: ann,
    sources: { direct: [source], inherited: [] },
  });
  await db.insert(deletedSources).values({
    workspaceId,
    teamId: source.team_id,
    channelId: source.channel_id,
    ts: source.ts,
    deletedAt: new Date(),
  });
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: "A1",
    teamId: "T1",
  });
  const cleaned = await session(workspaceId, null, "Talk that is gone");
  const turned = await session(workspaceId, null, "Shared for a while");
  const ofChannel = await session(workspaceId, null);
  await db
    .update(sessions)
    .set({ parentConversationId: channel })
    .where(eq(sessions.id, ofChannel));
  /** How what may change is now: a share, a cleanup and a channel's kind. */
  const be = async ({ shared, gone, kind }: Doors) => {
    await db.delete(sessionShares).where(eq(sessionShares.sessionId, turned));
    if (!shared) {
      await db.insert(sessionShares).values({
        sessionId: turned,
        ownerId: workspaceId,
        workspaceId,
        scope: "people",
      });
    }
    await db.delete(sessionCleanups);
    if (gone) {
      const now = new Date();
      await db.insert(sessionCleanups).values({
        sessionId: cleaned,
        state: "deleted",
        noticeId: randomUUID(),
        periodDays: 30,
        lastUsedAt: now,
        notifiedAt: now,
        slackNotice: "sent",
        deletedAt: now,
        purgeAfter: now,
      });
    }
    await db.delete(surfaceBindings);
    if (kind !== null) {
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        installationId,
        surfaceKind: kind,
        externalSurfaceId: "C1",
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "full",
      });
    }
  };
  await be({ shared: true, gone: true, kind: null });
  const places: Partial<typeof modelCalls.$inferInsert>[] = [
    { sessionId: await session(workspaceId, null) },
    { sessionId: await session(workspaceId, ann) },
    {
      sessionId: await session(workspaceId, ben, "A talk of Ben's on model-b"),
    },
    { sessionId: cleaned },
    { conversationId: await dm(ann) },
    { conversationId: await dm(ben) },
    {},
    { workspaceId: other, sessionId: await session(other, null, "Talk") },
    { workspaceId: null },
    { sessionId: await session(workspaceId, null), agentId: helper },
    { sessionId: untitled },
    { conversationId: channel },
    { sessionId: turned },
    { sessionId: ofChannel },
  ];
  // Ben is in the channel, whatever its kind, and is not told of the helper.
  const readers: ModelCallReader[] = [ann, ben, randomUUID()].map((userId) => ({
    workspaceId,
    viewer: {
      userId,
      apiKeyId: null,
      agentIds: [agentId],
      privateChannels: userId === ben ? [channel] : [],
    },
    agentIds: null,
    hiddenAgentIds: userId === ben ? [helper] : [],
  }));
  const call = async (
    values: Partial<typeof modelCalls.$inferInsert> & { endedAt: Date },
  ) => {
    const exchangeId = randomUUID();
    await db.insert(modelCalls).values({
      kind: values.conversationId ? "m2" : "session",
      workspaceId,
      agentId,
      connectionId: "conn-a",
      model: "model-a",
      endedAs: "succeeded",
      recordedAt: values.endedAt,
      ...values,
      exchangeId,
    });
    return exchangeId;
  };
  return { workspaceId, ann, ben, places, readers, call, be };
}
type World = Awaited<ReturnType<typeof world>>;

/** All that a month tells each reader. `unlike` when the days were not used. */
async function told(it: World, unlike: () => void, texts = TEXTS, cuts = CUTS) {
  const answers: unknown[] = [];
  for (const reader of it.readers) {
    for (const cut of cuts) {
      answers.push(
        await modelCallSummary(db, reader, daysOf(cut), {}, cut.count, unlike),
      );
    }
    for (const filter of FILTERS) {
      answers.push(
        await modelCallSummary(db, reader, PERIOD, filter, DAYS, unlike),
      );
    }
    for (const picked of [PERIOD, ...PICKED]) {
      answers.push(await modelCallHealth(db, reader, PERIOD, picked, unlike));
    }
    for (const period of [PERIOD, ACROSS]) {
      for (const sort of ["recent", "longest"] as const) {
        // More than there are: the newest calls alone never fill it.
        const page = { sort, limit: 500 };
        answers.push(await modelCallPage(db, reader, period, {}, page));
      }
      answers.push(await modelCallTook(db, reader, period, {}));
    }
    answers.push(await modelCallSummary(db, reader, ACROSS, {}, DAYS, unlike));
    for (const text of texts) {
      const page = { sort: "recent", limit: 500 } as const;
      answers.push(
        await modelCallPage(db, reader, ACROSS, { text }, page),
        await modelCallTook(db, reader, PERIOD, { text }),
        await modelCallSummary(db, reader, PERIOD, { text }, DAYS, unlike),
      );
    }
  }
  return JSON.stringify(answers);
}

/** What it tells with every day read from its calls. */
async function toldByCalls(it: World, texts = TEXTS, cuts = CUTS) {
  const kept = await db.select().from(modelCallAddedDays);
  await db.delete(modelCallAddedDays);
  const none = () => {
    throw new Error("no day is added up");
  };
  const answers = await told(it, none, texts, cuts);
  if (kept.length > 0) await db.insert(modelCallAddedDays).values(kept);
  return answers;
}

const addUp = () => addUpModelCallDays(db, { budgetMs: 60_000 });
const dayAt = (nth: number) =>
  new Date(SINCE + nth * DAY).toISOString().slice(0, 10);
/** As if a day had never been added up. */
async function forget(nth: number) {
  for (const table of TABLES) {
    await db.delete(table).where(eq(table.day, dayAt(nth)));
  }
}
const never = () => {
  throw new Error("the days added up were not trusted");
};

const ENDS: [ModelCallEnd, number | null][] = [
  ["succeeded", 200],
  ["succeeded", 200],
  ["busy", 429],
  ["error", 401],
  ["error", 500],
  ["unreached", null],
  ["broken", 200],
  ["stopped", 200],
  ["cut", null],
  ["unreported", null],
];
const callArbitrary = fc.record({
  place: fc.nat({ max: 13 }),
  // The first milliseconds of a day and its last ones too.
  hour: fc.oneof(
    fc.nat({ max: DAYS * 24 - 1 }),
    fc.constantFrom(24, 48, 53, 54),
  ),
  ms: fc.oneof(fc.nat({ max: HOUR - 1 }), fc.constantFrom(0, HOUR - 1)),
  // An hour after its day at the latest, or later than that.
  lateMs: fc.constantFrom(0, 0, 0, 2 * DAY),
  end: fc.constantFrom(...ENDS),
  model: fc.constantFrom("model-a", "model-b", "model-c"),
  connectionId: fc.constantFrom("conn-a", "conn-a", "conn-b", null),
  firstHeaderMs: fc.option(fc.nat({ max: 3_000 })),
  durationMs: fc.option(fc.constantFrom(9_999, 10_000, 400)),
  tokens: fc.option(fc.nat({ max: 9 })),
});
type Made = typeof callArbitrary extends fc.Arbitrary<infer Of> ? Of : never;
const doorsArbitrary: fc.Arbitrary<Doors> = fc.record({
  shared: fc.boolean(),
  gone: fc.boolean(),
  kind: fc.constantFrom("public_channel", "private_channel", null),
});

/** Any whole days of the period, in any number of buckets. */
const cutArbitrary: fc.Arbitrary<Cut> = fc
  .record({
    from: fc.nat({ max: DAYS - 1 }),
    days: fc.integer({ min: 1, max: DAYS }),
    count: fc.integer({ min: 1, max: DAYS + 2 }),
  })
  .map((cut) => ({ ...cut, days: Math.min(cut.days, DAYS - cut.from) }));

const make = (it: World, of: Made) => {
  const endedAt = new Date(SINCE + of.hour * HOUR + of.ms);
  return it.call({
    ...it.places[of.place],
    endedAt,
    recordedAt: new Date(endedAt.getTime() + of.lateMs),
    endedAs: of.end[0],
    httpStatus: of.end[1],
    model: of.model,
    connectionId: of.connectionId,
    firstHeaderMs: of.firstHeaderMs,
    durationMs: of.durationMs,
    inputTokens: of.tokens,
    outputTokens: of.tokens,
    cacheCreationInputTokens: of.tokens,
    cacheReadInputTokens: of.tokens,
  });
};

// Half of the runs each, for a test to end well within its time.
test.each([1, 2])(
  "a month told from its days added up is, for each viewer and to the letter, the month told from its calls (%i of 2)",
  async (nth) => {
    const it = await world();
    await assertProperty(
      fc.asyncProperty(
        fc.array(callArbitrary, { minLength: 1, maxLength: 60 }),
        fc.array(callArbitrary, { maxLength: 10 }),
        doorsArbitrary,
        doorsArbitrary,
        fc.nat({ max: DAYS - 2 }),
        // One more a run, for time: the tests below ask every one of them, and
        // only here is there a call "model-b" finds by two of its names.
        fc.constantFrom(...TEXTS.filter((text) => text !== "model-b")),
        fc.nat({ max: it.readers.length - 1 }),
        fc.array(cutArbitrary, { minLength: 2, maxLength: 2 }),
        // Whether every session's title has "model-b", or hardly one.
        fc.boolean(),
        async (first, later, then, now, again, text, out, cuts, titled) => {
          const texts = ["model-b", text];
          // Two readers a run, for time too.
          const asked = {
            ...it,
            readers: it.readers.filter((_, nth) => nth !== out),
          };
          const same = async () =>
            expect(await told(asked, never, texts, cuts)).toBe(
              await toldByCalls(asked, texts, cuts),
            );
          // Not deleted: each run would read past the rows of those before it.
          for (const table of [modelCalls, ...TABLES]) {
            await db.execute(sql`TRUNCATE ${table}`);
          }
          const common = "On model-b: ";
          const title = sql`replace(COALESCE(${sessions.title}, ''), ${common}, '')`;
          await db
            .update(sessions)
            .set({ title: titled ? sql`${common}::text || ${title}` : title });
          await it.be(then);
          for (const of of first) await make(it, of);
          await addUp();
          await same();
          // Who may see a place, once its days are added up, and one day of
          // them added up after that: a place is open on some days alone.
          await it.be(now);
          await forget(again);
          await addUp();
          // What is written once its day is added up, and the end that came of
          // one nobody knew the end of.
          for (const of of later) {
            await make(it, { ...of, lateMs: 2 * DAY });
          }
          await db
            .update(modelCalls)
            .set({ endedAs: "busy", httpStatus: 429, recordedAt: new Date() })
            .where(eq(modelCalls.endedAs, "unreported"));
          await same();
        },
      ),
      { runs: 12, share: { nth, of: 2 } },
    );
  },
  120_000,
);

/** Two calls a day in each place, on the hour. */
async function filled(it: World, model = "model-a") {
  for (let day = 0; day < DAYS; day += 1) {
    for (const [nth, place] of it.places.entries()) {
      for (const endedAs of ["succeeded", "busy"] as const) {
        await it.call({
          ...place,
          endedAt: new Date(SINCE + day * DAY + nth * HOUR),
          endedAs,
          model,
          firstHeaderMs: 700,
          inputTokens: 3,
        });
      }
    }
  }
}
const daysAdded = async () =>
  (await db.select().from(modelCallAddedDays))
    .map(({ day }) => day)
    .sort()
    .reverse();

test("some days in any number of buckets count each day's calls, tokens and waits in the bucket it is of, from the days added up and from the calls", async () => {
  const it = await world();
  const [reader] = it.readers;
  if (reader === undefined) throw new Error("no reader");
  // As many calls a day as its number, the first at its first moment.
  for (let day = 0; day < 4; day += 1) {
    for (let nth = 0; nth <= day; nth += 1) {
      await it.call({
        ...it.places[0],
        endedAt: new Date(SINCE + day * DAY + nth * 13 * 60_000),
        firstHeaderMs: (day + 1) * 1_000,
        inputTokens: 10,
        outputTokens: 1,
      });
    }
  }
  const read = async (cut: Cut) => {
    const { buckets, counts } = await modelCallSummary(
      db,
      reader,
      daysOf(cut),
      {},
      cut.count,
      never,
    );
    expect(counts.all).toBe(10);
    return buckets.map(({ ends, tokens, p50Ms, p95Ms }) => [
      ends.reduce((sum, { calls }) => sum + calls, 0),
      tokens.input,
      tokens.output,
      p50Ms,
      p95Ms,
    ]);
  };
  const none = [0, 0, 0, null, null];
  const each = [
    [1, 10, 1, 1_000, 1_000],
    [2, 20, 2, 2_000, 2_000],
    [3, 30, 3, 3_000, 3_000],
    [4, 40, 4, 4_000, 4_000],
  ];
  const all = async () => {
    expect(await read({ from: 0, days: 4, count: 1 })).toEqual([
      [10, 100, 10, 3_000, 4_000],
    ]);
    expect(await read({ from: 0, days: 4, count: 2 })).toEqual([
      [3, 30, 3, 2_000, 2_000],
      [7, 70, 7, 4_000, 4_000],
    ]);
    expect(await read({ from: 0, days: 4, count: 4 })).toEqual(each);
    expect(await read({ from: 0, days: 4, count: 8 })).toEqual(
      each.flatMap((day) => [day, none]),
    );
    // From 0, 32 and 64 hours: the second day is in the first of them.
    expect(await read({ from: 0, days: 4, count: 3 })).toEqual([
      [3, 30, 3, 2_000, 2_000],
      [3, 30, 3, 3_000, 3_000],
      [4, 40, 4, 4_000, 4_000],
    ]);
  };
  await all();
  await addUp();
  expect(await daysAdded()).toContain(dayAt(0));
  await all();
});

test("[보안] a text finds a session by the title it is served with and an agent only for those told its name, from the days added up and from the calls", async () => {
  const it = await world();
  await filled(it);
  const [ann, ben] = it.readers;
  if (!ann || !ben) throw new Error("nobody to read as");
  const helper = ben.hiddenAgentIds[0] ?? "";
  // One reads every agent's, the other those of some and their own.
  const reach = { agentIds: [helper, ...ann.viewer.agentIds], own: true };
  const count = async (reader: ModelCallReader, filter: ModelCallFilter) => {
    const page = { sort: "recent", limit: 500 } as const;
    const read = await modelCallSummary(db, reader, PERIOD, filter, DAYS);
    const rows = await modelCallPage(db, reader, PERIOD, filter, page);
    const ends = read.buckets.flatMap((bucket) => bucket.ends);
    expect(ends.reduce((sum, { calls }) => sum + calls, 0)).toBe(rows.length);
    return rows.length;
  };
  const all = async () => {
    for (const of of [{}, reach]) {
      const told = { ...ann, ...of };
      const untold = { ...ben, ...of };
      const none = await count(told, { text: "no such name" });
      expect(none).toBe(0);
      expect(await count(told, { text: "what is withheld" })).toBe(none);
      // Its calls are there, and found by a title that is served.
      expect(await count(told, { text: "for a while" })).toBe(2 * DAYS);
      expect(await count(told, { text: "helper" })).toBe(2 * DAYS);
      expect(await count(told, { agentIds: [helper] })).toBe(2 * DAYS);
      expect(await count(untold, { text: "helper" })).toBe(none);
      expect(await count(untold, { agentIds: [helper] })).toBe(none);
      expect(await count(untold, { agentIds: [helper.toUpperCase()] })).toBe(
        none,
      );
      const { counts } = await modelCallSummary(db, untold, PERIOD, {}, DAYS);
      expect(counts.agents.map(({ key }) => key)).toContain(helper);
    }
  };
  await all();
  await addUp();
  await all();
});

test("[보안] a text most titles have is told from the days added up too, to the letter as from the calls, and of no hidden place", async () => {
  const it = await world();
  await it.be({ shared: false, gone: true, kind: "public_channel" });
  // Every session's title has it, a hidden one's too; no conversation's does.
  await db
    .update(sessions)
    .set({ title: sql`'Work on model-b ' || ${sessions.id}` });
  for (const model of ["model-a", "model-b"]) {
    await filled(it, model);
  }
  const texts = ["work", "model-b"];
  const [ann] = it.readers;
  if (!ann) throw new Error("nobody to read as");
  const unlike = { times: 0 };
  const read = (filter: ModelCallFilter) =>
    modelCallSummary(db, ann, PERIOD, filter, DAYS, () => {
      unlike.times += 1;
    });
  // One of them sees less than half of the calls.
  const newest = () =>
    Promise.all(
      it.readers.map((reader) =>
        modelCallPage(
          db,
          reader,
          PERIOD,
          { text: "work" },
          { sort: "recent", limit: 7 },
        ),
      ),
    );
  const expected = await toldByCalls(it, texts);
  const pages = await newest();
  await addUp();
  expect(await told(it, never, texts)).toBe(expected);
  expect(await newest()).toEqual(pages);
  // Its own, the workspace's, the helper's and the channel's; not the one
  // whose title is withheld.
  const { counts } = await read({ text: "work" });
  expect(counts.all).toBe(4 * 4 * DAYS);
  expect((await read({})).counts.all).toBe(7 * 4 * DAYS);
  // These figures were of the days: with one of them wrong they are not used.
  expect(unlike.times).toBe(0);
  await db.execute(sql`UPDATE model_call_day_sums SET calls = calls + 1
    WHERE ctid = (SELECT ctid FROM model_call_day_sums
      WHERE workspace_id = ${it.workspaceId} AND open LIMIT 1)`);
  expect((await read({ text: "work" })).counts).toEqual(counts);
  expect(unlike.times).toBe(1);
}, 120_000);

test("a read whose client hung up asks nothing more of the database", async () => {
  const it = await world();
  await filled(it);
  await addUp();
  const [reader] = it.readers;
  if (!reader) throw new Error("nobody to read as");
  const leaving = new AbortController();
  let asked = 0;
  const logged = drizzle(client, {
    schema,
    logger: {
      logQuery(text) {
        if (!/^\s*(WITH|SELECT)/i.test(text)) return;
        asked += 1;
        if (asked === 3) leaving.abort();
      },
    },
  }) as unknown as Database;
  const read = () =>
    modelCallSummary(logged, reader, PERIOD, { text: "talk" }, DAYS);
  await expect(runWithRequestSignal(leaving.signal, read)).rejects.toThrow(
    RequestDeadlineExceededError,
  );
  expect(asked).toBe(3);
  await read();
  expect(asked).toBeGreaterThan(6);
});

test("which part of the days a place was added up in tells nothing: turned around, they tell the same", async () => {
  const it = await world();
  for (const kind of ["public_channel", "private_channel"] as const) {
    await it.be({ shared: true, gone: false, kind });
    await filled(it);
    const expected = await toldByCalls(it);
    for (const table of TABLES) await db.delete(table);
    await addUp();
    expect(
      new Set((await db.select().from(modelCallDaySums)).map((of) => of.open)),
    ).toEqual(new Set([true, false]));
    for (const half of [sql`day <= ${dayAt(1)}`, sql`true`]) {
      for (const table of [
        modelCallDayPlaces,
        modelCallDaySums,
        modelCallDayHours,
      ]) {
        await db
          .update(table)
          .set({ open: not(table.open) })
          .where(half);
      }
      expect(await told(it, never)).toBe(expected);
    }
  }
}, 60_000);

test("a place is added up as open when the workspace sees it: shared with it, not cleaned up, and of no channel but a public one", async () => {
  const it = await world();
  const [open, shared, , cleaned, dm] = it.places;
  const [channel, turned, ofChannel] = it.places.slice(-3);
  const named = { open, shared, cleaned, dm, channel, turned, ofChannel };
  const openNow = async () => {
    await addUp();
    const places = await db.select().from(modelCallDayPlaces);
    for (const table of TABLES) await db.delete(table);
    const isOpen = new Set(
      places
        .filter((place) => place.open)
        .map((place) => place.sessionId ?? place.conversationId),
    );
    return Object.entries(named)
      .filter(([, of]) =>
        isOpen.has(of?.sessionId ?? of?.conversationId ?? null),
      )
      .map(([name]) => name);
  };
  await filled(it);
  await it.be({ shared: true, gone: false, kind: "public_channel" });
  expect(await openNow()).toEqual([
    "open",
    "cleaned",
    "channel",
    "turned",
    "ofChannel",
  ]);
  await it.be({ shared: false, gone: true, kind: "private_channel" });
  expect(await openNow()).toEqual(["open"]);
  await it.be({ shared: false, gone: true, kind: null });
  expect(await openNow()).toEqual(["open"]);
});

test("a day's figures are parted as its own places are, whatever another day's were", async () => {
  const it = await world();
  await filled(it);
  await it.be({ shared: true, gone: false, kind: "public_channel" });
  await addUp();
  await it.be({ shared: false, gone: true, kind: "private_channel" });
  await forget(1);
  await addUp();
  const opened = async (table: (typeof TABLES)[1 | 2 | 3]) =>
    db
      .select({ day: table.day, calls: sql<string>`sum(${table.calls})` })
      .from(table)
      .where(eq(table.open, true))
      .groupBy(table.day)
      .orderBy(table.day);
  const places = await opened(modelCallDayPlaces);
  expect(new Set(places.map(({ calls }) => calls)).size).toBe(2);
  expect(await opened(modelCallDaySums)).toEqual(places);
  expect(await opened(modelCallDayHours)).toEqual(places);
});

test("a reader of some agents' calls or of their own is told of no other's by the days added up", async () => {
  const it = await world();
  await filled(it);
  const [ann] = it.readers;
  const helper = it.places.find((place) => place.agentId)?.agentId;
  if (!ann || !helper) throw new Error("nobody to read as");
  const reaches = [
    { agentIds: [] },
    { agentIds: [helper] },
    { agentIds: [], own: true },
  ];
  const read = (reach: Partial<ModelCallReader>) => {
    const reader = { ...ann, ...reach };
    return Promise.all([
      modelCallSummary(db, reader, PERIOD, {}, DAYS, never),
      modelCallHealth(db, reader, PERIOD, PERIOD, never),
    ]);
  };
  const all = async () => {
    const answers: Awaited<ReturnType<typeof read>>[] = [];
    for (const reach of reaches) answers.push(await read(reach));
    return answers;
  };
  const expected = await all();
  expect(expected.map(([{ counts }]) => counts.all)).toEqual([
    0,
    2 * DAYS,
    2 * DAYS,
  ]);
  await addUp();
  expect(await all()).toEqual(expected);
});

test("[보안] a guest is told of no call of a session closed to guests, its days added up or not; a member still is", async () => {
  const it = await world();
  await filled(it);
  const [ann] = it.readers;
  const closed = it.places[0]?.sessionId;
  if (!ann || !closed) throw new Error("nobody to read as");
  const guest: ModelCallReader = {
    ...ann,
    viewer: { ...ann.viewer, guest: { publicIn: [], dms: true } },
  };
  const calls = async () => {
    const all: number[] = [];
    for (const reader of [ann, guest]) {
      const read = await modelCallSummary(db, reader, PERIOD, {}, DAYS, never);
      const page = await modelCallPage(
        db,
        reader,
        PERIOD,
        {},
        {
          sort: "recent",
          limit: 500,
        },
      );
      expect(page).toHaveLength(read.counts.all);
      all.push(read.counts.all);
    }
    return all;
  };
  const [member = 0, before = 0] = await calls();
  await addUp();
  expect(await calls()).toEqual([member, before]);
  await db
    .update(sessions)
    .set({ closedToGuests: true })
    .where(eq(sessions.id, closed));
  const after = [member, before - 2 * DAYS];
  expect(await calls()).toEqual(after);
  await db.delete(modelCallAddedDays);
  expect(await calls()).toEqual(after);
});

test("days not added up are told from their calls, wherever they are: none is missing and none is 0", async () => {
  const it = await world();
  await filled(it);
  const expected = await toldByCalls(it);
  await addUp();
  for (const gone of [[1], [0, 3], [1, 2, 3], [0, 1, 2, 3]]) {
    for (const nth of gone) await forget(nth);
    expect(await told(it, never)).toBe(expected);
    await addUp();
  }
}, 60_000);

test("a month's first responses are to a tenth of a second, from its days and from its calls", async () => {
  const it = await world();
  const [reader] = it.readers;
  if (reader === undefined) throw new Error("no reader");
  for (const [day, firstHeaderMs] of [649, 650, null].entries()) {
    const endedAt = new Date(SINCE + day * DAY);
    await it.call({ ...it.places[0], endedAt, firstHeaderMs });
  }
  const waits = async () => {
    const { buckets, firstResponse } = await modelCallSummary(
      db,
      reader,
      PERIOD,
      {},
      DAYS,
      never,
    );
    return [firstResponse, ...buckets].map(({ p50Ms, p95Ms }) => [
      p50Ms,
      p95Ms,
    ]);
  };
  const expected = [
    [600, 700],
    [600, 600],
    [700, 700],
    ...Array.from({ length: DAYS - 2 }, () => [null, null]),
  ];
  expect(await waits()).toEqual(expected);
  await addUp();
  expect(await waits()).toEqual(expected);
});

test("days that do not add up to what the viewer may see are not used, and that is told", async () => {
  const it = await world();
  await filled(it);
  const narrowed: Doors = { shared: false, gone: true, kind: null };
  await it.be(narrowed);
  // One found by what the days are added up by, one by its places.
  const texts = ["Model-A", "talk"];
  const expected = await toldByCalls(it, texts);
  const [open, shared] = it.places.map((place) => place.sessionId ?? "");
  const addedUp = async () => {
    await it.be({ ...narrowed, shared: true });
    await addUp();
    await it.be(narrowed);
  };
  // As each round below begins, and the days are used then.
  await addedUp();
  expect(await told(it, never, texts)).toBe(expected);
  for (const [broken, spoil] of Object.entries({
    "a sum too many": sql`UPDATE model_call_day_sums SET calls = calls + 1
      WHERE ctid = (SELECT ctid FROM model_call_day_sums
        WHERE workspace_id = ${it.workspaceId} AND open LIMIT 1)`,
    "sums in the other part than their places": sql`UPDATE model_call_day_sums
      SET open = NOT open`,
    "a sum in the other part than its place": sql`UPDATE model_call_day_sums
      SET open = true
      WHERE ctid = (SELECT ctid FROM model_call_day_sums
        WHERE workspace_id = ${it.workspaceId} AND NOT open LIMIT 1)`,
    "an hour in the other part than its place": sql`UPDATE model_call_day_hours
      SET open = true
      WHERE ctid = (SELECT ctid FROM model_call_day_hours
        WHERE workspace_id = ${it.workspaceId} AND NOT open LIMIT 1)`,
    "a place in the other part than its calls": sql`UPDATE model_call_day_places
      SET open = NOT open WHERE session_id = ${shared ?? ""}`,
    "two sums that even out in the end": sql`UPDATE model_call_day_sums
      SET calls = calls + CASE WHEN day = ${dayAt(0)} THEN 1 ELSE -1 END
      WHERE day IN (${dayAt(0)}, ${dayAt(1)}) AND ended_as = 'busy'`,
    "an hour too few": sql`UPDATE model_call_day_hours SET calls = calls - 1
      WHERE day = ${dayAt(1)}`,
    "a hidden place not listed": sql`DELETE FROM model_call_day_places
      WHERE session_id = ${shared ?? ""}`,
    "a seen place not listed": sql`DELETE FROM model_call_day_places
      WHERE session_id = ${open ?? ""}`,
    "a call hidden since then, added as another's": sql`UPDATE model_call_day_sums
      SET model = 'model-z' WHERE workspace_id = ${it.workspaceId}`,
  })) {
    for (const table of TABLES) await db.delete(table);
    await addedUp();
    await db.execute(spoil);
    let unlike = 0;
    const count = () => {
      unlike += 1;
    };
    expect(await told(it, count, texts), broken).toBe(expected);
    expect(unlike, broken).toBeGreaterThan(0);
  }
}, 120_000);

test("a viewer who sees fewer calls than the days need putting right is told of theirs, read by their places alone", async () => {
  const it = await world();
  const [open] = it.places;
  const hidden = it.places.at(-2);
  for (let nth = 0; nth < 5; nth += 1) {
    const endedAt = new Date(SINCE + DAY + nth);
    await it.call({ ...hidden, endedAt, model: "model-hidden" });
    if (nth < 2) await it.call({ ...open, endedAt });
  }
  await addUp();
  await it.be({ shared: false, gone: false, kind: null });
  // Only the places' own calls are read: these figures are not looked at.
  await db.delete(modelCallDaySums);
  const [reader] = it.readers;
  if (reader === undefined) throw new Error("no reader");
  const { counts } = await modelCallSummary(
    db,
    reader,
    PERIOD,
    {},
    DAYS,
    never,
  );
  expect(counts.all).toBe(2);
  expect(counts.models.map(({ key }) => key)).toEqual(["model-a"]);
});

test("every day since the first call is added up once it is two hours over, one with no call too, and the newest first", async () => {
  const it = await world();
  const [open] = it.places;
  const over = Date.now() - 2 * HOUR >= UNTIL - DAY;
  const due = [3, 2, 1, 0].filter((nth) => nth < 3 || over).map(dayAt);
  await it.call({ ...open, endedAt: new Date(SINCE) });
  await it.call({ ...open, endedAt: new Date() });
  // Nobody's: no workspace's days begin with it.
  await it.call({ workspaceId: null, endedAt: new Date(SINCE - 9 * DAY) });
  expect(await addUpModelCallDays(db, { budgetMs: 0 })).toEqual({
    added: 0,
    rewritten: 0,
  });
  expect(await addUp()).toEqual({ added: due.length, rewritten: 0 });
  expect(await daysAdded()).toEqual(due);
  expect(await addUp()).toEqual({ added: 0, rewritten: 0 });
});

test("[보안] a call of a hidden thread is in no figure, list or number, its day added up or not, and its conversation's others still are", async () => {
  const it = await world();
  const [ann] = it.readers;
  const dm = it.places.find((place) => place.conversationId);
  if (!ann?.viewer.agentIds[0] || !dm?.conversationId) {
    throw new Error("nobody to read as");
  }
  const agentId = ann.viewer.agentIds[0];
  const endedAt = new Date(SINCE + HOUR);
  const calls: string[] = [];
  const topics: ConversationTopicId[] = [];
  for (const _ of ["hidden", "kept"]) {
    const exchangeId = await it.call({ ...dm, endedAt });
    const topicId = randomUUID() as ConversationTopicId;
    await db.insert(conversationTopics).values({
      id: topicId,
      workspaceId: it.workspaceId,
      agentId,
      conversationId: dm.conversationId,
      conversationKind: "dm",
    });
    await db.insert(conversationCalls).values({
      id: randomUUID() as ConversationCallId,
      workspaceId: it.workspaceId,
      agentId,
      conversationId: dm.conversationId,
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
      state: "in_flight",
      exchangeId,
      startedAt: endedAt,
      expiresAt: endedAt,
    });
    calls.push(exchangeId);
    topics.push(topicId);
  }
  const page = { sort: "recent", limit: 500 } as const;
  const read = async () => {
    const { counts } = await modelCallSummary(db, ann, PERIOD, {}, DAYS);
    const rows = await modelCallPage(db, ann, PERIOD, {}, page);
    const numbered: string[] = [];
    for (const exchangeId of calls) {
      const found = await modelCallsNumbered(db, ann, { exchangeId }, 1);
      numbered.push(...found.map((row) => row.exchangeId));
    }
    const listed = new Set(rows.map((row) => row.exchangeId));
    expect(new Set(numbered)).toEqual(listed);
    return [counts.all, listed];
  };
  const [hidden, kept] = calls;
  if (!hidden || !kept) throw new Error("no calls");
  expect(await read()).toEqual([2, new Set([hidden, kept])]);
  await db.insert(hiddenConversations).values({
    id: randomUUID(),
    workspaceId: it.workspaceId,
    topicId: topics[0],
    state: "hidden",
    reason: "sensitive",
    hiderSaw: true,
    hiddenAt: new Date(),
  });
  expect(await read()).toEqual([1, new Set([kept])]);
  await addUp();
  expect(await daysAdded()).toContain(dayAt(0));
  expect(await read()).toEqual([1, new Set([kept])]);
});

test("a day that cannot be added up holds up none of the others, and is told of", async () => {
  const it = await world();
  await filled(it);
  await db.execute(
    sql.raw(`ALTER TABLE model_call_added_days
      ADD CONSTRAINT broken CHECK (day <> '${dayAt(2)}')`),
  );
  const others = async () =>
    (await daysAdded()).filter((day) => day <= dayAt(2));
  await expect(addUp()).rejects.toThrow();
  expect(await others()).toEqual([dayAt(1), dayAt(0)]);
  await db.execute(
    sql`ALTER TABLE model_call_added_days DROP CONSTRAINT broken`,
  );
  expect(await addUp()).toEqual({ added: 1, rewritten: 0 });
  expect(await others()).toEqual([dayAt(2), dayAt(1), dayAt(0)]);
});

test("a day is counted again once, and written anew for a call its first count did not see", async () => {
  const it = await world();
  const [open] = it.places;
  await it.call({ ...open, endedAt: new Date(SINCE) });
  await it.call({ ...open, endedAt: new Date(SINCE + DAY) });
  await addUp();
  const under = { ...open, endedAt: new Date(SINCE + 1) };
  await it.call(under);
  expect(await addUp()).toEqual({ added: 0, rewritten: 1 });
  const calls = async () =>
    rowsOf<{ calls: number }>(
      await db.execute(sql`SELECT calls FROM model_call_added_days
        WHERE day = ${dayAt(0)}`),
    )[0]?.calls;
  expect(await calls()).toBe(2);
  expect(await told(it, never)).toBe(await toldByCalls(it));
  // Found the same: not looked at any more.
  expect(await addUp()).toEqual({ added: 0, rewritten: 0 });
  await it.call(under);
  expect(await addUp()).toEqual({ added: 0, rewritten: 0 });
  expect(await calls()).toBe(2);
}, 60_000);
