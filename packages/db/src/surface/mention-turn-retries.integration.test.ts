import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import {
  createPostgresMentionTurnRetries,
  MENTION_LATE_NOTICE_KEY_PREFIX,
  MENTION_RESUMED_NOTICE_KEY_PREFIX,
} from "./mention-turn-retries.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const WORKSPACE = randomUUID();
const INSTALLATION = randomUUID();
const AGENT = randomUUID();
const PERSON = randomUUID();
const CONVERSATION = randomUUID();

// A second connection is what makes this wait: PGlite has one, so its tests
// cannot hold a decision's row while the picked-up line is read.
integration("a mention's picked-up line: its turn lock on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "mention_retries_it" });
    // The rows the test writes name a workspace, an agent and a person that
    // are not under test; a wait it should not have fails, not hangs.
    pool = new Pool({
      connectionString: database.url,
      max: 6,
      options: "-c session_replication_role=replica -c lock_timeout=8000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** A try a runtime holds whose input was told it runs late, in a thread. */
  async function lateLeasedTry() {
    const topic = randomUUID();
    await pool.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id,
         conversation_id, conversation_kind, slack_team_id, slack_channel_id,
         slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', 'T1', 'C1', '100.1')`,
      [topic, WORKSPACE, AGENT, CONVERSATION],
    );
    await pool.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
       VALUES ($1, $2, 'A0LOCK', 'T1')`,
      [INSTALLATION, WORKSPACE],
    );
    await pool.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         redirect_url)
       VALUES ($1, $2, 'agent', $3, 'creating', 'A0LOCK', 'https://example.test')`,
      [randomUUID(), WORKSPACE, AGENT],
    );
    const turn = conversationTurnIdSchema.parse(randomUUID());
    const input = randomUUID();
    const written = new Date(Date.now() - 300_000);
    await pool.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id,
         slack_installation_id, created_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7, $8)`,
      [
        turn,
        WORKSPACE,
        AGENT,
        CONVERSATION,
        topic,
        PERSON,
        INSTALLATION,
        written,
      ],
    );
    await pool.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, priority_class, requester_kind, requester_id,
         lease_id, runtime_id, lease_expires_at, created_at)
       VALUES ($1, $2, 1, $3, 'leased', now(), 0, 'called', 'user', $4, $5, $6,
         now() + interval '1 hour', $7)`,
      [turn, input, topic, PERSON, randomUUID(), randomUUID(), written],
    );
    await pool.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T1', 'C1', '100.1', 'mention', $3)`,
      [WORKSPACE, AGENT, turn],
    );
    await pool.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         conversation_turn_id)
       VALUES ($1, $2, $3, $4, $5, 'conversation_reply', 'C1', '100.1', '{}',
         $6, $7)`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        randomUUID(),
        INSTALLATION,
        `${MENTION_LATE_NOTICE_KEY_PREFIX}${input}`,
        turn,
      ],
    );
    return turn;
  }

  test("a decision being written while the picked-up line is read is waited for: the line is then not told, as the decision says the mention was taken", async () => {
    const retries = createPostgresMentionTurnRetries(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const turn = await lateLeasedTry();
    expect(await retries.takenAfterLate(10)).toEqual([turn]);

    const decision = await pool.connect();
    try {
      await decision.query("BEGIN");
      await decision.query(
        `UPDATE conversation_turns
           SET state = 'decided', decision = 'no_reply', ended_at = now()
         WHERE id = $1`,
        [turn],
      );
      const { rows } = await decision.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      let told = false;
      const telling = retries.tell(turn, "resumed").finally(() => {
        told = true;
      });
      // Without the share lock on the turn the read goes past the decision.
      expect(await waitsOn(db, pid, () => told, 3_000)).toBe(true);
      await decision.query("COMMIT");
      expect(await telling).toBe("silent");
    } finally {
      await decision.query("ROLLBACK").catch(() => {});
      decision.release();
    }
    const lines = await pool.query<{ key: string }>(
      "SELECT dedupe_key AS key FROM slack_outbox WHERE dedupe_key LIKE $1",
      [`${MENTION_RESUMED_NOTICE_KEY_PREFIX}%`],
    );
    expect(lines.rows).toEqual([]);
  }, 30_000);
});
