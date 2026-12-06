import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { providerThrottles } from "../schema.ts";
import {
  readProviderThrottles,
  recordProviderThrottle,
} from "./provider-throttles.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

test("a 429 for a call nobody knows keeps nothing", async () => {
  for (const call of [
    { sessionId: crypto.randomUUID() },
    { conversationCallId: crypto.randomUUID() },
  ]) {
    expect(
      await recordProviderThrottle(db, {
        call,
        model: "claude-sonnet-5-5",
        retryAfterSeconds: 7,
      }),
    ).toBe("unknown_call");
  }
  expect(await db.select().from(providerThrottles)).toEqual([]);
});

test("the metrics read a wait still running as throttled and one run out as not, with the count kept", async () => {
  await db.insert(providerThrottles).values([
    {
      connectionId: "anthropic-main",
      model: "claude-sonnet-5-5",
      throttledUntil: sql`clock_timestamp() + interval '1 minute'`,
      lastThrottledAt: sql`clock_timestamp()`,
      throttledCount: 4,
      firstThrottledAt: sql`clock_timestamp() - interval '1 hour'`,
    },
    {
      connectionId: "anthropic-main",
      model: "claude-haiku-5-5",
      throttledUntil: sql`clock_timestamp() - interval '1 second'`,
      lastThrottledAt: sql`clock_timestamp() - interval '8 seconds'`,
      throttledCount: 1,
      firstThrottledAt: sql`clock_timestamp() - interval '8 seconds'`,
    },
  ]);
  const rows = await readProviderThrottles(db);
  expect(
    rows
      .map(({ model, throttled, count }) => ({ model, throttled, count }))
      .sort((a, b) => a.model.localeCompare(b.model)),
  ).toEqual([
    { model: "claude-haiku-5-5", throttled: false, count: 1 },
    { model: "claude-sonnet-5-5", throttled: true, count: 4 },
  ]);
  expect(rows.every((row) => row.firstAt instanceof Date)).toBe(true);
});
