import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RoutineSchedule, RoutineTimeZone } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { createPostgresRoutineProposalStarts } from "./routine-proposal-starts.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// Two people may press one draft's [Start] at the same moment, and the expiry
// pass may reach it while a press runs: the proposal's row lock lets one of
// them move it. It takes connections of their own to show.
integration("a routine draft's [Start] and its expiry on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const installationId = randomUUID();
  const userId = randomUUID();
  const TEAM = "T0ROUTINE";
  const CHANNEL = "C0ROUTINE";
  const DRAFT = {
    name: "Nightly report",
    instructions: "Sum up the day's failed builds.",
    schedule: { kind: "daily", time: "09:00" },
    timeZone: "Asia/Seoul",
    runTokenMax: 50_000,
  };

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "routine_start_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=20000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, 'notes', 'notes', 'active')",
      ),
      [agentId, workspaceId, await fixtureTeamSql(pool, workspaceId)],
    );
    await pool.query(
      "INSERT INTO users (id, email, display_name, locale) VALUES ($1, 'ada@example.com', 'Ada', 'en')",
      [userId],
    );
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0ROUTINE', $3)",
      [installationId, workspaceId, TEAM],
    );
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const starts = () => createPostgresRoutineProposalStarts(db);

  /** An open proposal, expiring `expiresIn` from now; its turn is not read. */
  async function proposal(expiresIn = "1 hour") {
    const id = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO routine_proposals (id, workspace_id, agent_id, conversation_id, topic_id, turn_id, installation_id, channel_id, draft, state, opened_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'open', now() - interval '1 minute', now() + $10::interval)`,
        [
          id,
          workspaceId,
          agentId,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          installationId,
          CHANNEL,
          JSON.stringify(DRAFT),
          expiresIn,
        ],
      );
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }
    return id;
  }

  const start = (proposalId: string) =>
    starts().start({
      workspaceId,
      proposalId,
      createdByUserId: userId,
      schedule: DRAFT.schedule as RoutineSchedule,
      timeZone: DRAFT.timeZone as RoutineTimeZone,
      nextRunAt: Date.parse("2026-12-18T00:00:00.000Z"),
      audit: { principal: { ownerId: workspaceId }, receiptId: randomUUID() },
    });

  const routinesOf = async (proposalId: string) =>
    Number(
      rowsOf<{ n: number }>(
        await db.execute(sql`
          SELECT count(*)::int AS n FROM receipts
          WHERE result ->> 'routine_proposal_id' = ${proposalId}`),
      )[0]?.n,
    );

  const stateOf = async (proposalId: string) =>
    rowsOf<{ state: string }>(
      await db.execute(sql`
        SELECT state FROM routine_proposals WHERE id = ${proposalId}::uuid`),
    )[0]?.state;

  /** Waits until `count` sessions of this database wait on a lock. */
  async function waitBlocked(count: number) {
    let waiting = 0;
    for (const until = Date.now() + 15_000; Date.now() < until; ) {
      waiting =
        rowsOf<{ waiting: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`),
        )[0]?.waiting ?? 0;
      if (waiting >= count) return waiting;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return waiting;
  }

  test("two presses held on the proposal's row make one routine: one starts it, the other finds it started", async () => {
    const id = await proposal();
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(
        "SELECT 1 FROM routine_proposals WHERE id = $1 FOR UPDATE",
        [id],
      );
      const both = [start(id), start(id)];
      // Both read the proposal behind the lock, neither ahead of it.
      expect(await waitBlocked(2)).toBe(2);
      await holder.query("COMMIT");
      expect((await Promise.all(both)).sort()).toEqual([
        "already_started",
        "started",
      ]);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
    expect(await routinesOf(id)).toBe(1);
    expect(await stateOf(id)).toBe("started");
  }, 60_000);

  test("left to race with nothing held, each of ten proposals still ends with one routine", async () => {
    for (let round = 0; round < 10; round += 1) {
      const id = await proposal();
      expect((await Promise.all([start(id), start(id)])).sort()).toEqual([
        "already_started",
        "started",
      ]);
      expect(await routinesOf(id)).toBe(1);
    }
  }, 60_000);

  test("a press that read the proposal open keeps it from the expiry pass that comes due meanwhile: the press wins", async () => {
    const id = await proposal("3 seconds");
    const holder = await pool.connect();
    try {
      // Holds the press between its read of the proposal and its routine.
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE routines IN ACCESS EXCLUSIVE MODE");
      const pressed = start(id);
      expect(await waitBlocked(1)).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 3_200));
      const pass = await starts().expireDue({ limit: 10, dryRun: false });
      expect(pass.expired.map((p) => p.proposalId)).not.toContain(id);
      await holder.query("COMMIT");
      expect(await pressed).toBe("started");
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
    expect(await routinesOf(id)).toBe(1);
    expect(await stateOf(id)).toBe("started");
  }, 60_000);

  test("a pass that closed the proposal first leaves the press nothing to start; closed once, no routine", async () => {
    const id = await proposal("1 second");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const [pass, pressed] = await Promise.all([
      starts().expireDue({ limit: 10, dryRun: false }),
      start(id),
    ]);
    expect(pressed).toBe("expired");
    // One of the two closed it: the pass reports it only if it did.
    expect(
      pass.expired.filter((p) => p.proposalId === id).length,
    ).toBeLessThanOrEqual(1);
    expect(await stateOf(id)).toBe("expired");
    expect(await routinesOf(id)).toBe(0);
  }, 60_000);
});
