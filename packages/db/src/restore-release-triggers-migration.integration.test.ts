import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { applyMigrations } from "./migrate.ts";
import type { Database } from "./queries.ts";
import { agentReleases, agents } from "./schema.ts";
import { dumpRows, type Queryable } from "./testing/release-data.ts";
import { replacedMigrations } from "./testing/replaced-migrations.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  releaseAgent,
} from "./testing/spec-pins.ts";

/**
 * The migration that takes back the exception for deleting Codex rows, and
 * the SQL the v0.6.21 upgrade guide gives for the rows it stops on, run as
 * written there on a database of v0.6.20, which has to reach v0.6.21 before a
 * later version takes it. PostgreSQL where the tests have one, else PGlite.
 */

const V0620 = "20261226050127_routine_edits_and_manual_runs";
const v0621 = replacedMigrations();
const v0620 = v0621.slice(0, v0621.findIndex(({ tag }) => tag === V0620) + 1);

/** The guide's two statements: what counts the rows, and what deletes them. */
const guide = {
  count: `WITH codex AS (
  SELECT id FROM agent_releases
  WHERE runtime_spec->'runtime'->>'kind' = 'codex_app_server'
)
SELECT
  (SELECT count(*) FROM codex) AS codex_releases,
  (SELECT count(*) FROM agent_activation_events
    WHERE release_id IN (SELECT id FROM codex)
      OR previous_release_id IN (SELECT id FROM codex)) AS activation_events,
  (SELECT count(*) FROM agents
    WHERE active_release_id IN (SELECT id FROM codex)) AS active_agents,
  (SELECT count(*) FROM sessions
    WHERE agent_release_id IN (SELECT id FROM codex)) AS sessions,
  (SELECT count(*) FROM session_links WHERE release_id IN (SELECT id FROM codex))
    + (SELECT count(*) FROM conversation_turns WHERE release_id IN (SELECT id FROM codex))
    + (SELECT count(*) FROM conversation_calls WHERE release_id IN (SELECT id FROM codex))
    + (SELECT count(*) FROM conversation_judgments WHERE release_id IN (SELECT id FROM codex))
    + (SELECT count(*) FROM judgment_batches WHERE release_id IN (SELECT id FROM codex))
    AS other_rows;
`,
  remove: `BEGIN;
SET LOCAL werft.codex_purge = 'on';
UPDATE agents SET active_release_id = NULL, activation_revision = -1
  WHERE active_release_id IN (
    SELECT id FROM agent_releases
    WHERE runtime_spec->'runtime'->>'kind' = 'codex_app_server');
DELETE FROM agent_activation_events e USING agent_releases r
  WHERE r.id IN (e.release_id, e.previous_release_id)
    AND r.runtime_spec->'runtime'->>'kind' = 'codex_app_server';
DELETE FROM agent_releases
  WHERE runtime_spec->'runtime'->>'kind' = 'codex_app_server';
COMMIT;
`,
};

let db: Database;
let client: Queryable;
let runScript: (sql: string) => Promise<unknown>;
/** What v0.6.21's db:migrate does. */
let upgrade: () => Promise<void>;
let close: () => Promise<void>;

const rowsOf = async (sql: string, values?: unknown[]) =>
  (await client.query<Record<string, unknown>>(sql, values)).rows;
const counts = async () =>
  Object.fromEntries(
    Object.entries((await rowsOf(guide.count))[0] ?? {}).map(([key, value]) => [
      key,
      Number(value),
    ]),
  );
const NONE = {
  codex_releases: 0,
  activation_events: 0,
  active_agents: 0,
  sessions: 0,
  other_rows: 0,
};

/** An agent with an earlier release and an active one, and their events. */
async function agentWith(codex: { earlier: boolean; active: boolean }) {
  const kind = (is: boolean) =>
    is
      ? { runtime: { kind: "codex_app_server" as never, version: "0.9.0" } }
      : {};
  const earlier = await makeFixtureRelease(db, { spec: kind(codex.earlier) });
  const active = await activatedRelease(db, earlier, kind(codex.active));
  const { agentId, workspaceId } = await releaseAgent(db, earlier);
  await db
    .update(agents)
    .set({ activationRevision: 1 })
    .where(eq(agents.id, agentId));
  const userId = randomUUID();
  await rowsOf(
    `INSERT INTO users (id, email, password_hash, display_name)
     VALUES ($1, $2, 'x', 'admin')`,
    [userId, `${userId}@example.invalid`],
  );
  const events: string[] = [];
  for (const [revision, release, previous] of [
    [0, earlier, null],
    [1, active, earlier],
  ] as const) {
    const [receiptId, id] = [randomUUID(), randomUUID()];
    await rowsOf(
      `INSERT INTO receipts (id, owner_id, operation, target_ref, status)
       VALUES ($1, $2, 'activate_agent_release', '{}', 'succeeded')`,
      [receiptId, workspaceId],
    );
    await rowsOf(
      `INSERT INTO agent_activation_events
         (id, workspace_id, agent_id, kind, release_id, previous_release_id,
          activation_revision, actor_user_id, receipt_id)
       VALUES ($1, $2, $3, 'activated', $4, $5, $6, $7, $8)`,
      [
        id,
        workspaceId,
        agentId,
        release,
        previous,
        revision,
        userId,
        receiptId,
      ],
    );
    events.push(id);
  }
  return { agentId, workspaceId, userId, earlier, active, events };
}

const applied = async () =>
  Number(
    (
      await rowsOf('SELECT count(*) AS n FROM drizzle."__drizzle_migrations"')
    )[0]?.n,
  );

/** Every row in the tables and columns `past` has, whatever was added since. */
async function rowsAsIn(past: Awaited<ReturnType<typeof dumpRows>>) {
  const now = await dumpRows(client);
  return Object.fromEntries(
    Object.entries(now).map(([table, rows]) => {
      const columns = Object.keys(past[table]?.[0] ?? {});
      return [
        table,
        rows.map((row) =>
          past[table] === undefined
            ? row
            : Object.fromEntries(columns.map((name) => [name, row[name]])),
        ),
      ];
    }),
  );
}

beforeEach(async () => {
  if (testDatabaseUrl()) {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "restore_release_triggers",
    });
    const pool = new Pool({ connectionString: database.url, max: 1 });
    const over = drizzle(pool);
    db = over as unknown as Database;
    client = pool as Queryable;
    runScript = (sql) => pool.query(sql);
    upgrade = () => applyMigrations(over, v0621);
    await applyMigrations(over, v0620);
    close = async () => {
      await pool.end();
      await database.drop();
    };
  } else {
    const lite = new PGlite();
    const over = drizzlePGlite(lite);
    db = over as unknown as Database;
    client = lite;
    runScript = (sql) => lite.exec(sql);
    upgrade = () => applyMigrations(over, v0621);
    await applyMigrations(over, v0620);
    close = () => lite.close();
  }
}, 120_000);

afterEach(() => close());

test("rows left stop the upgrade with their counts; the guide's SQL deletes them alone", async () => {
  const claude = await agentWith({ earlier: false, active: false });
  const moved = await agentWith({ earlier: true, active: false });
  const codex = await agentWith({ earlier: false, active: true });
  const left = {
    codex_releases: 2,
    activation_events: 3,
    active_agents: 1,
    sessions: 0,
    other_rows: 0,
  };
  expect(await counts()).toEqual(left);
  // One of each that this release deletes.
  await rowsOf(
    `INSERT INTO workspace_egress_destinations
       (id, workspace_id, host, port, network)
     VALUES ($1, $2, 'api.example.invalid', 443, 'public')`,
    [randomUUID(), claude.workspaceId],
  );
  await rowsOf(
    `INSERT INTO credential_bindings
       (id, workspace_id, credential_ref, target, target_id, bound_by)
     VALUES ($1, $2, 'a-name', 'agent', $3, $4)`,
    [randomUUID(), claude.workspaceId, claude.agentId, claude.userId],
  );

  const rows = await dumpRows(client);
  expect(rows.workspace_egress_destinations).toHaveLength(1);
  expect(rows.credential_bindings).toHaveLength(1);
  const appliedBefore = await applied();
  await expect(upgrade()).rejects.toThrow(
    "Codex rows are left: 2 in agent_releases, 3 in agent_activation_events. The table and rows this release deletes are still there; migrations before that may stay applied.",
  );
  expect(await applied()).toBeGreaterThan(appliedBefore);
  expect(await rowsAsIn(rows)).toEqual(rows);

  await runScript(guide.remove);
  expect(await counts()).toEqual(NONE);
  const after = await rowsAsIn(rows);
  const without = (table: string, ids: string[]) =>
    rows[table]?.filter(({ id }) => !ids.includes(String(id)));
  expect(after).toEqual({
    ...rows,
    agent_releases: without("agent_releases", [moved.earlier, codex.active]),
    agent_activation_events: without("agent_activation_events", [
      ...moved.events,
      codex.events[1] as string,
    ]),
    agents: rows.agents?.map((row) =>
      row.id === codex.agentId
        ? { ...row, active_release_id: null, activation_revision: -1 }
        : row,
    ),
  } as typeof rows);
  expect(after.agent_releases).toHaveLength(4);

  await upgrade();
  expect(await applied()).toBe(v0621.length);
  expect(await rowsOf("SELECT id FROM credential_bindings")).toEqual([]);
  // Refused now even with the setting on, for a release and for an event.
  for (const [table, id] of [
    ["agent_releases", claude.earlier],
    ["agent_activation_events", claude.events[0]],
  ]) {
    await expect(
      runScript(
        `BEGIN; SET LOCAL werft.codex_purge = 'on'; DELETE FROM ${table} WHERE id = '${id}'; COMMIT;`,
      ),
    ).rejects.toThrow("insert-only");
    await runScript("ROLLBACK");
  }
}, 120_000);

test("a Codex release written after the migration is kept with the setting on", async () => {
  await upgrade();
  const { active, events } = await agentWith({ earlier: false, active: true });
  await expect(runScript(guide.remove)).rejects.toThrow("insert-only");
  await runScript("ROLLBACK");
  expect(
    await db.select().from(agentReleases).where(eq(agentReleases.id, active)),
  ).toHaveLength(1);
  expect(
    await rowsOf("SELECT id FROM agent_activation_events WHERE id = $1", [
      events[1],
    ]),
  ).toHaveLength(1);
}, 120_000);

test("a session on a Codex release makes the guide's SQL change nothing", async () => {
  const { active } = await agentWith({ earlier: false, active: true });
  await rowsOf(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, status, agent_release_id)
     VALUES ($1, 'owner', 'https://example.invalid/repo.git', 'session/one', 'stopped', $2)`,
    [randomUUID(), active],
  );
  expect((await counts()).sessions).toBe(1);
  const rows = await dumpRows(client);
  await expect(runScript(guide.remove)).rejects.toThrow("foreign key");
  await runScript("ROLLBACK");
  expect(await dumpRows(client)).toEqual(rows);
}, 120_000);
