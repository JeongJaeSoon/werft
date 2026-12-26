import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { auditExportProof } from "./audit-export-key.ts";
import {
  confirmAuditExportBundle,
  markAuditExportBacklog,
  pickAuditExportBundle,
  startAuditExport,
} from "./audit-exports.ts";

/**
 * Audit rows written, changed and exported on separate connections: what a
 * transaction still open hides from the export, and who waits on whom, which
 * PGlite, one statement at a time, cannot show.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

const KEY = randomBytes(32).toString("hex");

integration("audit export marks racing on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "audit_export_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
    await pool.query(
      "INSERT INTO werft_private.audit_export_key (value) VALUES ($1)",
      [KEY],
    );
    await startAuditExport(db);
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  // The triggers mark by table, so a scene starts from none.
  beforeEach(async () => {
    await pool.query("DELETE FROM audit_export_marks");
  });

  const RECEIPT =
    "INSERT INTO receipts (id, owner_id, operation, target_ref) VALUES ($1, 'owner', 'set_audit_retention', '{}')";
  const DECISION =
    "INSERT INTO authz_decisions (id, owner_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id) VALUES ($1, 'owner', '{\"kind\":\"api\"}', 'session.read', 'session', 'deny', 'role', 'v1', 'req')";
  const ALL = { settledForMs: 0, maxRows: 100, maxBytes: 1024 * 1024 };
  const stored = () => ({
    objectKey: `audit-log/${randomUUID()}.jsonl.gz`,
    versionId: randomUUID(),
    sha256: randomUUID(),
  });
  const marks = async (table: string) =>
    (
      await pool.query<{ id: string; version: string }>(
        "SELECT row_id::text AS id, version::text AS version FROM audit_export_marks WHERE table_name = $1 ORDER BY version",
        [table],
      )
    ).rows;

  async function waitForLockWaiters(count: number) {
    for (let tries = 0; tries < 200; tries++) {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await Bun.sleep(10);
    }
    throw new Error(`fewer than ${count} lock waiters`);
  }

  /** A transaction left open on its own connection until `end`. */
  async function open(run: (client: PoolClient) => Promise<void>) {
    const client = await pool.connect();
    await client.query("BEGIN");
    try {
      await run(client);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      throw error;
    }
    return {
      query: (text: string, values: unknown[]) => client.query(text, values),
      async end(how: "COMMIT" | "ROLLBACK") {
        try {
          await client.query(how);
        } finally {
          client.release();
        }
      },
    };
  }

  test("a row whose transaction commits late is not passed over: it is exported once it commits, after rows written and exported since", async () => {
    const late = randomUUID();
    const writer = await open((client) =>
      client.query(DECISION, [late]).then(),
    );
    try {
      expect(
        await pickAuditExportBundle(db, { table: "authz_decisions", ...ALL }),
      ).toBeNull();
      const since = randomUUID();
      await pool.query(DECISION, [since]);
      const bundle = await pickAuditExportBundle(db, {
        table: "authz_decisions",
        ...ALL,
      });
      expect(bundle?.rows.map(({ id }) => id)).toEqual([since]);
      await confirmAuditExportBundle(db, KEY, {
        table: "authz_decisions",
        workspaceId: null,
        ...stored(),
        rows: bundle?.rows ?? [],
      });
      expect(await marks("authz_decisions")).toEqual([]);
    } finally {
      await writer.end("COMMIT");
    }
    expect(
      (
        await pickAuditExportBundle(db, { table: "authz_decisions", ...ALL })
      )?.rows.map(({ id }) => id),
    ).toEqual([late]);
  });

  test.each([
    ["COMMIT", 0],
    ["ROLLBACK", 1],
  ] as const)(
    "a confirmation waits on a receipt being settled, and when that ends in %s takes %i mark down",
    async (how, cleared) => {
      const id = randomUUID();
      await pool.query(RECEIPT, [id]);
      const bundle = await pickAuditExportBundle(db, {
        table: "receipts",
        ...ALL,
      });
      if (bundle === null) throw new Error("nothing picked");
      const [picked] = bundle.rows;
      const settling = await open((client) =>
        client
          .query(
            "UPDATE receipts SET status = 'succeeded', updated_at = now() WHERE id = $1",
            [id],
          )
          .then(),
      );
      let confirming: ReturnType<typeof confirmAuditExportBundle>;
      try {
        confirming = confirmAuditExportBundle(db, KEY, {
          table: "receipts",
          workspaceId: null,
          ...stored(),
          rows: bundle.rows,
        });
        await waitForLockWaiters(1);
      } finally {
        await settling.end(how);
      }
      expect(await confirming).toBe(cleared);
      const left = await marks("receipts");
      expect(left.map((mark) => mark.id)).toEqual(cleared === 0 ? [id] : []);
      if (cleared === 0)
        expect(BigInt(left[0]?.version ?? 0)).toBeGreaterThan(
          BigInt(picked?.version ?? 0),
        );
    },
  );

  test("the same object confirmed by two passes at once is recorded once: the second waits, then changes nothing", async () => {
    const id = randomUUID();
    await pool.query(DECISION, [id]);
    const bundle = await pickAuditExportBundle(db, {
      table: "authz_decisions",
      ...ALL,
    });
    if (bundle === null) throw new Error("nothing picked");
    const confirmed = {
      table: "authz_decisions",
      workspaceId: null,
      ...stored(),
      rows: bundle.rows,
    } as const;
    const at = new Date().toISOString();
    const text = JSON.stringify({
      object_key: confirmed.objectKey,
      version_id: confirmed.versionId,
      sha256: confirmed.sha256,
      table: confirmed.table,
      workspace_id: null,
      first_at: at,
      last_at: at,
      rows: bundle.rows.map(({ id: row, version }) => ({ id: row, version })),
    });
    const first = await open((client) =>
      client
        .query("SELECT audit_export_confirm($1, $2)", [
          text,
          auditExportProof(KEY, "confirm", text),
        ])
        .then(),
    );
    let second: ReturnType<typeof confirmAuditExportBundle>;
    try {
      second = confirmAuditExportBundle(db, KEY, confirmed);
      await waitForLockWaiters(1);
    } finally {
      await first.end("COMMIT");
    }
    expect(await second).toBeNull();
    expect(await marks("authz_decisions")).toEqual([]);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM audit_export_bundles WHERE object_key = $1",
          [confirmed.objectKey],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });

  test("a second pass over the rows from before the trigger marks nothing while the first is at work, and goes on once it ends", async () => {
    for (let index = 0; index < 3; index += 1)
      await pool.query(RECEIPT, [randomUUID()]);
    await pool.query("DELETE FROM audit_export_marks");
    await pool.query("DELETE FROM audit_export_backfills");
    await startAuditExport(db);
    expect(
      await markAuditExportBacklog(db, { table: "receipts", maxRows: 1 }),
    ).toEqual({ marked: 1, done: false });
    const first = await open((client) =>
      client
        .query(
          "SELECT 1 FROM audit_export_backfills WHERE table_name = 'receipts' FOR UPDATE",
        )
        .then(),
    );
    try {
      expect(
        await markAuditExportBacklog(db, { table: "receipts", maxRows: 1 }),
      ).toEqual({ marked: 0, done: false });
    } finally {
      await first.end("COMMIT");
    }
    expect(
      await markAuditExportBacklog(db, { table: "receipts", maxRows: 10 }),
    ).toMatchObject({ done: true });
    // Every receipt of this database, the earlier scenes' among them.
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM receipts",
    );
    expect(await marks("receipts")).toHaveLength(rows[0]?.n ?? -1);
  });

  // An installation that has not turned the export on.
  async function notStarted() {
    await pool.query("DELETE FROM audit_export_start");
    await pool.query("DELETE FROM audit_export_backfills");
  }
  const startedState = async () => ({
    start: (await pool.query("SELECT id FROM audit_export_start")).rows,
    backfills: (
      await pool.query(
        "SELECT table_name FROM audit_export_backfills ORDER BY table_name",
      )
    ).rows,
  });
  const ALL_STARTED = {
    start: [{ id: true }],
    backfills: [
      { table_name: "authz_decisions" },
      { table_name: "egress_accesses" },
      { table_name: "egress_denials" },
      { table_name: "inbound_events" },
      { table_name: "launch_plans" },
      { table_name: "receipts" },
      { table_name: "tool_call_audits" },
    ],
  };

  test("a start that waits too long on a write of the last table it locks is busy, leaves nothing started, and the next start begins again from the first table", async () => {
    await notStarted();
    const writer = await open((client) =>
      client.query("LOCK TABLE egress_accesses IN ROW EXCLUSIVE MODE").then(),
    );
    try {
      expect(await startAuditExport(db)).toBe("busy");
      expect(await startedState()).toEqual({ start: [], backfills: [] });
      const meanwhile = randomUUID();
      await pool.query(RECEIPT, [meanwhile]);
      expect(await marks("receipts")).toEqual([]);
    } finally {
      await writer.end("COMMIT");
    }
    expect(await startAuditExport(db)).toBe("started");
    expect(await startedState()).toEqual(ALL_STARTED);
  });

  test("a start caught in a deadlock with a transaction writing the tables in the other order is busy and leaves nothing started, and that transaction goes on", async () => {
    await notStarted();
    const writer = await open((client) =>
      client.query("LOCK TABLE egress_accesses IN ROW EXCLUSIVE MODE").then(),
    );
    const written = randomUUID();
    try {
      const starting = startAuditExport(db);
      await waitForLockWaiters(1);
      // The start holds receipts and waits on egress_accesses; the writer
      // now waits on receipts.
      const writing = writer.query(RECEIPT, [written]);
      expect(await starting).toBe("busy");
      await writing;
    } finally {
      await writer.end("COMMIT");
    }
    expect(await startedState()).toEqual({ start: [], backfills: [] });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM receipts WHERE id = $1",
          [written],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
    expect(await startAuditExport(db)).toBe("started");
    expect(await startedState()).toEqual(ALL_STARTED);
  });

  test("a start caught in a deadlock with a transaction that began waiting on it first, writing the tables in the other order, is busy and leaves nothing started, and that transaction goes on", async () => {
    await notStarted();
    const writer = await open((client) =>
      client.query("LOCK TABLE egress_accesses IN ROW EXCLUSIVE MODE").then(),
    );
    // Another write holds a table between, so the start stops there and the
    // writer is the first of the two to wait on the other.
    const between = await open((client) =>
      client.query("LOCK TABLE authz_decisions IN ROW EXCLUSIVE MODE").then(),
    );
    const written = randomUUID();
    let starting: Promise<"started" | "busy">;
    let writing: Promise<unknown>;
    try {
      starting = startAuditExport(db);
      await waitForLockWaiters(1);
      // The start holds receipts and waits on authz_decisions; the writer
      // now waits on receipts.
      writing = writer.query(RECEIPT, [written]);
      await waitForLockWaiters(2);
    } finally {
      // The start goes on to egress_accesses, which the writer holds.
      await between.end("COMMIT");
    }
    try {
      expect(await starting).toBe("busy");
      await writing;
    } finally {
      await writer.end("COMMIT");
    }
    expect(await startedState()).toEqual({ start: [], backfills: [] });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM receipts WHERE id = $1",
          [written],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
    expect(await startAuditExport(db)).toBe("started");
    expect(await startedState()).toEqual(ALL_STARTED);
  });

  test("a row written after the start's transaction began, and before it took the table, is left to the backlog, which reads up to when the table was taken", async () => {
    await notStarted();
    const starting = await open((client) => client.query("SELECT 1").then());
    const late = randomUUID();
    try {
      await pool.query(DECISION, [late]);
      await starting.query("SELECT audit_export_start('authz_decisions')", []);
    } catch (error) {
      await starting.end("ROLLBACK");
      throw error;
    }
    await starting.end("COMMIT");
    expect(await marks("authz_decisions")).toEqual([]);
    let calls = 0;
    while (
      !(
        await markAuditExportBacklog(db, {
          table: "authz_decisions",
          maxRows: 100,
        })
      ).done
    ) {
      calls += 1;
      if (calls > 100) throw new Error("the backlog never ends");
    }
    expect((await marks("authz_decisions")).map(({ id }) => id)).toContain(
      late,
    );
    expect(await startAuditExport(db)).toBe("started");
    expect(await startedState()).toEqual(ALL_STARTED);
  });

  test("a row written before the start by a transaction still open is not lost: the start waits for it, starts nothing until it commits, and the backlog marks it once it does", async () => {
    await notStarted();
    const late = randomUUID();
    const writer = await open((client) =>
      client.query(DECISION, [late]).then(),
    );
    let starting: Promise<"started" | "busy">;
    try {
      starting = startAuditExport(db);
      await waitForLockWaiters(1);
      expect(await startedState()).toEqual({ start: [], backfills: [] });
    } finally {
      await writer.end("COMMIT");
    }
    expect(await starting).toBe("started");
    expect(await startedState()).toEqual(ALL_STARTED);
    expect(await marks("authz_decisions")).toEqual([]);
    let calls = 0;
    while (
      !(
        await markAuditExportBacklog(db, {
          table: "authz_decisions",
          maxRows: 100,
        })
      ).done
    ) {
      calls += 1;
      if (calls > 100) throw new Error("the backlog never ends");
    }
    expect((await marks("authz_decisions")).map(({ id }) => id)).toContain(
      late,
    );
  });
});
