import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  PROVIDER_LINE_HEAD_QUIET_MS,
  PROVIDER_REQUEST_BYTES_A_TOKEN,
  type ProviderCallGrade,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { providerCallLine, providerThrottles } from "../schema.ts";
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

/** The provider's wait ran out a second ago. */
const waitOver = () =>
  db.update(providerThrottles).set({
    throttledUntil: sql`clock_timestamp() - interval '1 second'`,
  });

/** The head let out to try the provider has been out past its quiet time. */
const headQuiet = () =>
  db.update(providerThrottles).set({
    probeOutAt: sql`${providerThrottles.probeOutAt} - ${PROVIDER_LINE_HEAD_QUIET_MS + 1_000}::int * interval '1 millisecond'`,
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
  expect(await goes("background", "second")).toBe(true);
});

test("after a 429 the grade goes again from its head", async () => {
  await provider429();
  await waitOver();
  expect(await goes("warm-up")).toBe(true);
  await headQuiet();
  // The line flows: both go, in order, with no wait between them.
  const headExchange = crypto.randomUUID();
  expect(await goes("large-head", "first", headExchange)).toBe(true);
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
