import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { agentReleases, agents } from "./schema.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import { dumpRows, type Queryable } from "./testing/release-data.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  releaseAgent,
} from "./testing/spec-pins.ts";

/**
 * The migration that takes back the exception for deleting Codex rows, and
 * the SQL the upgrade guide gives for the rows it stops on, run as written
 * there on a database of v0.6.20. PostgreSQL where the tests have one, else
 * PGlite.
 */

const V0620 = "20261226050127_routine_edits_and_manual_runs";

/** The guide's two statements: what counts the rows, and what deletes them. */
function guideSql(path: string) {
  const page = readFileSync(join(import.meta.dir, "../../..", path), "utf8");
  const blocks = [...page.matchAll(/```sql\n([\s\S]*?)```/g)].map(
    ([, sql]) => sql ?? "",
  );
  const only = (word: string) => {
    const found = blocks.filter((sql) => sql.includes(word));
    if (found.length !== 1) {
      throw new Error(`${found.length} SQL blocks have ${word}`);
    }
    return found[0] as string;
  };
  return { count: only("AS other_rows"), remove: only("werft.codex_purge") };
}
const guide = guideSql(
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx",
);

let db: Database;
let client: Queryable;
let runScript: (sql: string) => Promise<unknown>;
let migrateTo: (migrationsFolder: string) => Promise<void>;
let close: () => Promise<void>;
let before: string;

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
    migrateTo = (migrationsFolder) => migrate(over, { migrationsFolder });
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
    migrateTo = (migrationsFolder) => migrate(over, { migrationsFolder });
    close = () => lite.close();
  }
  before = migrationsThrough(V0620);
  await migrateTo(before);
}, 120_000);

afterEach(async () => {
  await close();
  rmSync(before, { force: true, recursive: true });
});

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
  await expect(migrateTo(MIGRATIONS_FOLDER)).rejects.toThrow(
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

  await migrateTo(MIGRATIONS_FOLDER);
  expect(await applied()).toBe(readJournal(MIGRATIONS_FOLDER).length);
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
  await migrateTo(MIGRATIONS_FOLDER);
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

test("the three languages of the guide give the same SQL", () => {
  for (const path of [
    "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.en.mdx",
    "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.ja.mdx",
  ]) {
    expect(guideSql(path)).toEqual(guide);
  }
});
