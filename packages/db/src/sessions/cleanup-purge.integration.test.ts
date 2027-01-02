import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SESSION_PURGE_ROWS_PER_STATEMENT } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import {
  createPostgresSessionPurge,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { hidingWorld } from "../testing/hiding.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { PURGE_INACTIVE_SESSION } from "./cleanup-purge.ts";

// On PostgreSQL where the run has one, with a pool of connections so two
// runs meet; else on PGlite, where the same statements run one at a time.
describe("the purge of a session on a database of many connections", () => {
  let db: Database;
  let close: () => Promise<void>;
  /** Its owners hear of every session. */
  let workspaceId: string;

  beforeAll(async () => {
    if (testDatabaseUrl()) {
      const database = await createTempDatabase({ prefix: "session_purge_it" });
      const pool = new Pool({ connectionString: database.url, max: 6 });
      db = drizzle(pool, { schema }) as unknown as Database;
      close = async () => {
        await pool.end();
        await database.drop();
      };
    } else {
      const client = await migratedPGlite();
      db = drizzlePGlite(client, { schema }) as unknown as Database;
      close = () => client.close();
    }
    ({ workspaceId } = await hidingWorld(db));
  }, 60_000);

  afterAll(async () => {
    await close();
  }, 60_000);

  const count = async (query: ReturnType<typeof sql>) =>
    Number(rowsOf<{ n: number }>(await db.execute(query))[0]?.n ?? 0);

  /** A session closed long ago and deleted, its restore days out. */
  async function deletedSession(): Promise<{
    sessionId: string;
    attemptId: string;
  }> {
    const { sessionId } = await newPartitionedSession(
      db,
      `purge-it-${randomUUID()}`,
    );
    const executionId = `exec-${randomUUID()}`;
    const attemptId = `att-${randomUUID()}`;
    await db.execute(sql`
      INSERT INTO executions (id, session_id, backend, generation,
        desired_state, observed_state)
      VALUES (${executionId}, ${sessionId}::uuid, 'local-docker', 1,
        'terminated', 'gone')`);
    await db.execute(sql`
      INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
        execution_generation, auth_revision, state, lease_expires_at,
        ended_at)
      VALUES (${attemptId}, ${sessionId}::uuid, ${executionId}, 1, 1, 0,
        'exited', now() - interval '44 days', now() - interval '44 days')`);
    await db.execute(sql`
      UPDATE sessions SET workspace_id = ${workspaceId}::uuid,
        admission_state = 'closed', status = 'stopped',
        created_at = now() - interval '45 days',
        last_turn_at = now() - interval '44 days'
      WHERE id = ${sessionId}::uuid`);
    await db.execute(sql`
      UPDATE turns SET status = 'completed', attempt_id = ${attemptId},
        started_at = now() - interval '44 days',
        ended_at = now() - interval '44 days'
      WHERE session_id = ${sessionId}::uuid`);
    await db.execute(sql`
      DELETE FROM unassigned_sessions
      WHERE session_id = ${sessionId}::uuid`);
    await db.execute(sql`
      INSERT INTO session_cleanups (session_id, state, notice_id,
        period_days, last_used_at, notified_at, slack_notice,
        notice_settled_at, delete_after, deleted_at, purge_after)
      VALUES (${sessionId}::uuid, 'deleted', gen_random_uuid(), 30,
        now() - interval '44 days', now() - interval '14 days', 'no_thread',
        now() - interval '14 days', now() - interval '7 days',
        now() - interval '7 days', now() - interval '1 second')`);
    return { sessionId, attemptId };
  }

  const events = (sessionId: string, rows: number) =>
    db.execute(sql`
      INSERT INTO events (session_id, type, payload)
      SELECT ${sessionId}::uuid, 'assistant', '{}'::jsonb
      FROM generate_series(1, ${rows}::int)`);

  const eventsOf = (sessionId: string) =>
    count(sql`
      SELECT count(*)::int AS n FROM events
      WHERE session_id = ${sessionId}::uuid`);

  test("two runs on two connections claim a session once, and it ends with one receipt", async () => {
    const { sessionId } = await deletedSession();
    const runs = await Promise.all(
      [1, 2].map(async () => {
        const purge = createPostgresSessionPurge(db, "disabled");
        const { claimed } = await purge.claim();
        const ended: boolean[] = [];
        for (const claim of claimed.filter((c) => c.sessionId === sessionId)) {
          const rows = await purge.rows(claim.sessionId);
          ended.push(
            await purge.finish(claim, {
              rows,
              objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
            }),
          );
        }
        return ended;
      }),
    );
    expect(runs.flat()).toEqual([true]);
    expect(
      await count(sql`
        SELECT count(*)::int AS n FROM receipts
        WHERE operation = ${PURGE_INACTIVE_SESSION}
          AND target_ref ->> 'session_id' = ${sessionId}`),
    ).toBe(1);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT state FROM session_cleanups
          WHERE session_id = ${sessionId}::uuid`),
      ),
    ).toEqual([{ state: "purged" }]);
  });

  test("events go five thousand a statement, and the totals their triggers keep stay", async () => {
    const { sessionId, attemptId } = await deletedSession();
    const other = await deletedSession();
    await db.execute(sql`
      UPDATE session_cleanups SET purge_after = now() + interval '1 day'
      WHERE session_id = ${other.sessionId}::uuid`);
    const own = 2 * SESSION_PURGE_ROWS_PER_STATEMENT + 1;
    const others = 20 * SESSION_PURGE_ROWS_PER_STATEMENT;
    await events(sessionId, own);
    await events(other.sessionId, others);
    await db.execute(sql`ANALYZE events`);

    const recorded = await createPostgresWorkerUnitOfWork(
      db,
    ).recordProviderUsageAtomic({
      exchangeId: randomUUID(),
      sessionId,
      attemptId,
      usage: {
        model: "claude-sonnet-5",
        inputTokens: 100,
        outputTokens: 20,
        cacheCreationInputTokens: 3,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 7,
        speed: "standard",
        inferenceGeo: "global",
        webSearchRequests: 0,
        webFetchRequests: 0,
        codeExecutionRequests: 0,
        estimated: false,
      },
      priceFor: () => ({ costUsd: 0.75, pricedBy: "table" }),
    });
    expect(recorded.outcome).toBe("recorded");
    await db.execute(sql`
      INSERT INTO tool_calls (use_event_id, ord, session_id, attempt_key,
        tool_use_id, name, at, created_at, outcome)
      SELECT coalesce(max(use_event_id), 0) + 1, 0, ${sessionId}::uuid,
        ${attemptId}, ${`toolu_${randomUUID()}`}, 'Bash', now(), now(), 'ok'
      FROM tool_calls`);
    const totals = async () => ({
      provider: rowsOf(
        await db.execute(sql`
          SELECT to_jsonb(t) AS row FROM provider_usage_totals t
          ORDER BY to_jsonb(t)::text`),
      ),
      tools: rowsOf(
        await db.execute(sql`
          SELECT name, outcome, calls FROM tool_call_outcomes
          ORDER BY name, outcome`),
      ),
      session: rowsOf(
        await db.execute(sql`
          SELECT cost_usd::text, provider_tokens::text FROM sessions
          WHERE id = ${sessionId}::uuid`),
      ),
    });
    const before = await totals();
    expect(before.session).toEqual([
      { cost_usd: "0.750000", provider_tokens: "130" },
    ]);

    // The plan of one statement's pick, printed for the pull request to
    // quote. Not asserted: which plan is cheapest is the planner's to say.
    const plan = rowsOf<Record<string, string>>(
      await db.execute(sql`
        EXPLAIN SELECT e.id FROM events e
        WHERE e.session_id = ${sessionId}::uuid
        LIMIT ${SESSION_PURGE_ROWS_PER_STATEMENT}`),
    )
      .map((row) => Object.values(row)[0])
      .join("\n");
    console.info(`purge events pick plan:\n${plan}`);

    const purge = createPostgresSessionPurge(db, "disabled");
    const claim = (await purge.claim()).claimed.find(
      (c) => c.sessionId === sessionId,
    );
    if (!claim) throw new Error("not claimed");
    const rows = await purge.rows(sessionId);
    expect(rows.events).toBe(own);
    expect(await eventsOf(sessionId)).toBe(0);
    expect(await eventsOf(other.sessionId)).toBe(others);
    expect(
      await purge.finish(claim, {
        rows,
        objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
      }),
    ).toBe(true);
    expect(await totals()).toEqual(before);
  }, 120_000);
});
