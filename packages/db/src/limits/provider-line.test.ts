import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  PROVIDER_LINE_CALM_MS,
  PROVIDER_LINE_HEAD_QUIET_MS,
  PROVIDER_LINE_LATER_BY_SENT_MS,
  PROVIDER_LINE_SEND_INTERVAL_MS,
  PROVIDER_REQUEST_BYTES_A_TOKEN,
  type ProviderCallGrade,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  providerCallLine,
  providerLineOuts,
  providerThrottles,
} from "../schema.ts";
import { askProviderLine, providerCallAnswered } from "./provider-line.ts";
import { keepProviderThrottle } from "./provider-throttles.ts";

const connectionId = "anthropic-main";
const model = "claude-sonnet-5-5";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const ask = (
  key: string,
  grade: ProviderCallGrade = "first",
  exchangeId: string = crypto.randomUUID(),
) => askProviderLine(db, { connectionId, model, key, grade, exchangeId });

const goes = async (...asked: Parameters<typeof ask>) =>
  (await ask(...asked)).go;

/** The provider answers 429, saying to wait `seconds`. */
const provider429 = (seconds = 30, exchangeId?: string) =>
  keepProviderThrottle(db, {
    connectionId,
    model,
    retryAfterSeconds: seconds,
    exchangeId,
  });

const earlier = (
  column:
    | typeof providerThrottles.lastOutAt
    | typeof providerThrottles.probeOutAt,
  ms: number,
) => sql`${column} - ${ms}::int * interval '1 millisecond'`;

/** `ms` went by since the line last let a call out. */
const sinceLastOut = (ms: number) =>
  db
    .update(providerThrottles)
    .set({ lastOutAt: earlier(providerThrottles.lastOutAt, ms) });

/** The provider's wait ran out a second ago. */
const waitOver = () =>
  db.update(providerThrottles).set({
    throttledUntil: sql`clock_timestamp() - interval '1 second'`,
    lastOutAt: earlier(providerThrottles.lastOutAt, 1_000),
  });

/** The provider's wait ran out `ms` ago. */
const waitRanOut = (ms: number) =>
  db.update(providerThrottles).set({
    throttledUntil: sql`clock_timestamp() - ${ms}::int * interval '1 millisecond'`,
  });

/** The head let out to try the provider has been out past its quiet time. */
const headQuiet = () =>
  db.update(providerThrottles).set({
    probeOutAt: earlier(
      providerThrottles.probeOutAt,
      PROVIDER_LINE_HEAD_QUIET_MS + 1_000,
    ),
    lastOutAt: earlier(
      providerThrottles.lastOutAt,
      PROVIDER_LINE_HEAD_QUIET_MS + 1_000,
    ),
  });

/** The row first waited `seconds` ago: PGlite's clock ties within one ms. */
const waitingFor = (key: string, seconds: number) =>
  db
    .update(providerCallLine)
    .set({
      waitingSince: sql`clock_timestamp() - make_interval(secs => ${seconds}::int)`,
    })
    .where(eq(providerCallLine.lineKey, key));

const rowOf = async (key: string) =>
  (
    await db
      .select()
      .from(providerCallLine)
      .where(eq(providerCallLine.lineKey, key))
  )[0];

test("no line stands where the provider held nothing back: the call goes and nothing is written", async () => {
  expect(await ask("turn-a")).toEqual({ go: true });
  expect(await db.select().from(providerCallLine)).toEqual([]);
});

test("while the provider's wait runs no call goes: each waits in a row of its own", async () => {
  await provider429();
  expect(await ask("turn-a")).toMatchObject({ go: false, grade: "first" });
  expect(await ask("turn-b", "second")).toMatchObject({
    go: false,
    grade: "second",
  });
  expect(
    (await db.select().from(providerCallLine)).map((row) => row.lineKey).sort(),
  ).toEqual(["turn-a", "turn-b"]);
});

test("a first-grade turn that asks again after its hold ran out goes before a first-grade turn that came after it", async () => {
  await provider429();
  expect(await goes("turn-a")).toBe(false);
  expect(await goes("turn-b")).toBe(false);
  await waitingFor("turn-a", 10);
  await waitingFor("turn-b", 5);
  const stoodAt = (await rowOf("turn-a"))?.waitingSince;
  await waitOver();
  // The proxy answered turn-a 503; its engine sends the call again, as a
  // new exchange.
  expect(await goes("turn-b")).toBe(false);
  expect(await goes("turn-a")).toBe(true);
  expect((await rowOf("turn-a"))?.waitingSince).toEqual(stoodAt as Date);
  await headQuiet();
  expect(await goes("turn-b")).toBe(true);
});

test("a later call does not go while the head, let out after a 429, is not known to be through", async () => {
  await provider429();
  for (const [key, grade, seconds] of [
    ["large-head", "first", 30],
    ["small-behind", "first", 20],
    ["background", "second", 40],
  ] as const) {
    await ask(key, grade);
    await waitingFor(key, seconds);
  }
  await waitOver();
  expect(await goes("small-behind")).toBe(false);
  expect(await goes("large-head")).toBe(true);
  // The head is out, its answer not in: no call of either grade follows.
  const behind = await ask("small-behind");
  expect(behind.go).toBe(false);
  expect("askAgainMs" in behind && behind.askAgainMs).toBeLessThanOrEqual(
    PROVIDER_LINE_HEAD_QUIET_MS,
  );
  expect(await goes("background", "second")).toBe(false);
  await headQuiet();
  expect(await goes("background", "second")).toBe(false);
  expect(await goes("small-behind")).toBe(true);
  await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
  expect(await goes("background", "second")).toBe(true);
});

test("after a 429 the grade goes again from its head", async () => {
  await provider429();
  await waitOver();
  expect(await goes("warm-up")).toBe(true);
  await headQuiet();
  // The line flows: both go, in order, neither waiting for the other's answer.
  const headExchange = crypto.randomUUID();
  expect(await goes("large-head", "first", headExchange)).toBe(true);
  await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
  expect(await goes("small-behind")).toBe(true);
  await waitingFor("large-head", 30);
  // The provider had room for the small call only.
  await provider429(30, headExchange);
  expect(await rowOf("large-head")).toMatchObject({
    passedAt: null,
    passedExchangeId: null,
  });
  expect(await goes("newcomer")).toBe(false);
  await waitOver();
  // Not yet asking again, the head still holds its grade back.
  expect(await goes("newcomer")).toBe(false);
  expect(await goes("large-head")).toBe(true);
  expect(await goes("newcomer")).toBe(false);
  await headQuiet();
  expect(await goes("newcomer")).toBe(true);
});

test("a second-grade call waits while a first-grade call asks, and goes once none does", async () => {
  await provider429();
  await waitOver();
  expect(await goes("warm-up")).toBe(true);
  await headQuiet();
  await provider429(30);
  expect(await goes("person")).toBe(false);
  expect(await goes("background", "second")).toBe(false);
  // The second-grade call has waited longer, and still goes behind.
  await waitingFor("background", 60);
  await waitOver();
  expect(await goes("background", "second")).toBe(false);
  expect(await goes("person")).toBe(true);
  await headQuiet();
  expect(await goes("background", "second")).toBe(true);
});

test("a row whose caller stopped asking holds no one back, and keeps its place", async () => {
  await provider429();
  expect(await goes("gone-quiet")).toBe(false);
  expect(await goes("turn-b")).toBe(false);
  await waitingFor("gone-quiet", 50);
  await db
    .update(providerCallLine)
    .set({ lastAskedAt: sql`clock_timestamp() - interval '20 seconds'` })
    .where(eq(providerCallLine.lineKey, "gone-quiet"));
  const stoodAt = (await rowOf("gone-quiet"))?.waitingSince;
  await waitOver();
  expect(await goes("turn-b")).toBe(true);
  await headQuiet();
  expect(await goes("turn-c")).toBe(true);
  await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
  expect(await goes("gone-quiet")).toBe(true);
  expect((await rowOf("gone-quiet"))?.waitingSince).toEqual(stoodAt as Date);
});

test("a call the provider answered leaves the line, and its turn's next call waits from its own first ask", async () => {
  await provider429();
  await waitOver();
  const exchangeId = crypto.randomUUID();
  expect(await goes("turn-a", "first", exchangeId)).toBe(true);
  await waitingFor("turn-a", 300);
  await providerCallAnswered(db, exchangeId);
  expect(await rowOf("turn-a")).toBeUndefined();
  await provider429();
  expect(await goes("turn-a")).toBe(false);
  const again = (await rowOf("turn-a"))?.waitingSince as Date;
  expect(Date.now() - again.getTime()).toBeLessThan(60_000);
});

test("the exchange let out goes when it asks again; another call of its turn waits where the turn stood", async () => {
  await provider429();
  await waitOver();
  const exchangeId = crypto.randomUUID();
  expect(await goes("turn-a", "first", exchangeId)).toBe(true);
  await waitingFor("turn-a", 300);
  const stoodAt = (await rowOf("turn-a"))?.waitingSince;
  await provider429();
  expect(await goes("turn-a", "first", exchangeId)).toBe(true);
  expect(await goes("turn-a")).toBe(false);
  expect(await rowOf("turn-a")).toMatchObject({
    passedAt: null,
    waitingSince: stoodAt,
  });
});

test("a row nobody asked about for the kept time is gone at the next ask", async () => {
  await provider429();
  expect(await goes("left-long-ago")).toBe(false);
  await db
    .update(providerCallLine)
    .set({ lastAskedAt: sql`clock_timestamp() - interval '11 minutes'` });
  expect(await goes("turn-b")).toBe(false);
  expect(await rowOf("left-long-ago")).toBeUndefined();
});

test("a head larger than all the provider gives in a minute, nothing of it marked for the cache, is told so at once and leaves the line: the call behind it goes", async () => {
  const minuteInputTokens = 50_000;
  await keepProviderThrottle(db, {
    connectionId,
    model,
    retryAfterSeconds: 30,
    minuteInputTokens,
  });
  for (const [key, seconds] of [
    ["large-head", 30],
    ["small-behind", 20],
  ] as const) {
    await ask(key);
    await waitingFor(key, seconds);
  }
  await waitOver();
  const sized = (uncachedBytes: number | undefined) =>
    askProviderLine(db, {
      connectionId,
      model,
      key: "large-head",
      grade: "first",
      exchangeId: crypto.randomUUID(),
      uncachedBytes,
    });
  expect(await goes("small-behind")).toBe(false);

  expect(
    await sized(minuteInputTokens * PROVIDER_REQUEST_BYTES_A_TOKEN + 8),
  ).toEqual({ go: false, tooLarge: true });

  expect(await rowOf("large-head")).toBeUndefined();
  expect(await goes("small-behind")).toBe(true);
});

test("a call as large is not judged by its size while the provider has said nothing of what it gives, or when the call's bytes are not told", async () => {
  await provider429();
  await ask("large-head");
  const large = 10_000_000;
  const sized = (uncachedBytes: number | undefined) =>
    askProviderLine(db, {
      connectionId,
      model,
      key: "large-head",
      grade: "first",
      exchangeId: crypto.randomUUID(),
      uncachedBytes,
    });
  expect(await sized(large)).toMatchObject({ go: false, grade: "first" });
  await keepProviderThrottle(db, {
    connectionId,
    model,
    retryAfterSeconds: 30,
    minuteInputTokens: 50_000,
  });
  // A later 429 that names none keeps the one told before.
  await provider429();
  expect(await sized(undefined)).toMatchObject({ go: false, grade: "first" });
  expect(await sized(large)).toEqual({ go: false, tooLarge: true });
});

/** A line of `count` first-grade rows, `turn-00` its head, whose head is through. */
async function flowingLine(count: number): Promise<string[]> {
  await provider429();
  const keys = Array.from(
    { length: count },
    (_, at) => `turn-${String(at).padStart(2, "0")}`,
  );
  for (const [at, key] of keys.entries()) {
    await ask(key);
    await waitingFor(key, 120 - at);
  }
  await waitOver();
  expect(await goes(keys[0] as string)).toBe(true);
  await headQuiet();
  return keys.slice(1);
}

test("once the head is through, of the calls behind it asked in one moment one goes, and the next is told what is left of the send interval", async () => {
  const behind = await flowingLine(30);
  const answers = [];
  for (const key of behind) answers.push(await ask(key));
  // All 29 asked in the same moment: one goes.
  expect(answers.filter((answer) => answer.go)).toHaveLength(1);
  expect(answers[0]).toEqual({ go: true });
  const next = answers[1];
  expect(next).toMatchObject({ go: false, grade: "first" });
  const told = next !== undefined && "askAgainMs" in next ? next.askAgainMs : 0;
  expect(told).toBeGreaterThan(0);
  expect(told).toBeLessThanOrEqual(PROVIDER_LINE_SEND_INTERVAL_MS);
});

// The callers far back are all told the longest wait, so they wake together:
// what each read of the line before its turn came is stale by then. Letting
// all 29 out takes longer than the calm after the provider's wait: the line
// lets off before, and the callers still in it go then.
test("a line whose callers all wake in one moment, each asking again when told as a proxy holding it does, lets them out one send interval apart in the order they stood while it stands, and the rest once it lets off, their rows kept", async () => {
  const behind = await flowingLine(30);
  await Promise.all(
    behind.map(async (key) => {
      for (;;) {
        const answer = await ask(key);
        if (answer.go) return;
        await Bun.sleep("askAgainMs" in answer ? answer.askAgainMs : 0);
      }
    }),
  );
  const { rows } = await client.query<{ key: string; gap: number | null }>(
    `SELECT line_key AS key,
       (extract(epoch FROM passed_at - lag(passed_at) OVER (ORDER BY passed_at)) * 1000)::float8 AS gap
     FROM provider_call_line
     WHERE passed_at IS NOT NULL AND line_key <> 'turn-00'
     ORDER BY passed_at`,
  );
  const out = rows.map((row) => row.key);
  expect(out.length).toBeGreaterThan(2);
  expect(out.length).toBeLessThan(behind.length);
  expect(out).toEqual(behind.slice(0, out.length));
  const gaps = rows.slice(1).map((row) => row.gap as number);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(
    PROVIDER_LINE_SEND_INTERVAL_MS,
  );
  expect(await db.select().from(providerCallLine)).toHaveLength(30);
}, 30_000);

test("two authorizers asking one connection and model's line keep one send interval between them: the time is the database's", async () => {
  const [second, third, fourth] = await flowingLine(4);
  const other = drizzle(client, { schema }) as unknown as Database;
  const askOther = (key: string) =>
    askProviderLine(other, {
      connectionId,
      model,
      key,
      grade: "first",
      exchangeId: crypto.randomUUID(),
    });
  expect(await goes(second as string)).toBe(true);
  // The other authorizer let nothing out itself, and still waits.
  const waits = await askOther(third as string);
  expect(waits).toMatchObject({ go: false, grade: "first" });
  expect("askAgainMs" in waits && waits.askAgainMs).toBeLessThanOrEqual(
    PROVIDER_LINE_SEND_INTERVAL_MS,
  );
  await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
  expect((await askOther(third as string)).go).toBe(true);
  expect(await goes(fourth as string)).toBe(false);
});

test("where no line stands calls go with no interval between them, also right after a line let its last call out", async () => {
  for (const key of ["turn-a", "turn-b", "turn-c"]) {
    expect(await ask(key)).toEqual({ go: true });
  }
  await provider429();
  await waitOver();
  const exchangeId = crypto.randomUUID();
  expect(await goes("last-in-line", "first", exchangeId)).toBe(true);
  await providerCallAnswered(db, exchangeId);
  // The provider's wait ran out a while ago: no line stands.
  await db.update(providerThrottles).set({
    throttledUntil: sql`clock_timestamp() - interval '1 minute'`,
    lastOutAt: sql`clock_timestamp()`,
  });
  for (const key of ["turn-d", "turn-e", "turn-f"]) {
    expect(await ask(key)).toEqual({ go: true });
  }
  expect(await db.select().from(providerCallLine)).toEqual([]);
});

test("a line one 429 stood up, its calls still coming and asking, lets every call go once the provider's wait and the calm after it are over", async () => {
  const [next, after, last] = (await flowingLine(4)) as [
    string,
    string,
    string,
  ];
  expect(await goes(next)).toBe(true);
  expect(await goes(after)).toBe(false);
  expect(await goes("background", "second")).toBe(false);
  // No 429 comes again.
  await waitRanOut(PROVIDER_LINE_CALM_MS + 1_000);
  for (const [key, grade] of [
    [after, "first"],
    [last, "first"],
    ["background", "second"],
    ["newcomer", "second"],
  ] as const) {
    expect(await ask(key, grade)).toEqual({ go: true });
  }
  expect(await rowOf("newcomer")).toBeUndefined();
});

test("rows still asking hold no call back once the provider's wait and the calm after it are over: the call goes and takes no row, and nothing is written", async () => {
  await provider429();
  expect(await goes("person")).toBe(false);
  expect(await goes("background", "second")).toBe(false);
  await waitRanOut(PROVIDER_LINE_CALM_MS + 1_000);
  const stood = await db.select().from(providerCallLine);
  expect(await ask("newcomer", "second")).toEqual({ go: true });
  expect(await ask("background", "second")).toEqual({ go: true });
  expect(await db.select().from(providerCallLine)).toEqual(stood);
});

test("within the calm after the provider's wait the line still stands: the first grade goes first, in the order it stood", async () => {
  await provider429();
  for (const [key, grade, seconds] of [
    ["background", "second", 60],
    ["early", "first", 30],
    ["later", "first", 20],
  ] as const) {
    expect(await goes(key, grade)).toBe(false);
    await waitingFor(key, seconds);
  }
  await waitRanOut(PROVIDER_LINE_CALM_MS - 2_000);
  expect(await goes("background", "second")).toBe(false);
  expect(await goes("later")).toBe(false);
  expect(await goes("early")).toBe(true);
  expect(await goes("newcomer")).toBe(false);
  expect(await rowOf("newcomer")).toBeDefined();
});

test("a row left standing when the line let off keeps its place: a 429 again puts it ahead of a call that came after", async () => {
  await provider429();
  expect(await goes("old-turn")).toBe(false);
  await waitingFor("old-turn", 30);
  const stoodAt = (await rowOf("old-turn"))?.waitingSince;
  await waitRanOut(PROVIDER_LINE_CALM_MS + 1_000);
  expect(await ask("old-turn")).toEqual({ go: true });
  expect(await ask("new-turn")).toEqual({ go: true });
  await provider429();
  expect(await goes("new-turn")).toBe(false);
  await waitOver();
  expect(await goes("new-turn")).toBe(false);
  expect(await goes("old-turn")).toBe(true);
  expect((await rowOf("old-turn"))?.waitingSince).toEqual(stoodAt as Date);
});

test("a 429 on another connection or model holds this one's calls back in nothing", async () => {
  await keepProviderThrottle(db, {
    connectionId: "another",
    model,
    retryAfterSeconds: 30,
  });
  await keepProviderThrottle(db, {
    connectionId,
    model: "claude-haiku-5-5",
    retryAfterSeconds: 30,
  });
  expect(await ask("turn-a")).toEqual({ go: true });
});

describe("whose calls the line lets out", () => {
  const askAs = (
    key: string,
    grade: ProviderCallGrade,
    ownerKey: string | null,
    exchangeId: string = crypto.randomUUID(),
  ) =>
    askProviderLine(db, {
      connectionId,
      model,
      key,
      grade,
      ownerKey,
      exchangeId,
    });
  const outs = () =>
    db
      .select({
        connectionId: providerLineOuts.connectionId,
        ownerKey: providerLineOuts.ownerKey,
      })
      .from(providerLineOuts)
      .orderBy(asc(providerLineOuts.outAt));

  test("a row takes its turn's owner key at its first ask, and a later ask writes the key it reads over it, as it does the grade", async () => {
    await provider429();
    expect((await askAs("turn-a", "second", "agent:helper")).go).toBe(false);
    expect(await rowOf("turn-a")).toMatchObject({
      grade: "second",
      ownerKey: "agent:helper",
    });
    expect((await askAs("turn-a", "first", "user:person")).go).toBe(false);
    expect(await rowOf("turn-a")).toMatchObject({
      grade: "first",
      ownerKey: "user:person",
    });
    expect((await askAs("turn-a", "first", null)).go).toBe(false);
    expect((await rowOf("turn-a"))?.ownerKey).toBeNull();
  });

  test("a standing line keeps one row for each second-grade call it lets out, under its owner key; not for a first-grade call, a call that waits, the exchange let out asking again, or a call where no line stands", async () => {
    expect((await askAs("calm", "second", "agent:calm")).go).toBe(true);
    await provider429();
    await waitOver();
    expect((await askAs("person", "first", "user:person")).go).toBe(true);
    expect(await outs()).toEqual([]);
    await headQuiet();
    const exchangeId = crypto.randomUUID();
    expect((await askAs("bg", "second", "agent:helper", exchangeId)).go).toBe(
      true,
    );
    expect((await askAs("bg", "second", "agent:helper", exchangeId)).go).toBe(
      true,
    );
    await provider429(30);
    expect((await askAs("bg-2", "second", "agent:other")).go).toBe(false);
    expect(await outs()).toEqual([{ connectionId, ownerKey: "agent:helper" }]);
  });

  test("a kept row past the minute is gone at the line's next ask; one within it and another line's stay", async () => {
    const keptOut = (line: string, ownerKey: string, secondsAgo: number) =>
      db.insert(providerLineOuts).values({
        connectionId: line,
        model,
        ownerKey,
        outAt: sql`clock_timestamp() - make_interval(secs => ${secondsAgo}::int)`,
      });
    await keptOut(connectionId, "agent:old", 61);
    await keptOut(connectionId, "agent:recent", 30);
    await keptOut("another", "agent:elsewhere", 61);
    await provider429();
    expect(await goes("turn-a")).toBe(false);
    expect(
      (await outs()).map((row) => [row.connectionId, row.ownerKey]),
    ).toEqual([
      ["another", "agent:elsewhere"],
      [connectionId, "agent:recent"],
    ]);
  });
});

describe("a second-grade call stands later by its owner's sends", () => {
  const LATER_S = PROVIDER_LINE_LATER_BY_SENT_MS / 1_000;
  const askAs = (
    key: string,
    grade: ProviderCallGrade,
    ownerKey: string | null,
    exchangeId: string = crypto.randomUUID(),
  ) =>
    askProviderLine(db, {
      connectionId,
      model,
      key,
      grade,
      ownerKey,
      exchangeId,
    });
  const goesAs = async (...asked: Parameters<typeof askAs>) =>
    (await askAs(...asked)).go;
  /** The line let out `count` second-grade calls of `ownerKey` `secondsAgo` ago. */
  const sentBefore = (
    ownerKey: string | null,
    count: number,
    secondsAgo = 10,
  ) =>
    db.insert(providerLineOuts).values(
      Array.from({ length: count }, () => ({
        connectionId,
        model,
        ownerKey,
        outAt: sql`clock_timestamp() - make_interval(secs => ${secondsAgo}::int)`,
      })),
    );
  /** Each row asks once, with its grade and owner, then first waited `seconds` ago. */
  const standing = async (
    rows: [string, ProviderCallGrade, string | null, number][],
  ) => {
    for (const [key, grade, ownerKey, seconds] of rows) {
      expect(await goesAs(key, grade, ownerKey)).toBe(false);
      await waitingFor(key, seconds);
    }
  };

  test("it stands PROVIDER_LINE_LATER_BY_SENT_MS later for each call of its owner let out in the last minute: a call that came less than that after it goes first, one that came more after goes behind", async () => {
    await provider429();
    await sentBefore("agent:busy", 3);
    const busyWaited = 40;
    await standing([
      ["busy", "second", "agent:busy", busyWaited],
      ["came-within", "second", "agent:a", busyWaited - 3 * LATER_S + 1],
      ["came-beyond", "second", "agent:b", busyWaited - 3 * LATER_S - 1],
    ]);
    await waitOver();
    expect(await goesAs("busy", "second", "agent:busy")).toBe(false);
    expect(await goesAs("came-beyond", "second", "agent:b")).toBe(false);
    expect(await goesAs("came-within", "second", "agent:a")).toBe(true);
    await headQuiet();
    expect(await goesAs("came-beyond", "second", "agent:b")).toBe(false);
    expect(await goesAs("busy", "second", "agent:busy")).toBe(true);
    await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
    expect(await goesAs("came-beyond", "second", "agent:b")).toBe(true);
  });

  test("with one owner every row stands later by the same time: the line lets them out in the order they first waited", async () => {
    await provider429();
    await sentBefore("agent:only", 4);
    await standing([
      ["first-came", "second", "agent:only", 30],
      ["then", "second", "agent:only", 20],
      ["last-came", "second", "agent:only", 10],
    ]);
    await waitOver();
    expect(await goesAs("last-came", "second", "agent:only")).toBe(false);
    expect(await goesAs("then", "second", "agent:only")).toBe(false);
    expect(await goesAs("first-came", "second", "agent:only")).toBe(true);
    await headQuiet();
    expect(await goesAs("last-came", "second", "agent:only")).toBe(false);
    expect(await goesAs("then", "second", "agent:only")).toBe(true);
    await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
    expect(await goesAs("last-came", "second", "agent:only")).toBe(true);
  });

  test("first-grade calls go in the order they first waited, however many calls of their owners the line let out, and before every second-grade call", async () => {
    await provider429();
    await sentBefore("user:busy", 5);
    await standing([
      ["busy-person", "first", "user:busy", 20],
      ["quiet-person", "first", "user:quiet", 10],
      ["long-background", "second", "agent:never-sent", 600],
    ]);
    await waitOver();
    expect(await goesAs("long-background", "second", "agent:never-sent")).toBe(
      false,
    );
    expect(await goesAs("quiet-person", "first", "user:quiet")).toBe(false);
    expect(await goesAs("busy-person", "first", "user:busy")).toBe(true);
    await headQuiet();
    expect(await goesAs("long-background", "second", "agent:never-sent")).toBe(
      false,
    );
    expect(await goesAs("quiet-person", "first", "user:quiet")).toBe(true);
    await sinceLastOut(PROVIDER_LINE_SEND_INTERVAL_MS);
    expect(await goesAs("long-background", "second", "agent:never-sent")).toBe(
      true,
    );
  });

  test("asked again, a row keeps the time it first waited, and stands later only by its owner's sends still within the minute", async () => {
    await provider429();
    await sentBefore("agent:busy", 2);
    await standing([
      ["busy", "second", "agent:busy", 30],
      ["other", "second", "agent:other", 15],
    ]);
    const stoodAt = (await rowOf("busy"))?.waitingSince;
    await waitOver();
    expect(await goesAs("busy", "second", "agent:busy")).toBe(false);
    expect((await rowOf("busy"))?.waitingSince).toEqual(stoodAt as Date);
    await db
      .update(providerLineOuts)
      .set({ outAt: sql`clock_timestamp() - interval '61 seconds'` })
      .where(eq(providerLineOuts.ownerKey, "agent:busy"));
    expect(await goesAs("other", "second", "agent:other")).toBe(false);
    expect(await goesAs("busy", "second", "agent:busy")).toBe(true);
    expect((await rowOf("busy"))?.waitingSince).toEqual(stoodAt as Date);
  });

  test("a row of no owner key, as an older image writes, stands where it first waited however many calls of no owner the line let out", async () => {
    await provider429();
    await sentBefore(null, 5);
    await standing([
      ["older-image", "second", null, 30],
      ["newer-image", "second", "agent:new", 20],
    ]);
    await waitOver();
    expect(await goesAs("newer-image", "second", "agent:new")).toBe(false);
    expect(await goesAs("older-image", "second", null)).toBe(true);
  });

  test("an owner that keeps sending still gets its waiting call out: only calls that came within the time its sends put it back go before it", async () => {
    await provider429();
    const sent = 6;
    await sentBefore("agent:busy", sent, 5);
    const stepS = 5;
    const waiting = new Map<string, string>([["busy-waiting", "agent:busy"]]);
    const arrivedAt = new Map<string, number>([["busy-waiting", 0]]);
    const out: string[] = [];
    for (let round = 1; round <= 30 && !out.includes("busy-waiting"); round++) {
      // stepS seconds go by, and the provider's wait runs while calls come.
      await db.update(providerCallLine).set({
        waitingSince: sql`${providerCallLine.waitingSince} - make_interval(secs => ${stepS}::int)`,
      });
      await db.update(providerLineOuts).set({
        outAt: sql`${providerLineOuts.outAt} - make_interval(secs => ${stepS}::int)`,
      });
      await db.update(providerThrottles).set({
        throttledUntil: sql`clock_timestamp() + interval '1 minute'`,
      });
      for (const [key, ownerKey] of [
        [`busy-${round}`, "agent:busy"],
        [`other-${round}`, `agent:other-${round}`],
      ] as const) {
        waiting.set(key, ownerKey);
        arrivedAt.set(key, round * stepS);
      }
      for (const [key, ownerKey] of waiting) {
        expect(await goesAs(key, "second", ownerKey)).toBe(false);
      }
      // The wait is over and the next send is due: the head goes.
      await db.update(providerThrottles).set({
        throttledUntil: sql`clock_timestamp() - interval '1 second'`,
        probeOutAt: sql`clock_timestamp() - interval '1 minute'`,
        lastOutAt: sql`clock_timestamp() - interval '1 minute'`,
      });
      for (const [key, ownerKey] of waiting) {
        const exchangeId = crypto.randomUUID();
        if (await goesAs(key, "second", ownerKey, exchangeId)) {
          out.push(key);
          waiting.delete(key);
          await providerCallAnswered(db, exchangeId);
          break;
        }
      }
      expect(out).toHaveLength(round);
    }
    const before = out.slice(0, out.indexOf("busy-waiting"));
    expect(out).toContain("busy-waiting");
    expect(before.length).toBeGreaterThan(0);
    for (const key of before) {
      expect(key).toStartWith("other-");
      expect(arrivedAt.get(key)).toBeLessThanOrEqual(sent * LATER_S);
    }
  }, 30_000);

  test("sends of the same owner on another connection or another model do not put its row back on this line: it goes in the order it came", async () => {
    await provider429();
    const sentElsewhere = (line: { connectionId: string; model: string }) =>
      db.insert(providerLineOuts).values(
        Array.from({ length: 2 }, () => ({
          ...line,
          ownerKey: "agent:busy",
          outAt: sql`clock_timestamp() - interval '10 seconds'`,
        })),
      );
    await sentElsewhere({ connectionId: "another", model });
    await sentElsewhere({ connectionId, model: "another-model" });
    // Counted here, those four sends would put busy behind a row that came
    // 1 s after it.
    await standing([
      ["busy", "second", "agent:busy", 30],
      ["came-after", "second", "agent:other", 29],
    ]);
    await waitOver();
    expect(await goesAs("came-after", "second", "agent:other")).toBe(false);
    expect(await goesAs("busy", "second", "agent:busy")).toBe(true);
  });
});
