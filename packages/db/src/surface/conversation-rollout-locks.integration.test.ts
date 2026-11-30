import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import { setConversationRollout } from "./conversation-rollout.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// A change of the switch holds its agent's row while it waits on the agent's
// links and turns; what they write names the agent too. These take a second
// connection to show.
integration("the conversation switch: its agent lock on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "rollout_locks_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 6,
      options: "-c lock_timeout=5000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** An agent at `on` with one open channel link that follows the rollout. */
  async function stage() {
    const workspaceId = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const agentId = randomUUID();
    await pool.query(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, conversation_rollout) VALUES ($1, $2, $3, 'listener', 'listener', 'active', 'on')",
      [agentId, workspaceId, await fixtureTeamSql(pool, workspaceId)],
    );
    const installationId = randomUUID();
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0LOCKS', 'T0LOCKS')",
      [installationId, workspaceId],
    );
    const bindingId = randomUUID();
    await pool.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, 'C0LOCKS', 'public_channel', 'on',
        'mention', '{}', 'full', 'ready')`,
      [bindingId, workspaceId, agentId, installationId],
    );
    // The session and release it names are not under test.
    const linkId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
           surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
           agent_id, release_id, visibility)
         VALUES ($1, $2, 'owner', $3, $4, $5, 'C0LOCKS', '1.000001',
           '1.000001', $6, 'r1', 'full')`,
        [
          linkId,
          workspaceId,
          installationId,
          bindingId,
          `ref-${linkId}`,
          agentId,
        ],
      );
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }
    return { workspaceId, agentId, linkId };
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

  test("a lowering waiting on a link's post lets that post take its agent's key: no deadlock, and a share reader of the switch waits for it", async () => {
    const s = await stage();
    await elsewhere(async (client, pid) => {
      // As a post to the link's thread holds it before its outbox row.
      await client.query(
        "SELECT 1 FROM session_links WHERE id = $1 FOR SHARE",
        [s.linkId],
      );
      let lowered = false;
      const lowering = setConversationRollout(db, {
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        rollout: "shadow",
        by: "operator_cli",
      }).finally(() => {
        lowered = true;
      });
      expect(await waitsOn(db, pid, () => lowered)).toBe(true);
      // The key share a new row naming the agent takes for its foreign key.
      await client.query("SELECT 1 FROM agents WHERE id = $1 FOR KEY SHARE", [
        s.agentId,
      ]);
      let read = false;
      const reading = pool
        .query<{ rollout: string }>(
          "SELECT conversation_rollout AS rollout FROM agents WHERE id = $1 FOR SHARE",
          [s.agentId],
        )
        .finally(() => {
          read = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(read).toBe(false);
      expect(lowered).toBe(false);
      await client.query("COMMIT");
      expect(await lowering).toMatchObject({
        outcome: "changed",
        before: "on",
        after: "shadow",
        reportModesKept: 1,
      });
      expect((await reading).rows[0]?.rollout).toBe("shadow");
    });
  }, 30_000);
});
