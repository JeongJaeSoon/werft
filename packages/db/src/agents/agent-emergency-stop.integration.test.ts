import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  MANAGEMENT_ROLES,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  memberships,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresAgentEmergencyStopStore } from "./agent-emergency-stop.ts";

/**
 * What only separate connections show of an agent's emergency stop: a session
 * start that read the agent active holds its row shared, the stop waits for
 * it before writing the row, and the session that start made is stopped after
 * the row is written. PGlite runs one statement at a time, so no such wait
 * exists there.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000004b");
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("an agent's emergency stop on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_stop_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** A session whose first turn runs on a claimed worker. */
  async function runningSession(gateway: WorkerGateway) {
    const worker = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    return worker.sessionId;
  }

  const turnsOf = (sessionId: string) =>
    db
      .select({ status: turns.status, reason: turns.terminalReason })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence));

  test("a session whose start held the agent's row as the stop began is stopped once that start commits", async () => {
    const gateway = testWorkerGateway(db, CATALOG);
    const first = await runningSession(gateway);
    const late = await runningSession(gateway);
    const [made] = await db
      .select({
        releaseId: sessions.agentReleaseId,
        agentId: agentReleases.agentId,
        workspaceId: agents.workspaceId,
      })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(sessions.id, first));
    if (!made?.releaseId) throw new Error("no release");
    const { workspaceId, agentId, releaseId } = made;
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, first));
    // Not the agent's until its start commits, below.
    await db
      .update(sessions)
      .set({ workspaceId, agentReleaseId: null })
      .where(eq(sessions.id, late));
    const adminId = randomUUID();
    await db.insert(users).values({
      id: adminId,
      email: `${adminId}@example.invalid`,
      displayName: "the admin",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: adminId, role: "admin" });
    const admin = callerFor(
      {
        kind: "user",
        id: adminId,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );

    const starting = await pool.connect();
    try {
      await starting.query("BEGIN");
      const { rows } = await starting.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      // As a session start reads the agent active before it writes its session.
      await starting.query("SELECT 1 FROM agents WHERE id = $1 FOR SHARE", [
        agentId,
      ]);
      let settled = false;
      const stopping = createPostgresAgentEmergencyStopStore(db)
        .stop({
          principal: admin,
          workspaceId,
          agentId,
          reason: "a leak suspected",
          managerRoles: MANAGEMENT_ROLES["agent.emergency_stop"] ?? [],
        })
        .finally(() => {
          settled = true;
        });
      // Its sessions gone through, the stop waits to write the agent's row.
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      await starting.query(
        "UPDATE sessions SET agent_release_id = $1 WHERE id = $2",
        [releaseId, late],
      );
      await starting.query("COMMIT");
      expect(await stopping).toMatchObject({
        outcome: "stopped",
        stopped: { turns: 2 },
      });
    } finally {
      await starting.query("ROLLBACK").catch(() => {});
      starting.release();
    }
    for (const sessionId of [first, late]) {
      expect(await turnsOf(sessionId)).toEqual([
        { status: "failed", reason: "emergency_stopped" },
      ]);
    }
  }, 60_000);
});
