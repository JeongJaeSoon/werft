import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  AUDIT_RETENTION_DEFAULT_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { APP_ROLE, ensureAppRole } from "./app-role.ts";
import type { Database } from "./queries.ts";
import { useLaunchPlan } from "./scheduler/launch-plans.ts";
import * as schema from "./schema.ts";
import { auditExportProof } from "./sessions/audit-export-key.ts";
import {
  AUDIT_EXPORT_TABLES,
  markAuditExportBacklog,
  startAuditExport,
} from "./sessions/audit-exports.ts";
import { recordLaunch } from "./sessions/launch-record-writes.ts";

const APP_PASSWORD = randomBytes(18).toString("base64url");
const INSUFFICIENT_PRIVILEGE = "42501";
const AUDIT_TABLES = ["authz_decisions", "tool_call_audits"] as const;
// An hour past a number of days, in hours.
const justPast = (days: number) => days * 24 + 1;

// The first database of a process pays for every migration.
beforeAll(async () => {
  const first = await migratedPGlite();
  await first.close();
}, 60_000);

let open: PGlite[] = [];
afterEach(async () => {
  await Promise.all(open.map((db) => db.close()));
  open = [];
});
const database = async () => {
  const db = await migratedPGlite();
  open.push(db);
  return db;
};
const prepared = async () => {
  const db = await database();
  await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
  return db;
};

/** What the apps' role gets from `run`. */
const asApps = async <T>(db: PGlite, run: () => Promise<T>): Promise<T> => {
  await db.query(`SET ROLE ${APP_ROLE}`);
  try {
    return await run();
  } finally {
    await db.query("RESET ROLE");
  }
};
/** The SQLSTATE a statement ends with when the apps' role runs it; null when it ran. */
const refusal = (db: PGlite, statement: string) =>
  asApps(db, () =>
    db.query(statement).then(
      () => null,
      (error: { code?: string }) => error.code ?? String(error),
    ),
  );
const count = async (db: PGlite, text: string, values: unknown[] = []) => {
  const result = await db.query<{ n: number }>(text, values);
  return result.rows[0]?.n;
};

const workspace = async (db: PGlite, settings: Record<string, unknown>) => {
  const made = await db.query<{ id: string }>(
    "INSERT INTO workspaces (id, slug, name, settings) VALUES (gen_random_uuid(), 'ws-' || gen_random_uuid()::text, 'Acme', $1) RETURNING id",
    [JSON.stringify(settings)],
  );
  return made.rows[0]?.id ?? "";
};
const INSERT = {
  authz_decisions:
    "INSERT INTO authz_decisions (id, at, owner_id, workspace_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id) VALUES (gen_random_uuid(), now() - make_interval(hours => $1::int), 'owner', $2, '{\"kind\":\"api\"}', 'session.read', 'session', 'deny', 'role', 'v1', 'req') RETURNING id",
  tool_call_audits:
    "INSERT INTO tool_call_audits (at, workspace_id, owner_id, session_id, turn_id, attempt_id, call_key, phase, tool_name, decision, basis, source, record_version) VALUES (now() - make_interval(hours => $1::int), $2, 'owner', gen_random_uuid(), 1, 'att_1', gen_random_uuid()::text, 'decided', 'Bash', 'allow', 'trusted_tool', 'worker_report', 1) RETURNING id",
} as const;
const row = async (
  db: PGlite,
  table: (typeof AUDIT_TABLES)[number],
  workspaceId: string | null,
  ageHours: number,
) => {
  const made = await db.query<{ id: string }>(INSERT[table], [
    ageHours,
    workspaceId,
  ]);
  return made.rows[0]?.id ?? "";
};
const receipt = (db: PGlite) =>
  db.query(
    "INSERT INTO receipts (id, owner_id, operation, target_ref) VALUES (gen_random_uuid(), 'owner', 'set_audit_retention', '{}')",
  );

const egressDenial = async (db: PGlite) => {
  // Its session and attempt are not under test.
  await db.query("SET session_replication_role = replica");
  await db.query(
    "INSERT INTO egress_denials (id, session_id, attempt_id, host, port, created_at) VALUES (gen_random_uuid(), gen_random_uuid(), 'att_1', 'refused.invalid', 443, now() - make_interval(hours => $1::int))",
    [justPast(AUDIT_RETENTION_DEFAULT_DAYS)],
  );
  await db.query("RESET session_replication_role");
};

describe("audit rows and the role the apps connect as", () => {
  test.each([...AUDIT_TABLES, "receipts", "egress_denials"] as const)(
    "a row of %s is not its to delete, though it reads and writes there",
    async (table) => {
      const db = await prepared();
      if (table === "receipts") await receipt(db);
      else if (table === "egress_denials") await egressDenial(db);
      else await row(db, table, null, justPast(AUDIT_RETENTION_DEFAULT_DAYS));
      expect(await refusal(db, `DELETE FROM ${table}`)).toBe(
        INSUFFICIENT_PRIVILEGE,
      );
      expect(await count(db, `SELECT count(*)::int AS n FROM ${table}`)).toBe(
        1,
      );
      expect(
        (
          await db.query(
            "SELECT has_table_privilege($1, $2, 'SELECT') AS reads, has_table_privilege($1, $2, 'INSERT') AS writes, has_table_privilege($1, $2, 'DELETE') AS deletes, has_table_privilege($1, $2, 'TRUNCATE') AS truncates",
            [APP_ROLE, `public.${table}`],
          )
        ).rows[0],
      ).toEqual({
        reads: true,
        writes: true,
        deletes: false,
        truncates: false,
      });
    },
  );

  test("a receipt is still its to settle: what became of it, its result, its error and when", async () => {
    const db = await prepared();
    await receipt(db);
    expect(
      await refusal(
        db,
        `UPDATE receipts SET status = 'failed', result = coalesce(result, '{}') || '{"failure":"x"}', error = '{"code":"BACKEND_UNAVAILABLE"}', updated_at = now()`,
      ),
    ).toBeNull();
  });

  test.each([
    "id",
    "owner_id",
    "operation",
    "target_ref",
    "created_at",
    "actor",
    "request_id",
  ])("the %s of a receipt is not its to change", async (column) => {
    const db = await prepared();
    await receipt(db);
    expect(await refusal(db, `UPDATE receipts SET ${column} = ${column}`)).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("the columns of a receipt it may change are the settling four, whatever an earlier run or a hand left it", async () => {
    const db = await database();
    await db.query(`CREATE ROLE ${APP_ROLE}`);
    await db.query(`GRANT UPDATE ON receipts TO ${APP_ROLE}`);
    await db.query(
      `GRANT UPDATE (operation, created_at) ON receipts TO ${APP_ROLE}`,
    );
    const updatable = async () =>
      (
        await db.query<{ name: string }>(
          "SELECT attname::text AS name FROM pg_attribute WHERE attrelid = 'public.receipts'::regclass AND attnum > 0 AND NOT attisdropped AND has_column_privilege($1, attrelid, attnum, 'UPDATE') ORDER BY 1",
          [APP_ROLE],
        )
      ).rows.map(({ name }) => name);
    expect(await updatable()).toContain("operation");
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(await updatable()).toEqual([
      "error",
      "result",
      "status",
      "updated_at",
    ]);
    expect(
      (
        await db.query(
          "SELECT has_table_privilege($1, 'public.receipts', 'UPDATE') AS whole",
          [APP_ROLE],
        )
      ).rows[0],
    ).toEqual({ whole: false });
  });

  test("the retention functions are its to run and no other role's", async () => {
    const db = await prepared();
    await db.query("CREATE ROLE someone_else");
    for (const table of AUDIT_TABLES) {
      expect(
        (
          await db.query(
            "SELECT has_function_privilege($1, $3, 'EXECUTE') AS apps, has_function_privilege($2, $3, 'EXECUTE') AS another",
            [APP_ROLE, "someone_else", `public.${table}_expire(integer)`],
          )
        ).rows[0],
        table,
      ).toEqual({ apps: true, another: false });
    }
  });

  test.each([...AUDIT_TABLES])(
    "as that role, the old retention function of %s returns no row and deletes none, past the floor, the default or any setting",
    async (table) => {
      const db = await prepared();
      const atFloor = await workspace(db, {
        audit_retention_days: AUDIT_RETENTION_MIN_DAYS,
      });
      // Written past the API, which refuses a value under the floor.
      const underFloor = await workspace(db, { audit_retention_days: 1 });
      const made = [
        await row(db, table, atFloor, justPast(AUDIT_RETENTION_MIN_DAYS)),
        await row(db, table, underFloor, justPast(AUDIT_RETENTION_MIN_DAYS)),
        await row(db, table, null, justPast(AUDIT_RETENTION_DEFAULT_DAYS)),
        await row(db, table, null, justPast(AUDIT_RETENTION_DEFAULT_DAYS * 4)),
      ].sort();
      const returned = await asApps(db, () =>
        db.query(`SELECT id FROM ${table}_expire(100) AS id`),
      );
      expect(returned.rows).toEqual([]);
      expect(
        (await db.query<{ id: string }>(`SELECT id FROM ${table}`)).rows
          .map(({ id }) => id)
          .sort(),
      ).toEqual(made);
    },
  );

  test("the count of a read is not its to delete or to truncate, though it adds one and counts it up", async () => {
    const db = await prepared();
    const add = (count: number) =>
      `INSERT INTO authz_decision_repeats (decision_id, read_key, window_start, count) VALUES (gen_random_uuid(), sha256(gen_random_uuid()::text::bytea), date_trunc('hour', now()), ${count})`;
    expect(await refusal(db, add(2))).toBeNull();
    expect(
      await refusal(db, "UPDATE authz_decision_repeats SET count = count + 1"),
    ).toBeNull();
    for (const statement of [
      "DELETE FROM authz_decision_repeats",
      "TRUNCATE authz_decision_repeats",
    ]) {
      expect(await refusal(db, statement), statement).toBe(
        INSUFFICIENT_PRIVILEGE,
      );
    }
    expect(
      (await db.query("SELECT count::int AS count FROM authz_decision_repeats"))
        .rows,
    ).toEqual([{ count: 3 }]);
  });

  test("under the release before, whose migrations made no table of counts, the run prepares the role all the same", async () => {
    const db = await database();
    await db.query("DROP TABLE authz_decision_repeats");
    await ensureAppRole(db, {
      role: APP_ROLE,
      password: randomBytes(18).toString("base64url"),
    });
    expect(await refusal(db, "DELETE FROM receipts")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await refusal(db, "DELETE FROM authz_decisions")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("a deletion record once applied is not its to unmark, though it marks one and finds one marked", async () => {
    const db = await prepared();
    const mark =
      "INSERT INTO applied_deletion_records (record_id) VALUES ('memory/one') ON CONFLICT DO NOTHING RETURNING record_id";
    expect(await refusal(db, mark)).toBeNull();
    for (const statement of [
      "DELETE FROM applied_deletion_records",
      "UPDATE applied_deletion_records SET record_id = 'memory/two'",
    ]) {
      expect(await refusal(db, statement), statement).toBe(
        INSUFFICIENT_PRIVILEGE,
      );
    }
    expect((await asApps(db, () => db.query(mark))).rows).toEqual([]);
  });

  test("an egress access is not its to delete, though it reads, writes and adds counts there", async () => {
    const db = await prepared();
    expect(await refusal(db, "DELETE FROM egress_accesses")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(
      (
        await db.query(
          "SELECT has_table_privilege($1, 'public.egress_accesses', 'SELECT') AS reads, has_table_privilege($1, 'public.egress_accesses', 'INSERT') AS writes, has_table_privilege($1, 'public.egress_accesses', 'UPDATE') AS updates, has_table_privilege($1, 'public.egress_accesses', 'DELETE') AS deletes",
          [APP_ROLE],
        )
      ).rows[0],
    ).toEqual({ reads: true, writes: true, updates: true, deletes: false });
  });

  test("an inbound event is not its to delete, and settles once", async () => {
    const db = await prepared();
    await db.query(
      "INSERT INTO inbound_events (id, workspace_id, agent_id, source, kind, dedupe_key, target_kind, facts) VALUES ($1, $2, $3, 'slack', 'slack_reply', 'k', 'none', '{}')",
      [randomUUID(), randomUUID(), randomUUID()],
    );
    const settle =
      "UPDATE inbound_events SET state = 'dropped', reason = 'expired', settled_at = now()";
    expect(await refusal(db, "DELETE FROM inbound_events")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await refusal(db, settle)).toBeNull();
    // The trigger's own refusal, which a right cannot lift.
    expect(await refusal(db, settle)).toBe("P0001");
  });

  test("an egress request row is not its to delete or rewrite; only how it ended is filled in", async () => {
    const db = await prepared();
    // Its session and attempt are not under test.
    await db.query("SET session_replication_role = replica");
    await db.query(
      "INSERT INTO egress_requests (id, workspace_id, agent_id, session_id, attempt_id, connection_id, method, host, port, path) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'att_1', gen_random_uuid(), 'GET', 'api.example.invalid', 443, '/')",
    );
    await db.query("RESET session_replication_role");
    for (const statement of [
      "DELETE FROM egress_requests",
      "UPDATE egress_requests SET path = '/other'",
      "UPDATE egress_requests SET key_subject = 'workspace', key_version = 1",
    ]) {
      expect([statement, await refusal(db, statement)]).toEqual([
        statement,
        INSUFFICIENT_PRIVILEGE,
      ]);
    }
    expect(
      await refusal(
        db,
        "UPDATE egress_requests SET ended_at = now(), status = 200, bytes_sent = 1, bytes_received = 1, end_reason = 'done'",
      ),
    ).toBeNull();
  });

  test("under the release before, whose migrations made no such function, a table stays its to delete until the function is there; a receipt never is", async () => {
    const db = await database();
    await db.query("DROP FUNCTION authz_decisions_expire(integer)");
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(await refusal(db, "DELETE FROM authz_decisions")).toBeNull();
    expect(await refusal(db, "DELETE FROM tool_call_audits")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await refusal(db, "DELETE FROM receipts")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("under a release before the one that keeps audit rows, whose reconciler still deletes egress refusals, they stay its to delete until the function carries the mark", async () => {
    const db = await database();
    await db.query(
      "COMMENT ON FUNCTION authz_decisions_expire(integer) IS NULL",
    );
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(await refusal(db, "DELETE FROM egress_denials")).toBeNull();
    expect(await refusal(db, "DELETE FROM authz_decisions")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    // The mark is the kept-rows migration's own text.
    await db.query(
      "COMMENT ON FUNCTION authz_decisions_expire(integer) IS 'audit rows kept: deletes nothing'",
    );
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(await refusal(db, "DELETE FROM egress_denials")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("going back to that release gives the right back: its own run grants every table again", async () => {
    const db = await prepared();
    // What the file of the release before runs, and no more.
    await db.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
    );
    expect(await refusal(db, "DELETE FROM authz_decisions")).toBeNull();
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(await refusal(db, "DELETE FROM authz_decisions")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });
});

describe("the marks of audit rows not yet exported and the role the apps connect as", () => {
  // For a run of the role step after the first; made as the test runs.
  const laterRunWord = randomBytes(18).toString("base64url");
  const marks = async (db: PGlite) =>
    (
      await db.query<{ id: string; version: string }>(
        "SELECT row_id::text AS id, version::text AS version FROM audit_export_marks ORDER BY version",
      )
    ).rows;
  // What the reconciler reads from its file, and the migrate step puts here.
  const EXPORT_KEY = randomBytes(32).toString("hex");
  const keyed = async () => {
    const db = await prepared();
    await db.query(
      "INSERT INTO werft_private.audit_export_key (value) VALUES ($1)",
      [EXPORT_KEY],
    );
    return db;
  };
  const confirm = (
    db: PGlite,
    rows: { id: string; version: string }[],
    key = EXPORT_KEY,
  ) => {
    const now = new Date().toISOString();
    const text = JSON.stringify({
      object_key: `audit-log/${crypto.randomUUID()}`,
      version_id: "v1",
      sha256: "sha",
      table: "receipts",
      workspace_id: null,
      first_at: now,
      last_at: now,
      rows,
    });
    return db.query<{ cleared: number | null }>(
      "SELECT audit_export_confirm($1, $2) AS cleared",
      [text, auditExportProof(key, "confirm", text)],
    );
  };
  // An installation whose owner has turned the export on.
  const started = async () => {
    const db = await keyed();
    await startAuditExport(drizzle(db, { schema }) as unknown as Database);
    return db;
  };

  test.each([
    "INSERT INTO audit_export_marks (table_name, row_id, version) VALUES ('receipts', gen_random_uuid(), nextval('audit_export_version_seq'))",
    "UPDATE audit_export_marks SET version = version + 1",
    "DELETE FROM audit_export_marks",
    "INSERT INTO audit_export_bundles (object_key, version_id, sha256, table_name, row_count, first_at, last_at) VALUES ('k', 'v', 's', 'receipts', 1, now(), now())",
    "UPDATE audit_export_bundles SET row_count = row_count",
    "DELETE FROM audit_export_bundles",
    "TRUNCATE audit_export_marks",
    "SELECT setval('audit_export_version_seq', 1)",
    "DELETE FROM audit_export_start",
    "UPDATE audit_export_start SET started_at = now()",
    "TRUNCATE audit_export_start",
    "UPDATE audit_export_backfills SET after_id = gen_random_uuid()",
    "UPDATE audit_export_backfills SET done_at = now()",
    "DELETE FROM audit_export_backfills",
    "INSERT INTO audit_export_backfills (table_name, through_at, done_at) VALUES ('receipts_x', now(), now())",
    "SELECT 1 FROM audit_export_backfills FOR UPDATE",
    "SELECT value FROM werft_private.audit_export_key",
    "UPDATE werft_private.audit_export_key SET value = 'x'",
    "SELECT werft_private.audit_export_proof('confirm', 'x')",
  ])("%s is not its to run", async (statement) => {
    const db = await started();
    await receipt(db);
    await confirm(db, [{ id: crypto.randomUUID(), version: "1" }]);
    expect(await refusal(db, statement)).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await marks(db)).toHaveLength(1);
    expect(
      await count(db, "SELECT count(*)::int AS n FROM audit_export_bundles"),
    ).toBe(1);
    expect(
      await count(db, "SELECT count(*)::int AS n FROM audit_export_start"),
    ).toBe(1);
    expect(
      await count(
        db,
        "SELECT count(*)::int AS n FROM audit_export_backfills WHERE after_id IS NULL AND done_at IS NULL",
      ),
    ).toBe(AUDIT_EXPORT_TABLES.length);
  });

  test("starting is not its to write by hand: a start it made would leave the rows from before unread", async () => {
    const db = await prepared();
    expect(
      await refusal(
        db,
        "INSERT INTO audit_export_start (started_at) VALUES (now())",
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    await asApps(db, () => receipt(db));
    expect(await marks(db)).toEqual([]);
  });

  test("it reads the four tables, and writes no column of the marks", async () => {
    const db = await prepared();
    for (const statement of [
      "SELECT * FROM audit_export_marks",
      "SELECT * FROM audit_export_bundles",
      "SELECT * FROM audit_export_start",
      "SELECT * FROM audit_export_backfills",
    ])
      expect(await refusal(db, statement), statement).toBeNull();
    // Given on columns alone, as well as on the table; the next run takes both.
    await db.query(
      `GRANT INSERT (table_name, row_id, version), UPDATE (marked_at) ON audit_export_marks TO ${APP_ROLE}`,
    );
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    const { rows } = await db.query(
      "SELECT has_any_column_privilege($1, 'audit_export_marks', 'INSERT') AS insert, has_any_column_privilege($1, 'audit_export_marks', 'UPDATE') AS update, has_table_privilege($1, 'audit_export_marks', 'DELETE') AS delete",
      [APP_ROLE],
    );
    expect(rows).toEqual([{ insert: false, update: false, delete: false }]);
  });

  test("an audit row it writes and settles is marked all the same, by the trigger's owner", async () => {
    const db = await started();
    await asApps(db, () => receipt(db));
    const [written] = await marks(db);
    expect(
      await refusal(db, "UPDATE receipts SET status = 'succeeded'"),
    ).toBeNull();
    const [settled, ...others] = await marks(db);
    expect(others).toEqual([]);
    expect(settled?.id).toBe(written?.id ?? "");
    expect(BigInt(settled?.version ?? 0)).toBeGreaterThan(
      BigInt(written?.version ?? 0),
    );
  });

  test("a read's count it raises marks the read's decision row again, by the trigger's owner, though the mark is not its to change", async () => {
    const db = await started();
    const decisionId = crypto.randomUUID();
    await asApps(db, async () => {
      await db.query(
        "INSERT INTO authz_decisions (id, at, owner_id, workspace_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id, ordinary_allow) VALUES ($1, now(), 'owner', gen_random_uuid(), '{\"kind\":\"api\"}', 'session.read', 'session', 'allow', 'ok', 'v1', 'req', true)",
        [decisionId],
      );
      await db.query(
        "INSERT INTO authz_decision_repeats (decision_id, read_key, window_start, count) VALUES ($1::text::uuid, sha256($1::text::bytea), date_trunc('hour', now()), 1)",
        [decisionId],
      );
    });
    const [written] = await marks(db);
    expect(written?.id).toBe(decisionId);
    expect(
      await refusal(
        db,
        "UPDATE authz_decision_repeats SET count = count + 1, last_at = now()",
      ),
    ).toBeNull();
    const [counted, ...others] = await marks(db);
    expect(others).toEqual([]);
    expect(counted?.id).toBe(decisionId);
    expect(BigInt(counted?.version ?? 0)).toBeGreaterThan(
      BigInt(written?.version ?? 0),
    );
  });

  test("[보안] on a connection of a process without the export's key, a confirmation is refused and the mark stays; with the key it goes through", async () => {
    const db = await started();
    await asApps(db, () => receipt(db));
    const held = await marks(db);
    expect(held).toHaveLength(1);
    const refused = await asApps(db, () =>
      confirm(db, held, randomBytes(32).toString("hex")).then(
        () => null,
        (error: { code?: string }) => error.code,
      ),
    );
    expect(refused).toBe("WX001");
    expect(await marks(db)).toEqual(held);
    expect(
      await count(db, "SELECT count(*)::int AS n FROM audit_export_bundles"),
    ).toBe(0);
    const { rows } = await asApps(db, () => confirm(db, held));
    expect(rows).toEqual([{ cleared: 1 }]);
  });

  test("starting, marking the rows from before and confirming are its to run and no other role's: it starts the export, marks a receipt from before, and takes the mark down with the bundle recorded", async () => {
    const db = await keyed();
    await db.query("CREATE ROLE someone_else");
    expect(
      (
        await db.query(
          "SELECT p.proname::text AS name, has_function_privilege($1, p.oid, 'EXECUTE') AS apps, has_function_privilege($2, p.oid, 'EXECUTE') AS another FROM pg_proc p WHERE p.proname IN ('audit_export_backlog', 'audit_export_confirm', 'audit_export_key_matches', 'audit_export_mark', 'audit_export_proof', 'audit_export_start') ORDER BY 1",
          [APP_ROLE, "someone_else"],
        )
      ).rows,
    ).toEqual([
      { name: "audit_export_backlog", apps: true, another: false },
      { name: "audit_export_confirm", apps: true, another: false },
      { name: "audit_export_key_matches", apps: true, another: false },
      { name: "audit_export_mark", apps: true, another: false },
      { name: "audit_export_proof", apps: false, another: false },
      { name: "audit_export_start", apps: true, another: false },
    ]);
    await receipt(db);
    const apps = drizzle(db, { schema }) as unknown as Database;
    await asApps(db, () => startAuditExport(apps));
    expect(
      await count(db, "SELECT count(*)::int AS n FROM audit_export_backfills"),
    ).toBe(AUDIT_EXPORT_TABLES.length);
    expect(
      await asApps(db, () =>
        markAuditExportBacklog(apps, { table: "receipts", maxRows: 10 }),
      ),
    ).toEqual({ marked: 1, done: true });
    const fromBefore = await marks(db);
    expect(fromBefore).toHaveLength(1);
    await asApps(db, () => confirm(db, fromBefore));
    expect(await marks(db)).toEqual([]);
    await receipt(db);
    const held = await marks(db);
    const { rows } = await asApps(db, () => confirm(db, held));
    expect(rows).toEqual([{ cleared: 1 }]);
    expect(await marks(db)).toEqual([]);
    expect(
      await count(db, "SELECT count(*)::int AS n FROM audit_export_bundles"),
    ).toBe(2);
  });

  test("under the release before, whose migrations made none of this, the run goes through and the other audit tables keep their rule", async () => {
    const db = await database();
    for (const table of AUDIT_EXPORT_TABLES)
      await db.query(
        `DROP TRIGGER ${table}_audit_export_mark ON public.${table}`,
      );
    await db.query(
      "DROP TABLE audit_export_marks, audit_export_bundles, audit_export_backfills, audit_export_start",
    );
    await db.query("DROP SEQUENCE audit_export_version_seq");
    await db.query("DROP SCHEMA werft_private CASCADE");
    // Nor any egress access or request record: they came after that release.
    await db.query("DROP TABLE egress_accesses, egress_requests");
    await ensureAppRole(db, { role: APP_ROLE, password: laterRunWord });
    expect(await refusal(db, "DELETE FROM receipts")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("going back to that release gives the rights back, and the next run takes them again", async () => {
    const db = await prepared();
    // What the file of the release before runs, and no more.
    await db.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
    );
    await db.query(
      `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${APP_ROLE}`,
    );
    expect(await refusal(db, "DELETE FROM audit_export_marks")).toBeNull();
    // The export's key is in a schema that file does not know.
    for (const statement of [
      "SELECT value FROM werft_private.audit_export_key",
      "SELECT werft_private.audit_export_proof('confirm', 'x')",
    ])
      expect(await refusal(db, statement), statement).toBe(
        INSUFFICIENT_PRIVILEGE,
      );
    // Nor is the confirmation that took no proof there for it to grant.
    expect(
      await refusal(
        db,
        "SELECT audit_export_confirm('k', 'v', 's', 'receipts', NULL, now(), now(), '[]')",
      ),
    ).toBe("42883");
    await ensureAppRole(db, { role: APP_ROLE, password: laterRunWord });
    expect(await refusal(db, "DELETE FROM audit_export_marks")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });
});

describe("what the role stored for itself", () => {
  const settings = (db: PGlite) =>
    count(
      db,
      "SELECT count(*)::int AS n FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = $1",
      [APP_ROLE],
    );

  test("a setting it stored, for every database or for one, and a connection limit are put back by the next run", async () => {
    const db = await prepared();
    // A role may set its own defaults: every connection of the apps would
    // then start read-only, or with a timeout no statement meets.
    expect(
      await refusal(
        db,
        `ALTER ROLE ${APP_ROLE} SET default_transaction_read_only = on`,
      ),
    ).toBeNull();
    expect(
      await refusal(
        db,
        `ALTER ROLE ${APP_ROLE} IN DATABASE "${(await db.query<{ name: string }>("SELECT current_database()::text AS name")).rows[0]?.name}" SET statement_timeout = '1ms'`,
      ),
    ).toBeNull();
    await db.query(`ALTER ROLE ${APP_ROLE} CONNECTION LIMIT 1`);
    expect(await settings(db)).toBe(2);

    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(await settings(db)).toBe(0);
    expect(
      await count(
        db,
        "SELECT rolconnlimit AS n FROM pg_roles WHERE rolname = $1",
        [APP_ROLE],
      ),
    ).toBe(-1);
  });

  test("another role's settings are left as they are", async () => {
    const db = await prepared();
    await db.query("CREATE ROLE someone_else");
    await db.query("ALTER ROLE someone_else SET statement_timeout = '5s'");
    await ensureAppRole(db, { role: APP_ROLE, password: APP_PASSWORD });
    expect(
      await count(
        db,
        "SELECT count(*)::int AS n FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'someone_else'",
      ),
    ).toBe(1);
  });
});

describe("the book of Slack uninstall deletes and the role the apps connect as", () => {
  /** A booking, its install and workspace not under test. */
  const booking = async (db: PGlite) => {
    await db.query("SET session_replication_role = replica");
    await db.query(
      "INSERT INTO slack_uninstall_purges (workspace_id, installation_id, revoked_at, purge_after, due_at) VALUES (gen_random_uuid(), gen_random_uuid(), now(), now(), now())",
    );
    await db.query("RESET session_replication_role");
  };
  const rows = (db: PGlite) =>
    count(db, "SELECT count(*)::int AS n FROM slack_uninstall_purges");

  test("a booking is its to read, write and settle, and none to delete", async () => {
    const db = await prepared();
    await booking(db);
    expect(await refusal(db, "DELETE FROM slack_uninstall_purges")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(
      await refusal(
        db,
        "UPDATE slack_uninstall_purges SET finished_at = now(), counts = '{\"outbox\": 1}'",
      ),
    ).toBeNull();
    expect(await rows(db)).toBe(1);
  });

  test("a delete is refused whoever runs it", async () => {
    const db = await database();
    await booking(db);
    await expect(
      db.query("DELETE FROM slack_uninstall_purges"),
    ).rejects.toThrow("slack_uninstall_purges keeps its rows");
    expect(await rows(db)).toBe(1);
  });
});

describe("launch plans and the role the apps connect as", () => {
  const OPEN = (outcome: "launch" | "hold" = "launch") =>
    outcome === "launch"
      ? "INSERT INTO launch_plans (session_id, outcome, level, runtime, decided_by, installed_standard, installed_highest) VALUES (gen_random_uuid(), 'launch', 'standard', 'standard', 'agent_setting', true, false) RETURNING id"
      : "INSERT INTO launch_plans (session_id, outcome, level, deviation, decided_by, installed_standard, installed_highest) VALUES (gen_random_uuid(), 'hold', 'highest', 'highest_unavailable', 'installation', true, false) RETURNING id";
  /** A plan whose session is not under test, written as its writer would. */
  const plan = async (db: PGlite, outcome: "launch" | "hold" = "launch") => {
    await db.query("SET session_replication_role = replica");
    const made = await db.query<{ id: string }>(OPEN(outcome));
    await db.query("RESET session_replication_role");
    return made.rows[0]?.id ?? "";
  };
  const filled = (db: PGlite, id: string) =>
    db
      .query<{ worker_launch_id: string | null; superseded: boolean }>(
        "SELECT worker_launch_id, superseded_at IS NOT NULL AS superseded FROM launch_plans WHERE id = $1",
        [id],
      )
      .then((result) => result.rows[0]);
  const RAISED = "P0001";
  const CHECK_VIOLATION = "23514";
  /** The columns the trigger lets a plan fill in once, read off its body. */
  const fillOnceColumns = async (db: PGlite) => {
    const { rows } = await db.query<{ source: string }>(
      "SELECT prosrc AS source FROM pg_proc WHERE proname = 'launch_plans_fill_once'",
    );
    const list = /filled CONSTANT text\[\] := ARRAY\[([^\]]+)\]/.exec(
      rows[0]?.source ?? "",
    )?.[1];
    return [...(list ?? "").matchAll(/'(\w+)'/g)].map((match) =>
      String(match[1]),
    );
  };

  test("a plan is not its to delete, though it reads and writes there; it may update only the columns a plan fills in", async () => {
    const db = await prepared();
    await plan(db);
    expect(await refusal(db, "DELETE FROM launch_plans")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await count(db, "SELECT count(*)::int AS n FROM launch_plans")).toBe(
      1,
    );
    expect(
      (
        await db.query(
          "SELECT has_table_privilege($1, 'public.launch_plans', 'SELECT') AS reads, has_table_privilege($1, 'public.launch_plans', 'INSERT') AS writes, has_table_privilege($1, 'public.launch_plans', 'UPDATE') AS updates, has_table_privilege($1, 'public.launch_plans', 'DELETE') AS deletes, has_table_privilege($1, 'public.launch_plans', 'TRUNCATE') AS truncates",
          [APP_ROLE],
        )
      ).rows[0],
    ).toEqual({
      reads: true,
      writes: true,
      updates: false,
      deletes: false,
      truncates: false,
    });
    const fillOnce = await fillOnceColumns(db);
    expect(fillOnce.length).toBeGreaterThan(2);
    for (const column of fillOnce)
      expect(
        (
          await db.query(
            "SELECT has_column_privilege($1, 'public.launch_plans', $2, 'UPDATE') AS updates",
            [APP_ROLE, column],
          )
        ).rows[0],
        column,
      ).toEqual({ updates: true });
  });

  test("no column but the ones a plan fills in is the role's to update", async () => {
    const db = await prepared();
    const columns = await db.query<{ column_name: string; updates: boolean }>(
      "SELECT column_name, has_column_privilege($1, 'public.launch_plans', column_name, 'UPDATE') AS updates FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'launch_plans' ORDER BY column_name",
      [APP_ROLE],
    );
    expect(columns.rows.length).toBeGreaterThan(10);
    expect(
      columns.rows
        .filter((column) => column.updates)
        .map((column) => column.column_name),
    ).toEqual((await fillOnceColumns(db)).sort());
  });

  test("the role's own writes fill a plan in: the reservation's columns, then the claim's", async () => {
    const db = await prepared();
    const id = await plan(db);
    const apps = drizzle(db, { schema }) as unknown as Database;
    await asApps(db, async () => {
      await useLaunchPlan(
        apps,
        { id, runtime: "standard" },
        { executionId: "exec-1", generation: 1, image: "worker@sha256:abc" },
        {
          standard: true,
          highest: false,
          runtimeClassNames: { standard: "rc" },
        },
      );
      await recordLaunch(apps, {
        executionId: "exec-1",
        disk: "fresh",
        skills: [],
        mcp_servers: [],
      });
    });
    const { rows } = await db.query<Record<string, unknown>>(
      "SELECT generation, image, runtime_class_name, disk, launched_at IS NOT NULL AS launched FROM launch_plans WHERE id = $1",
      [id],
    );
    expect(rows[0]).toEqual({
      generation: 1,
      image: "worker@sha256:abc",
      runtime_class_name: "rc",
      disk: "fresh",
      launched: true,
    });
  });

  test.each([
    ["outcome", "'hold'"],
    ["level", "'highest'"],
    ["runtime", "'highest'"],
    ["deviation", "'standard_unavailable'"],
    ["decided_by", "'installation'"],
    ["agent_level", "'highest'"],
    ["installed_standard", "false"],
    ["installed_highest", "true"],
    ["installed_lowest", "'highest'"],
    ["session_id", "gen_random_uuid()"],
    ["created_at", "now()"],
  ])("what a plan decided is not its to change: %s", async (column, value) => {
    const db = await prepared();
    await plan(db);
    expect(
      await refusal(db, `UPDATE launch_plans SET ${column} = ${value}`),
    ).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("the launch a plan was used for is written once, and a second write is refused", async () => {
    const db = await prepared();
    const id = await plan(db);
    expect(
      await refusal(db, "UPDATE launch_plans SET worker_launch_id = 'exec-1'"),
    ).toBeNull();
    expect((await filled(db, id))?.worker_launch_id).toBe("exec-1");
    expect(
      await refusal(db, "UPDATE launch_plans SET worker_launch_id = 'exec-2'"),
    ).toBe(RAISED);
    expect(
      await refusal(db, "UPDATE launch_plans SET worker_launch_id = NULL"),
    ).toBe(RAISED);
    expect((await filled(db, id))?.worker_launch_id).toBe("exec-1");
  });

  test("the time a newer plan took its place is written once, and a second write is refused", async () => {
    const db = await prepared();
    const id = await plan(db);
    expect(
      await refusal(db, "UPDATE launch_plans SET superseded_at = now()"),
    ).toBeNull();
    expect((await filled(db, id))?.superseded).toBe(true);
    expect(
      await refusal(db, "UPDATE launch_plans SET superseded_at = now()"),
    ).toBe(RAISED);
    expect(
      await refusal(db, "UPDATE launch_plans SET superseded_at = NULL"),
    ).toBe(RAISED);
    expect((await filled(db, id))?.superseded).toBe(true);
  });

  test("a plan used for a launch is not replaced, and one replaced is not used", async () => {
    const db = await prepared();
    await plan(db);
    await refusal(db, "UPDATE launch_plans SET worker_launch_id = 'exec-1'");
    expect(
      await refusal(db, "UPDATE launch_plans SET superseded_at = now()"),
    ).toBe(CHECK_VIOLATION);
    const other = await prepared();
    await plan(other);
    await refusal(other, "UPDATE launch_plans SET superseded_at = now()");
    expect(
      await refusal(
        other,
        "UPDATE launch_plans SET worker_launch_id = 'exec-1'",
      ),
    ).toBe(CHECK_VIOLATION);
  });

  test("a plan that holds is never used for a launch", async () => {
    const db = await prepared();
    await plan(db, "hold");
    expect(
      await refusal(db, "UPDATE launch_plans SET worker_launch_id = 'exec-1'"),
    ).toBe(CHECK_VIOLATION);
  });

  test("not even the owner of the table changes what a plan decided", async () => {
    const db = await database();
    const id = await plan(db);
    await expect(
      db.query("UPDATE launch_plans SET level = 'highest' WHERE id = $1", [id]),
    ).rejects.toThrow("launch_plans changes only");
    await db.query(
      "UPDATE launch_plans SET worker_launch_id = 'exec-1' WHERE id = $1",
      [id],
    );
    await expect(
      db.query(
        "UPDATE launch_plans SET worker_launch_id = 'exec-2' WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow("worker_launch_id is set once");
  });

  test("under the release before, whose migrations made no such table, the run prepares the role all the same", async () => {
    const db = await database();
    await db.query("DROP TABLE launch_plans CASCADE");
    await ensureAppRole(db, {
      role: APP_ROLE,
      password: randomBytes(18).toString("base64url"),
    });
    expect(await refusal(db, "DELETE FROM receipts")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });
});

describe("the file compose runs", () => {
  const run = async (databaseUrl: string) => {
    const child = Bun.spawn(["bun", join(import.meta.dir, "app-role.ts")], {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        POSTGRES_APP_PASSWORD: APP_PASSWORD,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    return { code, stderr };
  };
  // Port 1 of this host: nothing listens, and a connection is refused at once.
  const NOWHERE = "postgresql://migrator@127.0.0.1:1/sessions";

  test("a DATABASE_URL that carries a parameter is refused before any connection: pg would read it over the limits this run sets", async () => {
    const refused = await run(`${NOWHERE}?options=-c%20statement_timeout%3D0`);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("DATABASE_URL must carry no parameters");
    expect(refused.stderr).not.toContain("ECONNREFUSED");
    // The control: without the parameter the same run goes on to connect.
    const connecting = await run(NOWHERE);
    expect(connecting.code).not.toBe(0);
    expect(connecting.stderr).not.toContain("must carry no parameters");
    expect(connecting.stderr).toContain("ECONNREFUSED");
  }, 30_000);
});
