import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { UsageSummaryFilter } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases } from "../schema.ts";
import { migrationsThrough } from "../testing/migrations-through.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { fillCacheHourWrites } from "./cache-hour-writes.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const day = "2026-10-20T09:00:00.000Z";
const period = {
  since: new Date("2026-10-20T00:00:00.000Z"),
  until: new Date("2026-10-21T00:00:00.000Z"),
};
const installation: UsageSummaryFilter = { kind: "installation" };

// Sessions, releases and calls stand alone here: no foreign keys, and of the
// triggers only the provider_usage one that sums calls into their pairs.
async function rollupOnly(client: PGlite) {
  await client.exec(`SET session_replication_role = replica;
    ALTER TABLE provider_usage ENABLE ALWAYS TRIGGER provider_usage_count_tokens;`);
}

function fixtures(client: PGlite, db: Database) {
  async function release() {
    const agentId = randomUUID();
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId: randomUUID(),
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
    });
    return { agentId, releaseId };
  }

  async function session(c: {
    ownerId: string;
    userId: string;
    releaseId: string;
  }) {
    const sessionId = randomUUID();
    // By column name: drizzle would name columns a DB migrated to an older
    // point does not have yet.
    await client.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, repository_id,
         checkpoint_revision, agent_release_id, created_by_user_id, created_at)
       VALUES ($1, $2, 'https://github.com/acme/app.git', $3, 'app', 1, $4, $5, $6)`,
      [
        sessionId,
        c.ownerId,
        `session/${sessionId}`,
        c.releaseId,
        c.userId,
        day,
      ],
    );
    const executionId = `exec-${randomUUID()}`;
    await client.query(
      `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
       VALUES ($1, $2, 'local_docker', 1, 'running', 'running')`,
      [executionId, sessionId],
    );
    const attemptId = `att-${randomUUID()}`;
    await client.query(
      `INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
       VALUES ($1, $2, $3, 1, 1, 1, 'exited', now())`,
      [attemptId, sessionId, executionId],
    );
    return { sessionId, attemptId };
  }

  // One metered call; the provider_usage trigger adds it to its pair.
  async function call(
    at: { sessionId: string; attemptId: string },
    model: string,
    cacheWrite: number | string,
    oneHour: number | string,
  ) {
    await client.query(
      `INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model, input_tokens, output_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, cache_read_input_tokens, estimated, cost_usd, priced_by)
       VALUES ($1, $2, $3, $4, 1, 2, $5, $6, 3, false, 0.01, 'table')`,
      [randomUUID(), at.sessionId, at.attemptId, model, cacheWrite, oneHour],
    );
  }

  async function storedHour(sessionId: string, model: string) {
    const result = await client.query<{ hour: string | null }>(
      `SELECT cache_creation_1h_input_tokens::text AS hour
       FROM session_model_usage WHERE session_id = $1 AND model = $2`,
      [sessionId, model],
    );
    const hour = result.rows[0]?.hour;
    return hour === null || hour === undefined ? hour : Number(hour);
  }

  // A pair as one from before the column holds it.
  async function forgetHour(sessionId: string) {
    await client.query(
      `UPDATE session_model_usage SET cache_creation_1h_input_tokens = NULL WHERE session_id = $1`,
      [sessionId],
    );
  }

  return { release, session, call, storedHour, forgetHour };
}

describe("1-hour cache writes on the usage breakdown", () => {
  let client: PGlite;
  let db: Database;
  let seed: ReturnType<typeof fixtures>;
  const reader = () => createPostgresUsageReader(db);
  const breakdown = (
    by: "agent" | "model",
    filter: UsageSummaryFilter = installation,
  ) => reader().usageBreakdown(filter, period, by);

  beforeAll(async () => {
    client = await migratedPGlite();
    await rollupOnly(client);
    db = drizzle(client, { schema }) as unknown as Database;
    seed = fixtures(client, db);
  });

  afterAll(async () => {
    await client.close();
  });

  test("1-hour writes are a part of the cache writes: 1 hour ≤ cache writes, 5 minutes = cache writes − 1 hour", async () => {
    const owner = randomUUID();
    const { agentId, releaseId } = await seed.release();
    const userId = randomUUID();
    const at = await seed.session({ ownerId: owner, userId, releaseId });
    const model = `split-${randomUUID()}`;
    await seed.call(at, model, 100, 30);
    await seed.call(at, model, 50, 50);
    await seed.call(at, model, 20, 0);

    expect(await seed.storedHour(at.sessionId, model)).toBe(80);
    const filter: UsageSummaryFilter = {
      kind: "user",
      ownerId: owner,
      userId,
    };
    for (const by of ["agent", "model"] as const) {
      const read = await breakdown(by, filter);
      const row = read.rows.find(
        (r) => r.key === (by === "agent" ? agentId : model),
      );
      for (const figures of [row, read.totals]) {
        expect(figures?.cacheCreationInputTokens).toBe(170);
        expect(figures?.cacheCreation1hInputTokens).toBe(80);
        // The 5-minute writes, what is left of the cache writes.
        expect(
          (figures?.cacheCreationInputTokens ?? 0) -
            (figures?.cacheCreation1hInputTokens ?? 0),
        ).toBe(90);
        // The four columns stay what the calls sum to; the 1-hour part adds
        // nothing to them.
        expect(
          (figures?.inputTokens ?? 0) +
            (figures?.outputTokens ?? 0) +
            (figures?.cacheReadInputTokens ?? 0) +
            (figures?.cacheCreationInputTokens ?? 0),
        ).toBe(3 * (1 + 2 + 3) + 170);
      }
    }
  });

  test("a pair the start pass has not filled reads the same before and after it, and a second pass changes nothing", async () => {
    const owner = randomUUID();
    const { releaseId } = await seed.release();
    const userId = randomUUID();
    const at = await seed.session({ ownerId: owner, userId, releaseId });
    const model = `old-${randomUUID()}`;
    await seed.call(at, model, 40, 10);
    await seed.call(at, model, 60, 25);
    await seed.forgetHour(at.sessionId);
    // A call on a pair still unfilled keeps it unfilled.
    await seed.call(at, model, 20, 5);
    expect(await seed.storedHour(at.sessionId, model)).toBeNull();

    const filter: UsageSummaryFilter = {
      kind: "user",
      ownerId: owner,
      userId,
    };
    const before = {
      agent: await breakdown("agent", filter),
      model: await breakdown("model", filter),
      all: await breakdown("model"),
    };
    expect(before.model.totals.cacheCreation1hInputTokens).toBe(40);

    expect(await fillCacheHourWrites(db)).toBeGreaterThanOrEqual(1);
    expect(await seed.storedHour(at.sessionId, model)).toBe(40);
    const after = {
      agent: await breakdown("agent", filter),
      model: await breakdown("model", filter),
      all: await breakdown("model"),
    };
    expect(after).toEqual(before);

    expect(await fillCacheHourWrites(db)).toBe(0);
    expect(await seed.storedHour(at.sessionId, model)).toBe(40);
    expect({
      agent: await breakdown("agent", filter),
      model: await breakdown("model", filter),
      all: await breakdown("model"),
    }).toEqual(before);

    // A call after the pass adds to the filled pair.
    await seed.call(at, model, 7, 7);
    expect(await seed.storedHour(at.sessionId, model)).toBe(47);
  });

  test("another owner's or person's 1-hour writes stay out of a person's breakdown, filled or not", async () => {
    const owner = randomUUID();
    const elsewhere = randomUUID();
    const here = await seed.release();
    const there = await seed.release();
    const me = randomUUID();
    const other = randomUUID();
    const model = `bound-${randomUUID()}`;
    const mine = await seed.session({
      ownerId: owner,
      userId: me,
      releaseId: here.releaseId,
    });
    const theirs = await seed.session({
      ownerId: owner,
      userId: other,
      releaseId: here.releaseId,
    });
    const mineElsewhere = await seed.session({
      ownerId: elsewhere,
      userId: me,
      releaseId: there.releaseId,
    });
    await seed.call(mine, model, 10, 7);
    await seed.call(theirs, model, 200, 100);
    await seed.call(mineElsewhere, model, 2000, 1000);
    await seed.forgetHour(theirs.sessionId);
    await seed.forgetHour(mineElsewhere.sessionId);

    const filter: UsageSummaryFilter = {
      kind: "user",
      ownerId: owner,
      userId: me,
    };
    const read = async () => ({
      agent: (await breakdown("agent", filter)).totals,
      model: (await breakdown("model", filter)).totals,
    });
    for (const totals of Object.values(await read())) {
      expect(totals.cacheCreation1hInputTokens).toBe(7);
    }
    await fillCacheHourWrites(db);
    for (const totals of Object.values(await read())) {
      expect(totals.cacheCreation1hInputTokens).toBe(7);
    }
    const all = await breakdown("model");
    expect(
      all.rows.find((r) => r.key === model)?.cacheCreation1hInputTokens,
    ).toBe(1107);
  });

  test("fills batch after batch and stops at a short one", async () => {
    const owner = randomUUID();
    const { agentId, releaseId } = await seed.release();
    const userId = randomUUID();
    const at = await seed.session({ ownerId: owner, userId, releaseId });
    // Pairs without calls, as many as a batch and one more.
    await client.query(
      `INSERT INTO session_model_usage (session_id, model, session_created_at, agent_id,
         input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cost_usd)
       SELECT $1, 'bulk-' || n, $2, $3, 0, 0, 0, 0, 0 FROM generate_series(1, 501) AS n`,
      [at.sessionId, day, agentId],
    );
    expect(await fillCacheHourWrites(db)).toBe(501);
    expect(await fillCacheHourWrites(db)).toBe(0);
    const left = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM session_model_usage
       WHERE session_id = $1 AND cache_creation_1h_input_tokens IS DISTINCT FROM 0`,
      [at.sessionId],
    );
    expect(left.rows[0]?.n).toBe(0);
  });

  // bigint's own maximum, as the proxy could record it from a bad provider
  // answer; the pair and the read stop at the largest safe integer instead.
  const BIGINT_MAX = "9223372036854775807";
  const SAFE_MAX = Number.MAX_SAFE_INTEGER;

  async function capSession() {
    const { releaseId } = await seed.release();
    return seed.session({
      ownerId: randomUUID(),
      userId: randomUUID(),
      releaseId,
    });
  }

  test("a pair's first call stops its 1-hour writes at the largest safe integer", async () => {
    const at = await capSession();
    const model = `cap-${randomUUID()}`;
    await seed.call(at, model, BIGINT_MAX, BIGINT_MAX);
    expect(await seed.storedHour(at.sessionId, model)).toBe(SAFE_MAX);
  });

  test("a call added to a pair stops its 1-hour writes at the largest safe integer, and two huge calls do not fail the insert", async () => {
    const at = await capSession();
    const small = `cap-${randomUUID()}`;
    await seed.call(at, small, 5, 5);
    await seed.call(at, small, BIGINT_MAX, BIGINT_MAX);
    expect(await seed.storedHour(at.sessionId, small)).toBe(SAFE_MAX);
    const huge = `cap-${randomUUID()}`;
    await seed.call(at, huge, BIGINT_MAX, BIGINT_MAX);
    await seed.call(at, huge, BIGINT_MAX, BIGINT_MAX);
    expect(await seed.storedHour(at.sessionId, huge)).toBe(SAFE_MAX);
  });

  test("a pair not yet filled reads and fills its calls' 1-hour sum stopped at the largest safe integer", async () => {
    const owner = randomUUID();
    const userId = randomUUID();
    const { releaseId } = await seed.release();
    const at = await seed.session({ ownerId: owner, userId, releaseId });
    const model = `cap-${randomUUID()}`;
    await seed.call(at, model, BIGINT_MAX, BIGINT_MAX);
    await seed.call(at, model, BIGINT_MAX, BIGINT_MAX);
    await seed.forgetHour(at.sessionId);
    const filter: UsageSummaryFilter = { kind: "user", ownerId: owner, userId };
    expect(
      (await breakdown("model", filter)).totals.cacheCreation1hInputTokens,
    ).toBe(SAFE_MAX);
    expect(await fillCacheHourWrites(db)).toBeGreaterThanOrEqual(1);
    expect(await seed.storedHour(at.sessionId, model)).toBe(SAFE_MAX);
  });
});

// The migration run over pairs written before it: they read null, and the
// replaced trigger sums the 1-hour writes of new pairs. Found by name so a
// renumbering restack does not break it.
describe("session_model_usage 1-hour cache migration", () => {
  let client: PGlite;
  let before: string | undefined;
  let through: string | undefined;

  afterAll(async () => {
    await client.close();
    for (const folder of [before, through]) {
      if (folder) rmSync(folder, { recursive: true, force: true });
    }
  });

  test("leaves pairs from before it null for the start pass and counts the 1-hour writes of new calls", async () => {
    const tag = readJournal(MIGRATIONS_FOLDER).find((entry) =>
      entry.tag.endsWith("_session_model_usage_cache_1h"),
    )?.tag;
    if (!tag) throw new Error("1-hour cache migration not found");
    client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    before = migrationsThrough(tag, { exclusive: true });
    await migrate(db, { migrationsFolder: before });
    await rollupOnly(client);
    // The seed inserts through today's schema, which names these later columns.
    await client.exec(
      "ALTER TABLE sessions ADD COLUMN task_closed_at timestamptz, ADD COLUMN closed_unfinished boolean",
    );
    const seed = fixtures(client, db);
    const owner = randomUUID();
    const { releaseId } = await seed.release();
    const userId = randomUUID();
    const at = await seed.session({ ownerId: owner, userId, releaseId });
    await seed.call(at, "old", 30, 12);

    through = migrationsThrough(tag);
    await migrate(db, { migrationsFolder: through });
    expect(await seed.storedHour(at.sessionId, "old")).toBeNull();
    await seed.call(at, "new", 30, 12);
    await seed.call(at, "new", 5, 1);
    expect(await seed.storedHour(at.sessionId, "new")).toBe(13);

    expect(await fillCacheHourWrites(db)).toBe(1);
    expect(await seed.storedHour(at.sessionId, "old")).toBe(12);
  });
});
