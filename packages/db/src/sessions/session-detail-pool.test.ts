import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { PGlite } from "@electric-sql/pglite";
import type { SeatSettings, SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { recordedExecutionSeats } from "./execution-seats.ts";
import type { LineRead } from "./line-waits.ts";

const POOL_MAX = 2;
const CONNECT_MS = 500;

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

const SEATS: SeatSettings = {
  slotLimit: 2,
  ownerSharePercent: 50,
  slotHoldSec: 0,
  longTurnSec: 60,
};

/** What pg-pool needs of a client to hand it out and take it back. */
class Permit extends EventEmitter {
  _queryable = true;
  _ending = false;
  connect(done: (error?: Error) => void) {
    queueMicrotask(() => done());
  }
  end(done?: () => void) {
    this._ending = true;
    done?.();
    return Promise.resolve();
  }
}

/**
 * One PGlite behind pg-pool's own checkout line, as the api's pool hands
 * out connections: a statement outside a transaction takes a connection for
 * itself, a transaction takes one for all its statements. PGlite has one
 * session, so a transaction here is not a real one.
 */
function pooled(real: PGlite) {
  const permits = new Pool({
    Client: Permit as never,
    max: POOL_MAX,
    connectionTimeoutMillis: CONNECT_MS,
  });
  let held = 0;
  let peak = 0;
  const holding = async <T>(run: () => Promise<T>): Promise<T> => {
    const permit = await permits.connect();
    held += 1;
    peak = Math.max(peak, held);
    try {
      return await run();
    } finally {
      held -= 1;
      permit.release();
    }
  };
  const client = {
    query: (...args: unknown[]) =>
      holding(() =>
        (real.query as (...a: unknown[]) => Promise<unknown>)(...args),
      ),
    transaction: (run: (tx: PGlite) => Promise<unknown>) =>
      holding(() => run(real)),
  };
  return {
    db: drizzle(client as unknown as PGlite, { schema }) as unknown as Database,
    permits,
    /** The most connections held at once since the last call. */
    peak: () => {
      const seen = peak;
      peak = held;
      return seen;
    },
  };
}

/**
 * The line's rules as the api wires them: the slot count read through the
 * same pool at each call, a failed read falling back to the default.
 */
function apiLine(db: Database) {
  let fallbacks = 0;
  const line = async (): Promise<LineRead> => {
    try {
      await recordedExecutionSeats(db);
    } catch {
      fallbacks += 1;
    }
    return { budget: ANY_SPEND, seats: SEATS };
  };
  return { line, fallbacks: () => fallbacks };
}

let real: PGlite;
let pool: ReturnType<typeof pooled>;

beforeEach(async () => {
  real = await migratedPGlite();
  pool = pooled(real);
});

afterEach(async () => {
  await pool.permits.end();
  await real.close();
});

async function waitingSessions(count: number) {
  const seed = drizzle(real, { schema }) as unknown as Database;
  const made = [];
  for (let i = 0; i < count; i++) {
    made.push(await newPartitionedSession(seed, "pool"));
  }
  // The detail refuses read committed; PGlite's one session stands in for
  // the snapshot its transaction would take.
  await real.exec("SET default_transaction_isolation TO 'repeatable read'");
  return made;
}

describe("the session reader over a pool of two", () => {
  test("three session details at once all answer, none waiting out the connect timeout", async () => {
    const sessions = await waitingSessions(3);
    const { line, fallbacks } = apiLine(pool.db);
    const reader = createPostgresSessionReader(pool.db, { line });

    const started = performance.now();
    const settled = await Promise.allSettled(
      sessions.map((s) => reader.getSession(s.ownerId, s.sessionId)),
    );
    const ms = performance.now() - started;

    const refused = settled.flatMap((s) =>
      s.status === "rejected" ? [String((s.reason as Error).message)] : [],
    );
    expect(refused).toEqual([]);
    expect(
      settled.filter((s) => s.status === "fulfilled" && s.value !== null),
    ).toHaveLength(3);
    expect(fallbacks()).toBe(0);
    expect(ms).toBeLessThan(CONNECT_MS);
  });

  test("one session detail holds no more than one connection at a time", async () => {
    const [session] = await waitingSessions(1);
    if (!session) throw new Error("no session");
    const { line } = apiLine(pool.db);
    const reader = createPostgresSessionReader(pool.db, { line });
    pool.peak();

    const detail = await reader.getSession(session.ownerId, session.sessionId);

    expect(detail?.wait_reason).toBe("waiting_for_slot");
    expect(pool.peak()).toBe(1);
  });

  test("one session list holds no more than one connection at a time", async () => {
    const [session] = await waitingSessions(1);
    if (!session) throw new Error("no session");
    const { line } = apiLine(pool.db);
    const reader = createPostgresSessionReader(pool.db, { line });
    pool.peak();

    const page = await reader.listSessions(
      session.ownerId,
      { limit: 50 },
      { userId: null, apiKeyId: null, agentIds: [] },
    );

    expect(page.items.map((item) => item.id)).toEqual([session.sessionId]);
    expect(pool.peak()).toBe(1);
  });
});
