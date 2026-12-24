import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  clientMessageIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTurnIdSchema,
  parseUserId,
} from "@werft-ai/contracts";
import { hashConversationCallToken } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { setConversationRollout } from "../surface/conversation-rollout.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import { newAdmin } from "../testing/people.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationInputStore } from "./conversation-inputs.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// Two starts of one web input, and a start beside a change of the switch,
// only queue on each other's locks with a second connection: PGlite runs one
// transaction at a time.
integration("a web input's turn start: its locks on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "web_turn_locks_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=5000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** An agent at `on`, a member's DM with it, and one web input there. */
  async function stage() {
    const workspaceId = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const agentId = randomUUID();
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, conversation_rollout) VALUES ($1, $2, $3, 'listener', 'listener', 'active', 'on')",
      ),
      [agentId, workspaceId, await fixtureTeamSql(pool, workspaceId)],
    );
    const userId = parseUserId(randomUUID());
    await pool.query(
      `INSERT INTO users (id, email, password_hash, display_name)
       VALUES ($1, $2, 'argon2id$placeholder', 'member')`,
      [userId, `${userId}@example.invalid`],
    );
    await pool.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [workspaceId, userId],
    );
    const conversationId = conversationIdSchema.parse(randomUUID());
    await pool.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
       VALUES ($1, $2, $3, 'dm', $4)`,
      [conversationId, workspaceId, agentId, userId],
    );
    const taken = await createPostgresConversationInputStore(db).takeWebInput({
      workspaceId,
      agentId,
      requesterUserId: userId,
      conversationId,
      topicId: null,
      clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
      body: "what is the deploy setting?",
    });
    if (taken.outcome !== "taken") throw new Error(taken.outcome);
    return {
      workspaceId,
      agentId,
      userId,
      conversationId,
      topicId: taken.receipt.topicId,
      inputId: taken.receipt.inputId,
    };
  }

  type Stage = Awaited<ReturnType<typeof stage>>;

  /** Starts the input's turn; `settled` turns true once it returns. */
  function start(s: Stage) {
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const run = {
      settled: false,
      issued: createPostgresConversationCalls(db)
        .issueWebInputTurnAtomic({
          turnId,
          tokenHash: hashConversationCallToken(randomBytes(32).toString("hex")),
          workspaceId: s.workspaceId,
          agentId: s.agentId,
          conversationId: s.conversationId,
          topicId: s.topicId,
          requesterUserId: s.userId,
          inputId: s.inputId,
          releaseId: null,
          connectionId: "conn-messages",
          path: "/v1/messages",
          model: "claude-sonnet-5",
          maxTokens: 1024,
          maxRequestBytes: 65_536,
          callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
          ttlMs: 180_000,
        })
        .finally(() => {
          run.settled = true;
        }),
    };
    return run;
  }

  /** A transaction of another connection, rolled back after `work`. */
  async function elsewhere(
    work: (client: PoolClient, pid: number) => Promise<void>,
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      await work(client, pid);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  }

  /** The backend `blocker` holds up: a start stopped mid-transaction. */
  async function heldBy(blocker: number): Promise<number> {
    const result = await db.execute(sql`
      SELECT pid FROM pg_stat_activity
      WHERE ${blocker}::int = ANY(pg_blocking_pids(pid))`);
    const pid = rowsOf<{ pid: number }>(result)[0]?.pid;
    if (pid === undefined) throw new Error("no backend held");
    return pid;
  }

  async function written(agentId: string) {
    const result = await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM conversation_turns
          WHERE agent_id = ${agentId}::uuid AND origin = 'm2') AS turns,
        (SELECT count(*)::int FROM conversation_turn_permits p
          JOIN conversation_turns t ON t.id = p.turn_id
          WHERE t.agent_id = ${agentId}::uuid) AS permits,
        (SELECT count(*)::int FROM conversation_turns
          WHERE agent_id = ${agentId}::uuid AND origin = 'm2'
            AND state = 'running') AS running`);
    return rowsOf<{ turns: number; permits: number; running: number }>(
      result,
    )[0];
  }

  test("a second start of one input waits on the input's row while the first holds it, then finds the first's turn: duplicate, one turn and one permit", async () => {
    const s = await stage();
    await elsewhere(async (blocker, blockerPid) => {
      // Holds the first start after it took the input's row and wrote its
      // turn, before its permit.
      await blocker.query("LOCK TABLE conversation_turn_permits IN SHARE MODE");
      const first = start(s);
      expect(await waitsOn(db, blockerPid, () => first.settled)).toBe(true);
      const firstPid = await heldBy(blockerPid);
      const second = start(s);
      expect(await waitsOn(db, firstPid, () => second.settled)).toBe(true);
      await blocker.query("COMMIT");
      expect(await first.issued).toMatchObject({ outcome: "issued" });
      expect(await second.issued).toEqual({ outcome: "duplicate" });
    });
    expect(await written(s.agentId)).toEqual({
      turns: 1,
      permits: 1,
      running: 1,
    });
  }, 30_000);

  test("a start waits on a lowering that holds its agent's row, then writes nothing: rollout_off", async () => {
    const s = await stage();
    await elsewhere(async (lowering, pid) => {
      // As a change of the switch takes its agent's row and writes it.
      await lowering.query(
        "SELECT 1 FROM agents WHERE id = $1 FOR NO KEY UPDATE",
        [s.agentId],
      );
      await lowering.query(
        "UPDATE agents SET conversation_rollout = 'shadow' WHERE id = $1",
        [s.agentId],
      );
      const run = start(s);
      expect(await waitsOn(db, pid, () => run.settled)).toBe(true);
      await lowering.query("COMMIT");
      expect(await run.issued).toEqual({ outcome: "rollout_off" });
    });
    expect(await written(s.agentId)).toEqual({
      turns: 0,
      permits: 0,
      running: 0,
    });
  }, 30_000);

  test("a lowering waits on a start that holds its agent's row, then cancels the turn it wrote: no deadlock", async () => {
    const s = await stage();
    await elsewhere(async (blocker, blockerPid) => {
      await blocker.query("LOCK TABLE conversation_turn_permits IN SHARE MODE");
      const run = start(s);
      expect(await waitsOn(db, blockerPid, () => run.settled)).toBe(true);
      const startPid = await heldBy(blockerPid);
      let lowered = false;
      const lowering = setConversationRollout(db, {
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        rollout: "shadow",
        by: await newAdmin(db, s.workspaceId),
      }).finally(() => {
        lowered = true;
      });
      expect(await waitsOn(db, startPid, () => lowered)).toBe(true);
      await blocker.query("COMMIT");
      expect(await run.issued).toMatchObject({ outcome: "issued" });
      expect(await lowering).toMatchObject({
        outcome: "changed",
        before: "on",
        after: "shadow",
        cancelledTurns: 1,
      });
    });
    expect(await written(s.agentId)).toEqual({
      turns: 1,
      permits: 1,
      running: 0,
    });
  }, 30_000);
});
