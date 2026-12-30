import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresEgressAllowRequestStore } from "./egress-allow-requests.ts";

/**
 * Asks for one address on separate connections at once: the open request's
 * unique key makes the later insert wait on the earlier one and then join
 * it, so the address keeps one open request. PGlite runs one statement at a
 * time, so no ask there ever overlaps another's uncommitted request.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("asking for one address at once on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const asDb = () => db as unknown as Database;
  const workspaceId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const agentIds: string[] = [];
  const HOSTS = Array.from({ length: 6 }, (_, n) => `h${n}.example.com`);

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "egress_allow_requests_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    await db
      .insert(users)
      .values({ id: userId, email: "admin@example.com", displayName: "admin" });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    for (let n = 0; n < 2; n += 1) {
      const releaseId = await makeFixtureRelease(asDb(), { workspaceId });
      const { rows } = await pool.query<{ agent_id: string }>(
        "SELECT agent_id FROM agent_releases WHERE id = $1",
        [releaseId],
      );
      const agentId = rows[0]?.agent_id;
      if (agentId === undefined) throw new Error("no fixture agent");
      agentIds.push(agentId);
      // Each agent was refused every host once.
      const sessionId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
        [sessionId, workspaceId, releaseId],
      );
      const attemptId = `att_${crypto.randomUUID()}`;
      await pool.query(
        "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
        [attemptId, sessionId],
      );
      const turn = await pool.query<{ id: number }>(
        "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, 1, 'hi', 'completed', $2) RETURNING id",
        [sessionId, attemptId],
      );
      for (const host of HOSTS) {
        await pool.query(
          "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) VALUES ($1, $2, $3, $4, $5, 443)",
          [crypto.randomUUID(), sessionId, attemptId, turn.rows[0]?.id, host],
        );
      }
    }
  });

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  const ask = (agentId: string, host: string) =>
    createPostgresEgressAllowRequestStore(asDb()).create({
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      ),
      actorUserId: userId,
      viewer: { userId, apiKeyId: null, agentIds: [] },
      workspaceId,
      agentId,
      host,
      port: 443,
      note: null,
    });

  const openOf = async (host: string) =>
    (
      await pool.query<{ id: string; asks: string }>(
        "SELECT r.id, (SELECT count(*) FROM egress_allow_request_agents a WHERE a.request_id = r.id)::text AS asks FROM egress_allow_requests r WHERE r.workspace_id = $1 AND r.host = $2 AND r.state = 'open'",
        [workspaceId, host],
      )
    ).rows;

  test("two agents asking at once share one open request with both asks", async () => {
    for (const host of HOSTS.slice(0, 3)) {
      const outcomes = await Promise.all(
        agentIds.map((agentId) => ask(agentId, host)),
      );
      expect(outcomes.map((one) => one.outcome).sort()).toEqual([
        "created",
        "joined",
      ]);
      const open = await openOf(host);
      expect(open.map((one) => one.asks)).toEqual(["2"]);
    }
  });

  test("one agent asking twice at once leaves one request with one ask", async () => {
    const [agentId] = agentIds;
    if (agentId === undefined) throw new Error("no agent");
    for (const host of HOSTS.slice(3)) {
      const outcomes = await Promise.all([
        ask(agentId, host),
        ask(agentId, host),
      ]);
      expect(outcomes.map((one) => one.outcome).sort()).toEqual([
        "already_requested",
        "created",
      ]);
      expect((await openOf(host)).map((one) => one.asks)).toEqual(["1"]);
    }
  });
});

integration("an ask racing a decision on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const asDb = () => db as unknown as Database;
  const workspaceId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const agentIds: string[] = [];
  const HOST = "race.example.com";

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "vl3283_race" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    await db
      .insert(users)
      .values({ id: userId, email: "vl@example.com", displayName: "vl" });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    for (let n = 0; n < 2; n += 1) {
      const releaseId = await makeFixtureRelease(asDb(), { workspaceId });
      const { rows } = await pool.query<{ agent_id: string }>(
        "SELECT agent_id FROM agent_releases WHERE id = $1",
        [releaseId],
      );
      const agentId = rows[0]?.agent_id;
      if (agentId === undefined) throw new Error("no fixture agent");
      agentIds.push(agentId);
      const sessionId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
        [sessionId, workspaceId, releaseId],
      );
      const attemptId = `att_${crypto.randomUUID()}`;
      await pool.query(
        "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
        [attemptId, sessionId],
      );
      const turn = await pool.query<{ id: number }>(
        "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, 1, 'hi', 'completed', $2) RETURNING id",
        [sessionId, attemptId],
      );
      await pool.query(
        "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) VALUES ($1, $2, $3, $4, $5, 443)",
        [crypto.randomUUID(), sessionId, attemptId, turn.rows[0]?.id, HOST],
      );
    }
  });

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  const ask = (agentId: string) =>
    createPostgresEgressAllowRequestStore(asDb()).create({
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      ),
      actorUserId: userId,
      viewer: { userId, apiKeyId: null, agentIds: [] },
      workspaceId,
      agentId,
      host: HOST,
      port: 443,
      note: null,
    });

  test("VLR an ask that waits on a request being allowed lands on a new request, not the allowed one", async () => {
    const [a1, a2] = agentIds;
    if (a1 === undefined || a2 === undefined) throw new Error("no agents");
    const first = await ask(a1);
    if (first.outcome !== "created") throw new Error(first.outcome);
    const requestId = first.request.id;
    const decider = await pool.connect();
    await decider.query("BEGIN");
    await decider.query(
      "SELECT id FROM egress_allow_requests WHERE id = $1 FOR UPDATE",
      [requestId],
    );
    const pending = ask(a2);
    let waiting = 0;
    for (let i = 0; i < 100 && waiting === 0; i += 1) {
      await Bun.sleep(20);
      const { rows } = await pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      waiting = Number(rows[0]?.n ?? 0);
    }
    expect(waiting).toBeGreaterThan(0);
    await decider.query(
      "UPDATE egress_allow_requests SET state = 'allowed', scope = 'agent', decided_by_user_id = $2, decided_at = now() WHERE id = $1",
      [requestId, userId],
    );
    await decider.query("COMMIT");
    decider.release();
    const second = await pending;
    expect(second.outcome).toBe("created");
    const asksOnAllowed = await pool.query<{ agent_id: string }>(
      "SELECT agent_id FROM egress_allow_request_agents WHERE request_id = $1",
      [requestId],
    );
    expect(asksOnAllowed.rows.map((row) => row.agent_id)).toEqual([a1]);
  });
});
