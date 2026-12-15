import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { recordTurnRepositoryRead } from "./turn-repository-reads.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const TEAM = "T0REPORACE";
const CHANNEL = "C0REPORACE";

integration("a turn's repository reads on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  let conversationId: ConversationId;
  let topicId: ConversationTopicId;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "turn_repository_reads" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const team = await fixtureTeamSql(pool, workspaceId);
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, $4, 'agent', 'active')",
      ),
      [agentId, workspaceId, team, `agent-${agentId.slice(0, 8)}`],
    );
    const conversations = createPostgresConversationStore(db);
    conversationId = (
      await conversations.findOrCreateConversation({
        kind: "channel",
        workspaceId,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
      })
    ).id;
    topicId = (
      await conversations.findOrCreateThreadTopic(conversationId, {
        teamId: TEAM,
        channelId: CHANNEL,
        threadTs: "1700000000.000100",
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  test("a read that waits on its turn's decision records nothing once the turn has ended", async () => {
    const turnId = randomUUID() as ConversationTurnId;
    await pool.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'agent', $6)`,
      [turnId, workspaceId, agentId, conversationId, topicId, agentId],
    );
    // The decision, as a turn's end writes it, not yet committed.
    const decision = await pool.connect();
    try {
      const pid = (await decision.query("SELECT pg_backend_pid() AS pid"))
        .rows[0].pid;
      await decision.query("BEGIN");
      await decision.query(
        "SELECT 1 FROM conversation_turns WHERE id = $1 FOR UPDATE",
        [turnId],
      );
      await decision.query(
        "UPDATE conversation_turns SET state = 'decided', decision = 'no_reply', ended_at = clock_timestamp() WHERE id = $1",
        [turnId],
      );
      let settled = false;
      const recording = recordTurnRepositoryRead(db, {
        turnId,
        place: {
          kind: "file",
          repository: "catalog-repo-1",
          path: "src/a.ts",
          number: null,
          commit: randomBytes(20).toString("hex"),
        },
      }).finally(() => {
        settled = true;
      });
      // Until the read waits on the decision, or did not wait at all.
      while (
        !settled &&
        Number(
          (
            await pool.query(
              "SELECT count(*) AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
              [pid],
            )
          ).rows[0].n,
        ) === 0
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await decision.query("COMMIT");
      expect(await recording).toBe("turn_ended");
    } finally {
      decision.release();
    }
    const { rows } = await pool.query(
      "SELECT count(*)::text AS n FROM conversation_turn_repository_reads WHERE turn_id = $1",
      [turnId],
    );
    expect(rows).toEqual([{ n: "0" }]);
  }, 30_000);
});
