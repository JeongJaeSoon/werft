import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { callerFor, MANAGEMENT_ROLES } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { changeBindingListen } from "./surface-binding-listen.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const CHANNEL = "C0RACE";
const POST_TS = "300.000001";

integration("a channel's listen change on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "listen_change_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  // Rows whose foreign keys are not under test, put in on one connection.
  async function seat() {
    const workspaceId = randomUUID();
    const agentId = randomUUID();
    const bindingId = randomUUID();
    const proposalId = randomUUID();
    const turnId = randomUUID();
    const installationId = randomUUID();
    const userId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await client.query(
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
        [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
      );
      await client.query(
        "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
        [userId, `${userId}@example.invalid`],
      );
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
        [workspaceId, userId],
      );
      await client.query(
        withAdminTeam(
          "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, proactive_enabled) VALUES ($1, $2, $3, $4, 'a', 'active', true)",
        ),
        [
          agentId,
          workspaceId,
          await fixtureTeamSql(client, workspaceId),
          `a-${agentId.slice(0, 8)}`,
        ],
      );
      await client.query(
        "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id) VALUES ($1, $2, $3, 'T0RACE', 'U0BOT')",
        [installationId, workspaceId, `A${agentId.slice(0, 8)}`],
      );
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
          '{}', 'full', 'ready')`,
        [bindingId, workspaceId, agentId, installationId, CHANNEL],
      );
      await client.query(
        `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
           topic_id, turn_id, source_ts, draft, state, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, '100.000002', '{}'::jsonb, 'open',
           now() + interval '1 day')`,
        [proposalId, workspaceId, agentId, randomUUID(), randomUUID(), turnId],
      );
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key,
           status, slack_ts, conversation_turn_id)
         VALUES ($1, $2, $3, $4, $5, 'task_proposal', $6, '100.000002',
           '{"text":"p"}'::jsonb, $7, 'sent', $8, $9)`,
        [
          randomUUID(),
          workspaceId,
          agentId,
          randomUUID(),
          installationId,
          CHANNEL,
          `task_proposal:${turnId}`,
          POST_TS,
          turnId,
        ],
      );
    } finally {
      client.release();
    }
    return { workspaceId, agentId, bindingId, proposalId, userId };
  }

  test("two presses of the button at once change the channel once and queue one line", async () => {
    const s = await seat();
    const press = () =>
      changeBindingListen(db as unknown as Database, {
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        channelId: CHANNEL,
        messageTs: POST_TS,
        principal: callerFor(
          {
            kind: "user",
            id: s.userId,
            workspace_id: s.workspaceId,
            role: "admin",
            scopes: [],
          },
          { kind: "web" },
          randomUUID(),
        ),
        managerRoles: MANAGEMENT_ROLES["binding.manage"] ?? [],
        slackUserId: "U0PRESSER",
        locale: "en",
        press: { kind: "mention_only", proposalId: s.proposalId },
      });

    const outcomes = (await Promise.all([press(), press()])).map(
      (r) => r.outcome,
    );

    expect(outcomes.sort()).toEqual(["already", "changed"]);
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM slack_outbox WHERE agent_id = $1 AND kind = 'listen_change'",
      [s.agentId],
    );
    expect(rows[0]?.n).toBe(1);
    const receipts = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM receipts WHERE operation = 'set_surface_binding' AND target_ref->'resource'->>'id' = $1",
      [s.bindingId],
    );
    expect(receipts.rows[0]?.n).toBe(1);
  }, 60_000);
});
