import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  callerFor,
  type DecisionEntry,
  MEMORY_FILE_FIELDS,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresDecisionLog } from "../access-control/authz-decisions.ts";
import { recordEgressDenial } from "../index.ts";
import * as schema from "../schema.ts";
import { workerCredentials } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { auditExportProof } from "./audit-export-key.ts";
import {
  AUDIT_EXPORT_TABLES,
  type AuditExportTable,
  auditExportKeyMatches,
  confirmAuditExportBundle,
  markAuditExportBacklog,
  pickAuditExportBundle,
  startAuditExport,
} from "./audit-exports.ts";
import { recordEgressAccess } from "./egress-accesses.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

const KEY = randomBytes(32).toString("hex");
const OTHER_KEY = randomBytes(32).toString("hex");

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await client.query(
    "INSERT INTO werft_private.audit_export_key (value) VALUES ($1)",
    [KEY],
  );
});

afterEach(async () => {
  await client.close();
});

const one = async <T>(text: string, values: unknown[] = []): Promise<T> => {
  const { rows } = await client.query<T>(text, values);
  const [row] = rows;
  if (row === undefined) throw new Error(`no row: ${text}`);
  return row;
};

const workspace = async () =>
  (
    await one<{ id: string }>(
      "INSERT INTO workspaces (id, slug, name, settings) VALUES (gen_random_uuid(), 'ws-' || gen_random_uuid()::text, 'Acme', '{}') RETURNING id",
    )
  ).id;

// Each takes the row's workspace and how many hours ago it is dated.
const INSERT: Record<
  Exclude<
    AuditExportTable,
    "egress_denials" | "egress_accesses" | "launch_plans"
  >,
  string
> = {
  receipts:
    "INSERT INTO receipts (id, owner_id, operation, target_ref, created_at) VALUES (gen_random_uuid(), coalesce($1::text, 'owner'), 'set_audit_retention', '{}', now() - make_interval(hours => $2::int)) RETURNING id",
  authz_decisions:
    "INSERT INTO authz_decisions (id, at, owner_id, workspace_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id) VALUES (gen_random_uuid(), now() - make_interval(hours => $2::int), 'owner', $1::uuid, '{\"kind\":\"api\"}', 'session.read', 'session', 'deny', 'role', 'v1', 'req') RETURNING id",
  tool_call_audits:
    "INSERT INTO tool_call_audits (at, workspace_id, owner_id, session_id, turn_id, attempt_id, call_key, phase, tool_name, decision, basis, source, record_version) VALUES (now() - make_interval(hours => $2::int), $1::uuid, 'owner', gen_random_uuid(), 9007199254740993, 'att_1', gen_random_uuid()::text, 'decided', 'Bash', 'allow', 'trusted_tool', 'worker_report', 1) RETURNING id",
  // Its workspace is never null, so it is not one of PLAIN_TABLES.
  inbound_events:
    "INSERT INTO inbound_events (id, workspace_id, agent_id, source, kind, dedupe_key, target_kind, facts, received_at) VALUES (gen_random_uuid(), $1::uuid, gen_random_uuid(), 'slack', 'slack_reply', gen_random_uuid()::text, 'none', '{}', now() - make_interval(hours => $2::int)) RETURNING id",
};
const SETTLE_INBOUND =
  "UPDATE inbound_events SET state = 'dropped', reason = 'expired', settled_at = now() WHERE id = $1";
const PLAIN_TABLES = [
  "receipts",
  "authz_decisions",
  "tool_call_audits",
] as const;

const row = async (
  table: keyof typeof INSERT,
  workspaceId: string | null,
  hoursAgo = 0,
) => (await one<{ id: string }>(INSERT[table], [workspaceId, hoursAgo])).id;

type Mark = {
  id: string;
  workspace_id: string | null;
  version: string;
  marked_at: string;
};
const marksOf = async (table: AuditExportTable) =>
  (
    await client.query<Mark>(
      "SELECT row_id::text AS id, workspace_id::text AS workspace_id, version::text AS version, marked_at::text AS marked_at FROM audit_export_marks WHERE table_name = $1 ORDER BY version",
      [table],
    )
  ).rows;
const bundles = async () =>
  (
    await client.query<{
      object_key: string;
      table_name: string;
      workspace_id: string | null;
      row_count: number;
      first_at: string;
      last_at: string;
    }>(
      `SELECT object_key, table_name, workspace_id::text AS workspace_id, row_count,
         to_char(first_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS first_at,
         to_char(last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_at
       FROM audit_export_bundles ORDER BY created_at, object_key`,
    )
  ).rows;

const ALL = { settledForMs: 0, maxRows: 100, maxBytes: 1024 * 1024 };
const pick = (table: AuditExportTable, limits: Partial<typeof ALL> = {}) =>
  pickAuditExportBundle(db, { table, ...ALL, ...limits });

// What an object of the bucket would be named and hashed as; nothing here
// uploads one.
const stored = () => ({
  objectKey: `audit-log/${crypto.randomUUID()}.jsonl.gz`,
  versionId: crypto.randomUUID(),
  sha256: new Bun.CryptoHasher("sha256")
    .update(crypto.randomUUID())
    .digest("hex"),
});

const OWNER = testCaller(crypto.randomUUID());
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
const claimed = () => {
  const gateway: WorkerGateway = testWorkerGateway(db, CATALOG);
  return claimedSession(db, gateway, OWNER);
};

/**
 * The first row of an address the attempt of a claimed session reached, the
 * session in a workspace of its own.
 */
async function accessed() {
  const worker = await claimed();
  const attemptId = worker.scope.attempt_id;
  await client.query(
    "UPDATE sessions SET workspace_id = $1 WHERE id = (SELECT session_id FROM attempts WHERE id = $2)",
    [await workspace(), attemptId],
  );
  const recorded = await recordEgressAccess(db, {
    attemptId,
    route: "forward",
    routeRef: null,
    host: "example.com",
    port: 443,
    network: "public",
  });
  if (!recorded.recorded) throw new Error("no access recorded");
  return one<{ id: string; workspace_id: string | null }>(
    "SELECT id::text AS id, workspace_id::text AS workspace_id FROM egress_accesses WHERE attempt_id = $1",
    [attemptId],
  );
}

const markedNothing = async () => ({
  marks: (
    await one<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_export_marks",
    )
  ).n,
  versionTaken: (
    await one<{ is_called: boolean }>(
      "SELECT is_called FROM audit_export_version_seq",
    )
  ).is_called,
});

describe("an installation that has not turned the export on", () => {
  test("writes no mark and takes no version for an audit row written, changed or deleted, of any audited table", async () => {
    const workspaceId = await workspace();
    for (const table of PLAIN_TABLES) await row(table, workspaceId);
    const receipt = await row("receipts", workspaceId);
    await client.query(
      "UPDATE receipts SET status = 'succeeded', result = '{}', updated_at = now() WHERE id = $1",
      [receipt],
    );
    await client.query("DELETE FROM authz_decisions");
    await client.query(SETTLE_INBOUND, [
      await row("inbound_events", workspaceId),
    ]);
    const { id } = await accessed();
    await client.query(
      "UPDATE egress_accesses SET connections = connections + 1 WHERE id = $1",
      [id],
    );
    expect(await markedNothing()).toEqual({ marks: 0, versionTaken: false });
    expect(
      (await client.query("SELECT * FROM audit_export_start")).rows,
    ).toEqual([]);
  });

  test("marks nothing from before either: the backlog waits for the start", async () => {
    await row("authz_decisions", null, 1);
    for (const table of AUDIT_EXPORT_TABLES)
      expect(await markAuditExportBacklog(db, { table, maxRows: 10 })).toEqual({
        marked: 0,
        done: false,
      });
    expect(await markedNothing()).toEqual({ marks: 0, versionTaken: false });
    expect(
      (await client.query("SELECT * FROM audit_export_backfills")).rows,
    ).toEqual([]);
  });

  test("once started, a row written is marked as it is, and the rows from before go to the backlog, each table's up to its start", async () => {
    const before = await row("tool_call_audits", null, 1);
    await startAuditExport(db);
    expect(
      (
        await client.query<{ table_name: string; dated: boolean }>(
          "SELECT b.table_name, b.through_at >= s.started_at AS dated FROM audit_export_backfills b, audit_export_start s ORDER BY 1",
        )
      ).rows,
    ).toEqual(
      [...AUDIT_EXPORT_TABLES]
        .sort()
        .map((table_name) => ({ table_name, dated: true })),
    );
    expect(await marksOf("tool_call_audits")).toEqual([]);
    const after = await row("tool_call_audits", null);
    expect((await marksOf("tool_call_audits")).map(({ id }) => id)).toEqual([
      after,
    ]);
    expect(
      await markAuditExportBacklog(db, {
        table: "tool_call_audits",
        maxRows: 10,
      }),
    ).toEqual({ marked: 1, done: true });
    expect(
      (await marksOf("tool_call_audits")).map(({ id }) => id).sort(),
    ).toEqual([before, after].sort());
  });

  test("a row an app whose clock runs ahead wrote just before the start goes to the backlog, and a row written after keeps its trigger's mark", async () => {
    const { margin } = await one<{ margin: string | null }>(
      "SELECT substring(prosrc from 'app_clock_margin CONSTANT interval := interval ''([^'']+)''') AS margin FROM pg_proc WHERE proname = 'audit_export_start'",
    );
    expect(margin).not.toBeNull();
    // Append-only: the app's clock, a minute ahead, dates the row as written.
    const { id: ahead } = await one<{ id: string }>(
      INSERT.tool_call_audits.replace(
        "now() - make_interval(hours => $2::int)",
        "now() + interval '1 minute'",
      ),
      [null],
    );
    await startAuditExport(db);
    expect(
      await one<{ covered: boolean }>(
        "SELECT b.through_at >= s.started_at + $1::interval AS covered FROM audit_export_backfills b, audit_export_start s WHERE b.table_name = 'tool_call_audits'",
        [margin],
      ),
    ).toEqual({ covered: true });
    const after = await row("tool_call_audits", null);
    const triggerMarked = await marksOf("tool_call_audits");
    expect(triggerMarked.map(({ id }) => id)).toEqual([after]);
    expect(
      await markAuditExportBacklog(db, {
        table: "tool_call_audits",
        maxRows: 10,
      }),
    ).toEqual({ marked: 1, done: true });
    const marks = await marksOf("tool_call_audits");
    expect(marks.map(({ id }) => id).sort()).toEqual([ahead, after].sort());
    expect(marks.find(({ id }) => id === after)).toEqual(triggerMarked[0]);
  });

  test("starting again leaves the start and each table's backlog as they are", async () => {
    await row("receipts", null, 1);
    await row("receipts", null, 1);
    await startAuditExport(db);
    expect(
      await markAuditExportBacklog(db, { table: "receipts", maxRows: 1 }),
    ).toEqual({ marked: 1, done: false });
    const read = async () =>
      (
        await client.query(
          "SELECT s.started_at::text AS started_at, b.table_name, b.through_at::text AS through_at, b.after_id::text AS after_id, b.done_at::text AS done_at FROM audit_export_start s, audit_export_backfills b ORDER BY b.table_name",
        )
      ).rows;
    const first = await read();
    await startAuditExport(db);
    expect(await read()).toEqual(first);
    expect(
      await markAuditExportBacklog(db, { table: "receipts", maxRows: 1 }),
    ).toEqual({ marked: 1, done: false });
  });

  test("the start is one row, and a name that is no audited table starts nothing", async () => {
    await expect(
      client.query("SELECT audit_export_start('sessions')"),
    ).rejects.toThrow("sessions is no audited table");
    await expect(
      client.query("SELECT audit_export_start(NULL)"),
    ).rejects.toThrow("is no audited table");
    expect(await markedNothing()).toEqual({ marks: 0, versionTaken: false });
    await startAuditExport(db);
    await expect(
      client.query(
        "INSERT INTO audit_export_start (id, started_at) VALUES (false, now())",
      ),
    ).rejects.toThrow("audit_export_start_single_row_check");
  });
});

describe("a start cut off part way", () => {
  // PGlite has one connection, so no lock can be waited on: the failure a
  // lock would raise is raised as the start opens the named table's backlog.
  const cutOffAt = (table: AuditExportTable, code: string) =>
    client.exec(`
      CREATE FUNCTION cut_off_start() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.table_name = '${table}' THEN
          RAISE EXCEPTION 'cut off at %', NEW.table_name USING ERRCODE = '${code}';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER cut_off_start BEFORE INSERT ON audit_export_backfills
        FOR EACH ROW EXECUTE FUNCTION cut_off_start();`);
  const startedState = async () => ({
    start: (await client.query("SELECT id FROM audit_export_start")).rows,
    backfills: (
      await client.query(
        "SELECT table_name FROM audit_export_backfills ORDER BY table_name",
      )
    ).rows,
  });

  test.each([
    ["a lock waited on too long", "55P03", "egress_accesses"],
    ["a deadlock", "40P01", "tool_call_audits"],
  ] as const)(
    "by %s is busy, leaves no table started and no backlog open, and the next start begins again from the first table",
    async (_, code, table) => {
      await cutOffAt(table, code);
      expect(await startAuditExport(db)).toBe("busy");
      expect(await startedState()).toEqual({ start: [], backfills: [] });
      await row("receipts", null);
      expect(await markedNothing()).toEqual({ marks: 0, versionTaken: false });

      await client.exec("DROP TRIGGER cut_off_start ON audit_export_backfills");
      expect(await startAuditExport(db)).toBe("started");
      expect(await startedState()).toEqual({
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
      });
    },
  );

  test("by any other failure throws it, and leaves nothing started", async () => {
    await cutOffAt("egress_denials", "22023");
    await expect(startAuditExport(db)).rejects.toMatchObject({
      cause: { code: "22023", message: "cut off at egress_denials" },
    });
    expect(await startedState()).toEqual({ start: [], backfills: [] });
  });

  test("takes the tables in one order, the same every time", async () => {
    await client.exec(`
      CREATE TABLE start_order (n serial PRIMARY KEY, table_name text NOT NULL);
      CREATE FUNCTION log_start_order() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.start_order (table_name) VALUES (NEW.table_name);
        RETURN NEW;
      END $$;
      CREATE TRIGGER log_start_order AFTER INSERT ON audit_export_backfills
        FOR EACH ROW EXECUTE FUNCTION log_start_order();`);
    expect(await startAuditExport(db)).toBe("started");
    expect(
      (await client.query("SELECT table_name FROM start_order ORDER BY n"))
        .rows,
    ).toEqual([
      { table_name: "receipts" },
      { table_name: "authz_decisions" },
      { table_name: "tool_call_audits" },
      { table_name: "egress_denials" },
      { table_name: "egress_accesses" },
      { table_name: "launch_plans" },
      { table_name: "inbound_events" },
    ]);
  });
});

describe("the mark of an audit row", () => {
  beforeEach(() => startAuditExport(db));

  test.each(PLAIN_TABLES)(
    "a row of %s is marked once as it is written, with its workspace, and nothing is recorded as exported",
    async (table) => {
      const workspaceId = await workspace();
      const id = await row(table, workspaceId);
      expect(
        (await marksOf(table)).map((mark) => [mark.id, mark.workspace_id]),
      ).toEqual([[id, workspaceId]]);
      expect(await bundles()).toEqual([]);
    },
  );

  test("a row of no workspace is marked without one, and a receipt whose owner is no workspace id is written all the same", async () => {
    for (const table of PLAIN_TABLES) {
      const id = await row(table, null);
      expect(
        (await marksOf(table)).map((mark) => [mark.id, mark.workspace_id]),
      ).toEqual([[id, null]]);
    }
  });

  test("a row rolled back leaves no mark", async () => {
    for (const table of PLAIN_TABLES) {
      await client.query("BEGIN");
      await row(table, null);
      expect(await marksOf(table)).toHaveLength(1);
      await client.query("ROLLBACK");
      expect(await marksOf(table)).toEqual([]);
    }
  });

  test("an inbound event goes out as it came in, and again with how it ended once it settles", async () => {
    const workspaceId = await workspace();
    const id = await row("inbound_events", workspaceId, 3);
    const { at } = await one<{ at: string }>(
      `SELECT to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM inbound_events WHERE id = $1`,
      [id],
    );
    const received = await pick("inbound_events");
    if (received === null) throw new Error("nothing picked");
    expect(received.workspaceId).toBe(workspaceId);
    expect(received.rows.map((sent) => [sent.id, sent.at])).toEqual([[id, at]]);
    expect(JSON.parse(received.rows[0]?.line ?? "{}").row.state).toBe(
      "received",
    );
    await client.query(SETTLE_INBOUND, [id]);
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "inbound_events",
        workspaceId,
        ...stored(),
        rows: received.rows,
      }),
    ).toBe(0);
    const settled = await pick("inbound_events");
    expect(settled?.rows.map((sent) => sent.id)).toEqual([id]);
    expect(JSON.parse(settled?.rows[0]?.line ?? "{}").row).toMatchObject({
      state: "dropped",
      reason: "expired",
    });
  });

  test("a receipt settled keeps its one mark, at a larger version, dated when it first went up", async () => {
    const id = await row("receipts", await workspace());
    const [written] = await marksOf("receipts");
    await client.query(
      "UPDATE audit_export_marks SET marked_at = marked_at - interval '1 hour'",
    );
    await client.query(
      "UPDATE receipts SET status = 'succeeded', result = '{}', updated_at = now() WHERE id = $1",
      [id],
    );
    const [settled, ...others] = await marksOf("receipts");
    expect(others).toEqual([]);
    expect(settled?.id).toBe(id);
    expect(BigInt(settled?.version ?? 0)).toBeGreaterThan(
      BigInt(written?.version ?? 0),
    );
    expect(
      (
        await one<{ kept: boolean }>(
          "SELECT marked_at = $1::timestamptz - interval '1 hour' AS kept FROM audit_export_marks",
          [written?.marked_at],
        )
      ).kept,
    ).toBe(true);
  });

  test("a receipt settled after its mark came down is marked again, past the version exported", async () => {
    const id = await row("receipts", null);
    const bundle = await pick("receipts");
    if (bundle === null) throw new Error("nothing picked");
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "receipts",
        workspaceId: null,
        ...stored(),
        rows: bundle.rows,
      }),
    ).toBe(1);
    expect(await marksOf("receipts")).toEqual([]);

    await client.query(
      "UPDATE receipts SET status = 'succeeded', result = '{\"done\":true}', updated_at = now() WHERE id = $1",
      [id],
    );
    const [again, ...rest] = await marksOf("receipts");
    expect(rest).toEqual([]);
    expect(again?.id).toBe(id);
    expect(BigInt(again?.version ?? 0)).toBeGreaterThan(
      BigInt(bundle.rows[0]?.version ?? 0),
    );
    const next = await pick("receipts");
    expect(JSON.parse(next?.rows[0]?.line ?? "{}").row).toMatchObject({
      status: "succeeded",
      result: { done: true },
    });
  });

  test("a row deleted takes its mark with it", async () => {
    const kept = await row("authz_decisions", null);
    const gone = await row("authz_decisions", null);
    expect(await marksOf("authz_decisions")).toHaveLength(2);
    await client.query("DELETE FROM authz_decisions WHERE id = $1", [gone]);
    expect((await marksOf("authz_decisions")).map((mark) => mark.id)).toEqual([
      kept,
    ]);
  });
});

test("an exported decision line holds its justification, category and reference", async () => {
  await startAuditExport(db);
  const id = await row("authz_decisions", null);
  await client.query("DELETE FROM authz_decisions");
  await client.query(
    "INSERT INTO authz_decisions (id, owner_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id, justification, justification_category, justification_reference) VALUES ($1, 'owner', '{\"kind\":\"web\"}', 'session.audit_read', 'session', 'allow', 'ok', 'v1', 'req', 'Checking a leak', 'security_incident', 'SEC-12')",
    [id],
  );
  const bundle = await pick("authz_decisions");
  expect(JSON.parse(bundle?.rows[0]?.line ?? "{}").row).toMatchObject({
    justification: "Checking a leak",
    justification_category: "security_incident",
    justification_reference: "SEC-12",
  });
});

describe("the mark of an egress access", () => {
  beforeEach(() => startAuditExport(db));

  test("carries the row's workspace, and the access goes out as a bundle of that workspace dated when it was first allowed", async () => {
    const access = await accessed();
    expect(access.workspace_id).not.toBeNull();
    expect(
      (await marksOf("egress_accesses")).map((mark) => [
        mark.id,
        mark.workspace_id,
      ]),
    ).toEqual([[access.id, access.workspace_id]]);

    const bundle = await pick("egress_accesses");
    expect(bundle?.workspaceId).toBe(access.workspace_id);
    expect(bundle?.rows.map(({ id }) => id)).toEqual([access.id]);
    expect(JSON.parse(bundle?.rows[0]?.line ?? "{}").row).toMatchObject({
      host: "example.com",
      port: 443,
      route: "forward",
    });
    const dated = await one<{ at: string }>(
      `SELECT to_char(first_allowed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM egress_accesses WHERE id = $1`,
      [access.id],
    );
    expect(bundle?.rows[0]?.at).toBe(dated.at);
  });

  test("counts added to an access keep its one mark at a larger version, and counts added after its mark came down mark it again, past the version exported", async () => {
    const { id } = await accessed();
    const [written] = await marksOf("egress_accesses");
    await client.query(
      "UPDATE egress_accesses SET connections = connections + 1, bytes_sent = bytes_sent + 10 WHERE id = $1",
      [id],
    );
    const [added, ...others] = await marksOf("egress_accesses");
    expect(others).toEqual([]);
    expect(added?.id).toBe(id);
    expect(BigInt(added?.version ?? 0)).toBeGreaterThan(
      BigInt(written?.version ?? 0),
    );

    const bundle = await pick("egress_accesses");
    if (bundle === null) throw new Error("nothing picked");
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "egress_accesses",
        workspaceId: bundle.workspaceId,
        ...stored(),
        rows: bundle.rows,
      }),
    ).toBe(1);
    expect(await marksOf("egress_accesses")).toEqual([]);

    await client.query(
      "UPDATE egress_accesses SET connections = connections + 1, bytes_received = bytes_received + 20 WHERE id = $1",
      [id],
    );
    const [again, ...rest] = await marksOf("egress_accesses");
    expect(rest).toEqual([]);
    expect(again?.id).toBe(id);
    expect(BigInt(again?.version ?? 0)).toBeGreaterThan(
      BigInt(bundle.rows[0]?.version ?? 0),
    );
    expect(
      JSON.parse((await pick("egress_accesses"))?.rows[0]?.line ?? "{}").row,
    ).toMatchObject({ connections: 2, bytes_sent: 10, bytes_received: 20 });
  });

  test("a row from before the start is marked by the backlog with the workspace the trigger gives", async () => {
    await client.query("DELETE FROM audit_export_start");
    await client.query("DELETE FROM audit_export_backfills");
    const access = await accessed();
    expect(await marksOf("egress_accesses")).toEqual([]);
    await startAuditExport(db);
    expect(
      await markAuditExportBacklog(db, {
        table: "egress_accesses",
        maxRows: 10,
      }),
    ).toEqual({ marked: 1, done: true });
    expect(
      (await marksOf("egress_accesses")).map((mark) => [
        mark.id,
        mark.workspace_id,
      ]),
    ).toEqual([[access.id, access.workspace_id]]);
  });
});

describe("the mark of an egress denial", () => {
  beforeEach(() => startAuditExport(db));

  /** One refusal the proxy reported for a claimed attempt. */
  async function denied() {
    const worker = await claimed();
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, worker.scope.attempt_id),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!credential) throw new Error("no egress report credential");
    const recorded = await recordEgressDenial(db, {
      tokenHash: credential.tokenHash,
      host: "example.com",
      port: 443,
    });
    if (recorded.outcome !== "recorded") throw new Error(recorded.outcome);
    const denial = await one<{ id: string }>(
      "SELECT id::text AS id FROM egress_denials",
    );
    return {
      id: denial.id,
      sessionId: recorded.sessionId,
      tokenHash: credential.tokenHash,
    };
  }

  test("carries the workspace of its session, and the denial goes out as a bundle of that workspace", async () => {
    const denial = await denied();
    const session = await one<{ workspace_id: string | null }>(
      "SELECT workspace_id::text AS workspace_id FROM sessions WHERE id = $1",
      [denial.sessionId],
    );
    expect(
      (await marksOf("egress_denials")).map((mark) => [
        mark.id,
        mark.workspace_id,
      ]),
    ).toEqual([[denial.id, session.workspace_id]]);

    const bundle = await pick("egress_denials");
    expect(bundle?.workspaceId).toBe(session.workspace_id);
    expect(bundle?.rows.map(({ id }) => id)).toEqual([denial.id]);
    expect(JSON.parse(bundle?.rows[0]?.line ?? "{}").row).toMatchObject({
      host: "example.com",
      port: 443,
      session_id: denial.sessionId,
    });
  });

  test("a denial updated keeps its one mark at a larger version, and one updated after its mark came down is marked again, past the version exported", async () => {
    const { id } = await denied();
    const [written] = await marksOf("egress_denials");
    // Any UPDATE of the row: the trigger names no column.
    await client.query(
      "UPDATE egress_denials SET method = 'GET' WHERE id = $1",
      [id],
    );
    const [updated, ...others] = await marksOf("egress_denials");
    expect(others).toEqual([]);
    expect(updated?.id).toBe(id);
    expect(BigInt(updated?.version ?? 0)).toBeGreaterThan(
      BigInt(written?.version ?? 0),
    );

    const bundle = await pick("egress_denials");
    if (bundle === null) throw new Error("nothing picked");
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "egress_denials",
        workspaceId: bundle.workspaceId,
        ...stored(),
        rows: bundle.rows,
      }),
    ).toBe(1);
    expect(await marksOf("egress_denials")).toEqual([]);

    await client.query(
      "UPDATE egress_denials SET method = 'POST' WHERE id = $1",
      [id],
    );
    const [again, ...rest] = await marksOf("egress_denials");
    expect(rest).toEqual([]);
    expect(again?.id).toBe(id);
    expect(BigInt(again?.version ?? 0)).toBeGreaterThan(
      BigInt(bundle.rows[0]?.version ?? 0),
    );
    const next = await pick("egress_denials");
    expect(JSON.parse(next?.rows[0]?.line ?? "{}").row.method).toBe("POST");
  });

  test("a refusal that comes again is counted on its row, and the row goes out again at a larger version saying how often", async () => {
    const { id, tokenHash } = await denied();
    const bundle = await pick("egress_denials");
    if (bundle === null) throw new Error("nothing picked");
    expect(JSON.parse(bundle.rows[0]?.line ?? "{}").row.count).toBe(1);
    await confirmAuditExportBundle(db, KEY, {
      table: "egress_denials",
      workspaceId: bundle.workspaceId,
      ...stored(),
      rows: bundle.rows,
    });

    const again = await recordEgressDenial(db, {
      tokenHash,
      host: "example.com",
      port: 443,
    });
    expect(again.outcome).toBe("counted");
    const [mark, ...others] = await marksOf("egress_denials");
    expect(others).toEqual([]);
    expect(mark?.id).toBe(id);
    expect(BigInt(mark?.version ?? 0)).toBeGreaterThan(
      BigInt(bundle.rows[0]?.version ?? 0),
    );
    const next = await pick("egress_denials");
    expect(JSON.parse(next?.rows[0]?.line ?? "{}").row).toMatchObject({
      id,
      count: 2,
    });
  });
});

/**
 * One member's ordinary allow of a read of one session, a request of its own
 * each time: the decision log counts them on the hour's one row.
 */
function reader() {
  const caller = callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: crypto.randomUUID(),
      role: "member",
      scopes: ["sessions:read"],
    },
    { kind: "api" },
    crypto.randomUUID(),
  );
  const sessionId = crypto.randomUUID();
  return (): DecisionEntry => ({
    request: {
      subject: caller.subject,
      action: "session.read",
      resource: { kind: "session", id: sessionId, owner_scope: caller.ownerId },
      request_id: crypto.randomUUID(),
    },
    decision: {
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: ["sessions:read"],
      policy_version: "m17",
      decision_id: crypto.randomUUID(),
    },
    ordinary: true,
  });
}

/** The count kept beside a decision row, its last time as JSON prints it. */
const countOf = (decisionId: string) =>
  one<{ count: number; last_at: string }>(
    "SELECT count, to_jsonb(last_at) #>> '{}' AS last_at FROM authz_decision_repeats WHERE decision_id = $1",
    [decisionId],
  );

describe("the count of a counted read", () => {
  beforeEach(() => startAuditExport(db));

  test("goes out with its decision row, beside it; a count that goes up keeps the row's one mark at a larger version, and one that goes up after the row went out marks it again, past the version exported", async () => {
    const log = createPostgresDecisionLog(db);
    const read = reader();
    const first = read();
    const id = first.decision.decision_id;
    await log.record(first);
    const [written] = await marksOf("authz_decisions");
    expect(written?.id).toBe(id);
    await log.record(read());
    const [added, ...others] = await marksOf("authz_decisions");
    if (added === undefined) throw new Error("no mark");
    expect(others).toEqual([]);
    expect(added.id).toBe(id);
    expect(BigInt(added.version)).toBeGreaterThan(
      BigInt(written?.version ?? 0),
    );

    const bundle = await pick("authz_decisions");
    if (bundle === null) throw new Error("nothing picked");
    expect(bundle.rows.map((picked) => [picked.id, picked.version])).toEqual([
      [id, added.version],
    ]);
    const line = JSON.parse(bundle.rows[0]?.line ?? "{}");
    expect(Object.keys(line)).toEqual([
      "table",
      "id",
      "version",
      "counted",
      "row",
    ]);
    expect(line.counted).toEqual(await countOf(id));
    expect(line.counted.count).toBe(2);
    expect(line.row).toMatchObject({ id, ordinary_allow: true });
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "authz_decisions",
        workspaceId: bundle.workspaceId,
        ...stored(),
        rows: bundle.rows,
      }),
    ).toBe(1);
    expect(await marksOf("authz_decisions")).toEqual([]);

    await log.record(read());
    const [again, ...rest] = await marksOf("authz_decisions");
    expect(rest).toEqual([]);
    expect(again?.id).toBe(id);
    expect(BigInt(again?.version ?? 0)).toBeGreaterThan(BigInt(added.version));
    const next = JSON.parse(
      (await pick("authz_decisions"))?.rows[0]?.line ?? "{}",
    );
    expect(next.counted).toEqual(await countOf(id));
    expect(next.counted.count).toBe(3);
  });

  test("of a row from before the start marks nothing as it goes up, and the backlog sends the row with its count", async () => {
    await client.query("DELETE FROM audit_export_start");
    await client.query("DELETE FROM audit_export_backfills");
    const log = createPostgresDecisionLog(db);
    const read = reader();
    const first = read();
    await log.record(first);
    await log.record(read());
    expect(await markedNothing()).toEqual({ marks: 0, versionTaken: false });

    await startAuditExport(db);
    expect(
      await markAuditExportBacklog(db, {
        table: "authz_decisions",
        maxRows: 10,
      }),
    ).toEqual({ marked: 1, done: true });
    const line = JSON.parse(
      (await pick("authz_decisions"))?.rows[0]?.line ?? "{}",
    );
    expect(line.id).toBe(first.decision.decision_id);
    expect(line.counted.count).toBe(2);
  });

  test("whose decision row is gone marks nothing, as such a mark would wait for good", async () => {
    const log = createPostgresDecisionLog(db);
    const read = reader();
    const first = read();
    await log.record(first);
    await client.query("DELETE FROM authz_decisions WHERE id = $1", [
      first.decision.decision_id,
    ]);
    expect(await marksOf("authz_decisions")).toEqual([]);
    await log.record(read());
    expect((await countOf(first.decision.decision_id)).count).toBe(2);
    expect(await marksOf("authz_decisions")).toEqual([]);
  });

  test("is marked by its owner's right on a pinned search_path", async () => {
    expect(
      await one(
        "SELECT prosecdef AS definer, proconfig AS config FROM pg_proc WHERE proname = 'authz_decision_repeats_audit_export_mark'",
      ),
    ).toEqual({ definer: true, config: ["search_path=pg_catalog, pg_temp"] });
  });
});

describe("a bundle", () => {
  beforeEach(() => startAuditExport(db));

  test.each(PLAIN_TABLES)(
    "of %s holds its marked rows by time and id, each line the row as the database prints it under its table, id and version",
    async (table) => {
      const workspaceId = await workspace();
      const newer = await row(table, workspaceId, 1);
      const older = await row(table, workspaceId, 5);
      const bundle = await pick(table);
      expect(bundle?.table).toBe(table);
      expect(bundle?.workspaceId).toBe(workspaceId);
      expect(bundle?.rows.map(({ id }) => id)).toEqual([older, newer]);
      const versions = new Map(
        (await marksOf(table)).map((mark) => [mark.id, mark.version]),
      );
      for (const picked of bundle?.rows ?? []) {
        expect(picked.version).toBe(versions.get(picked.id) ?? "");
        const line = JSON.parse(picked.line);
        // A decision row carries what counts it (null here), before the row.
        expect(Object.keys(line)).toEqual(
          table === "authz_decisions"
            ? ["table", "id", "version", "counted", "row"]
            : ["table", "id", "version", "row"],
        );
        if (table === "authz_decisions") expect(line.counted).toBeNull();
        expect([line.table, line.id, String(line.version)]).toEqual([
          table,
          picked.id,
          picked.version,
        ]);
        const printed = await one<{ row: string; at: string }>(
          `SELECT to_jsonb(t)::text AS row,
             to_char(${table === "receipts" ? "created_at" : "at"} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
           FROM ${table} t WHERE id = $1`,
          [picked.id],
        );
        expect(picked.line.endsWith(`"row" : ${printed.row}}`)).toBe(true);
        expect(picked.at).toBe(printed.at);
        expect(picked.line).not.toContain("\n");
      }
    },
  );

  test("of receipts names no file or folder of an agent's memory", async () => {
    const of = async (operation: string) => {
      const id = await row("receipts", null);
      await client.query(
        "UPDATE receipts SET operation = $2, result = $3 WHERE id = $1",
        [
          id,
          operation,
          Object.fromEntries(
            [...MEMORY_FILE_FIELDS, "deletion"].map((name) => [name, "x"]),
          ),
        ],
      );
      return id;
    };
    const file = await of("delete_memory_again");
    const other = await of("update_agent");
    const lines = new Map(
      (await pick("receipts"))?.rows.map(({ id, line }) => [
        id,
        JSON.parse(line).row.result,
      ]),
    );
    expect(lines.get(file)).toEqual({ deletion: "x" });
    expect(lines.get(other)).toMatchObject({ document_id: "x" });
  });

  test("keeps a number past what a JavaScript number holds as the database's digits", async () => {
    await row("tool_call_audits", null);
    const bundle = await pick("tool_call_audits");
    expect(bundle?.rows[0]?.line).toMatch(/"turn_id": 9007199254740993[,}]/);
  });

  test("holds one workspace's rows: the workspace whose mark waited longest first, another's in a bundle of its own", async () => {
    const first = await workspace();
    const second = await workspace();
    const a = await row("authz_decisions", first);
    const b = await row("authz_decisions", second);
    const none = await row("authz_decisions", null);
    const c = await row("authz_decisions", first);
    // In the order written, a minute apart.
    for (const [index, id] of [a, b, none, c].entries()) {
      await client.query(
        "UPDATE audit_export_marks SET marked_at = now() - make_interval(mins => $1::int) WHERE row_id = $2",
        [10 - index, id],
      );
    }
    // Rows passed over hold up neither their own workspace nor another's.
    for (const [except, workspaceId, ids] of [
      [[a], second, [b]],
      [[a, b], null, [none]],
      [[a, b, none], first, [c]],
    ] as const) {
      const input = { table: "authz_decisions", ...ALL, except } as const;
      const bundle = await pickAuditExportBundle(db, input);
      expect(bundle?.workspaceId).toBe(workspaceId);
      expect(bundle?.rows.map(({ id }) => id)).toEqual([...ids]);
    }
    const seen: [string | null, string[]][] = [];
    // Four rows: a pass that confirmed nothing would pick them for ever.
    while (seen.length < 5) {
      const bundle = await pick("authz_decisions");
      if (bundle === null) break;
      seen.push([bundle.workspaceId, bundle.rows.map(({ id }) => id).sort()]);
      await confirmAuditExportBundle(db, KEY, {
        table: "authz_decisions",
        workspaceId: bundle.workspaceId,
        ...stored(),
        rows: bundle.rows,
      });
    }
    expect(seen).toEqual([
      [first, [a, c].sort()],
      [second, [b]],
      [null, [none]],
    ]);
  });

  test("takes the oldest marks up to the rows asked for, and lines up to the bytes asked for but always one", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const id = await row("authz_decisions", null, index);
      ids.push(id);
      await client.query(
        "UPDATE audit_export_marks SET marked_at = now() - make_interval(mins => $1::int) WHERE row_id = $2",
        [index, id],
      );
    }
    // The two marked longest ago are the two dated last.
    const [, , third = "", fourth = ""] = ids;
    const two = await pick("authz_decisions", { maxRows: 2 });
    expect(two?.rows.map(({ id }) => id)).toEqual([fourth, third]);

    const whole = await pick("authz_decisions");
    const lineBytes = (whole?.rows ?? []).map(
      ({ line }) => Buffer.byteLength(line, "utf8") + 1,
    );
    const twoLines = (lineBytes[0] ?? 0) + (lineBytes[1] ?? 0);
    expect(
      (await pick("authz_decisions", { maxBytes: twoLines }))?.rows.map(
        ({ id }) => id,
      ),
    ).toEqual([fourth, third]);
    expect(
      (await pick("authz_decisions", { maxBytes: twoLines - 1 }))?.rows.map(
        ({ id }) => id,
      ),
    ).toEqual([fourth]);
    expect(
      (await pick("authz_decisions", { maxBytes: 1 }))?.rows.map(
        ({ id }) => id,
      ),
    ).toEqual([fourth]);
  });

  test("leaves a mark younger than the settling time for a later pass", async () => {
    const id = await row("receipts", null);
    expect(await pick("receipts", { settledForMs: 60_000 })).toBeNull();
    await client.query(
      "UPDATE audit_export_marks SET marked_at = now() - interval '61 seconds'",
    );
    expect(
      (await pick("receipts", { settledForMs: 60_000 }))?.rows.map(
        ({ id: picked }) => picked,
      ),
    ).toEqual([id]);
  });

  test("passes over a mark whose row is gone, and takes the rows behind it", async () => {
    await client.query(
      "INSERT INTO audit_export_marks (table_name, row_id, version, marked_at) VALUES ('receipts', gen_random_uuid(), nextval('audit_export_version_seq'), now() - interval '1 day')",
    );
    expect(await pick("receipts")).toBeNull();
    const id = await row("receipts", null);
    expect(
      (await pick("receipts"))?.rows.map(({ id: picked }) => picked),
    ).toEqual([id]);
  });

  test("is none of another table's marks", async () => {
    await row("receipts", null);
    expect(await pick("authz_decisions")).toBeNull();
    expect(await pick("tool_call_audits")).toBeNull();
    expect(await pick("egress_denials")).toBeNull();
    expect(await pick("egress_accesses")).toBeNull();
  });
});

describe("confirming a bundle", () => {
  beforeEach(() => startAuditExport(db));

  /** The confirmation as a statement, proved with the database's key. */
  const confirmQuery = (
    rows: { id: string; version: string }[],
    table: AuditExportTable = "receipts",
  ): [string, [string, string]] => {
    const now = new Date().toISOString();
    const text = JSON.stringify({
      object_key: "k",
      version_id: "v",
      sha256: "s",
      table,
      workspace_id: null,
      first_at: now,
      last_at: now,
      rows: rows.map(({ id, version }) => ({ id, version })),
    });
    return [
      "SELECT public.audit_export_confirm($1, $2)",
      [text, auditExportProof(KEY, "confirm", text)],
    ];
  };

  test("records its object, with its rows' first and last times, and takes its marks down", async () => {
    const workspaceId = await workspace();
    await row("tool_call_audits", workspaceId, 3);
    await row("tool_call_audits", workspaceId, 1);
    const bundle = await pick("tool_call_audits");
    if (bundle === null) throw new Error("nothing picked");
    const object = stored();
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "tool_call_audits",
        workspaceId,
        ...object,
        rows: bundle.rows,
      }),
    ).toBe(2);
    expect(await marksOf("tool_call_audits")).toEqual([]);
    expect(await bundles()).toEqual([
      {
        object_key: object.objectKey,
        table_name: "tool_call_audits",
        workspace_id: workspaceId,
        row_count: 2,
        first_at: bundle.rows[0]?.at ?? "",
        last_at: bundle.rows[1]?.at ?? "",
      },
    ]);
    expect(
      await one<{ version_id: string; sha256: string }>(
        "SELECT version_id, sha256 FROM audit_export_bundles",
      ),
    ).toEqual({ version_id: object.versionId, sha256: object.sha256 });
    expect(await pick("tool_call_audits")).toBeNull();
  });

  test("a row that changed after it was picked keeps its mark, and goes out again at its larger version", async () => {
    const changed = await row("receipts", null, 2);
    const same = await row("receipts", null, 1);
    const bundle = await pick("receipts");
    if (bundle === null) throw new Error("nothing picked");
    await client.query(
      "UPDATE receipts SET status = 'failed', error = '{\"code\":\"X\"}', updated_at = now() WHERE id = $1",
      [changed],
    );
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "receipts",
        workspaceId: null,
        ...stored(),
        rows: bundle.rows,
      }),
    ).toBe(1);
    expect((await marksOf("receipts")).map((mark) => mark.id)).toEqual([
      changed,
    ]);
    expect(same).not.toBe(changed);

    const again = await pick("receipts");
    const [first] = bundle.rows;
    const [next] = again?.rows ?? [];
    expect(again?.rows.map(({ id }) => id)).toEqual([changed]);
    expect(first?.id).toBe(changed);
    expect(BigInt(next?.version ?? 0)).toBeGreaterThan(
      BigInt(first?.version ?? 0),
    );
    expect(JSON.parse(next?.line ?? "{}").row.status).toBe("failed");
    expect(JSON.parse(first?.line ?? "{}").row.status).toBe("accepted");
  });

  test("the same object confirmed twice is recorded once and takes nothing more down", async () => {
    await row("authz_decisions", null);
    const bundle = await pick("authz_decisions");
    if (bundle === null) throw new Error("nothing picked");
    const confirmed = {
      table: "authz_decisions",
      workspaceId: null,
      ...stored(),
      rows: bundle.rows,
    } as const;
    expect(await confirmAuditExportBundle(db, KEY, confirmed)).toBe(1);
    // A row written since, which a second confirmation must leave marked
    // even when it is handed that row's mark.
    const later = await row("authz_decisions", null);
    const [mark] = await marksOf("authz_decisions");
    expect(
      await confirmAuditExportBundle(db, KEY, {
        ...confirmed,
        rows: [
          ...bundle.rows,
          {
            id: later,
            version: mark?.version ?? "",
            at: bundle.rows[0]?.at ?? "",
          },
        ],
      }),
    ).toBeNull();
    expect((await marksOf("authz_decisions")).map(({ id }) => id)).toEqual([
      later,
    ]);
    expect(await bundles()).toHaveLength(1);
  });

  test("takes down no mark of another table's row, and refuses a bundle of no rows", async () => {
    const id = await row("receipts", null);
    const [mark] = await marksOf("receipts");
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "authz_decisions",
        workspaceId: null,
        ...stored(),
        rows: [
          { id, version: mark?.version ?? "", at: "2026-01-01T00:00:00Z" },
        ],
      }),
    ).toBe(0);
    expect(await marksOf("receipts")).toHaveLength(1);
    await expect(
      confirmAuditExportBundle(db, KEY, {
        table: "receipts",
        workspaceId: null,
        ...stored(),
        rows: [],
      }),
    ).rejects.toThrow("at least one row");
    await expect(client.query(...confirmQuery([]))).rejects.toThrow(
      "audit_export_bundles_rows_check",
    );
  });

  test("[보안] a confirmation made without this database's key changes nothing, and one made with it still goes through", async () => {
    await row("receipts", null);
    const bundle = await pick("receipts");
    if (bundle === null) throw new Error("nothing picked");
    const input = {
      table: "receipts",
      workspaceId: null,
      ...stored(),
      rows: bundle.rows,
    } as const;
    const untouched = async () => {
      expect(await marksOf("receipts")).toHaveLength(1);
      expect(await bundles()).toEqual([]);
    };
    expect(await auditExportKeyMatches(db, OTHER_KEY)).toBe(false);
    expect(await confirmAuditExportBundle(db, OTHER_KEY, input)).toBe(
      "key_differs",
    );
    await untouched();
    // A proof of another bundle, and one made for the match question.
    const [statement, [text, proof]] = confirmQuery(bundle.rows);
    for (const [body, given] of [
      [text.replace('"receipts"', '"authz_decisions"'), proof],
      [text, auditExportProof(KEY, "match", text)],
      [text, null],
    ]) {
      await expect(
        client.query(statement, [body, given]),
      ).rejects.toMatchObject({ code: "WX001" });
      await untouched();
    }
    expect(await auditExportKeyMatches(db, KEY)).toBe(true);
    expect(await confirmAuditExportBundle(db, KEY, input)).toBe(1);
    expect(await marksOf("receipts")).toEqual([]);
  });

  test("[보안] a database that holds no key takes no confirmation", async () => {
    await client.query("DELETE FROM werft_private.audit_export_key");
    await row("receipts", null);
    const bundle = await pick("receipts");
    if (bundle === null) throw new Error("nothing picked");
    expect(await auditExportKeyMatches(db, KEY)).toBe(false);
    expect(
      await confirmAuditExportBundle(db, KEY, {
        table: "receipts",
        workspaceId: null,
        ...stored(),
        rows: bundle.rows,
      }),
    ).toBe("key_differs");
    expect(await marksOf("receipts")).toHaveLength(1);
  });

  test("the four functions run by their owner's right on a pinned search_path, and read their own tables whatever schema the caller puts first", async () => {
    expect(
      (
        await client.query(
          "SELECT proname::text AS name, prosecdef AS definer, proconfig AS config FROM pg_proc WHERE proname IN ('audit_export_mark', 'audit_export_confirm', 'audit_export_key_matches', 'audit_export_start') ORDER BY 1",
        )
      ).rows,
    ).toEqual([
      {
        name: "audit_export_confirm",
        definer: true,
        config: ["search_path=pg_catalog, pg_temp"],
      },
      {
        name: "audit_export_key_matches",
        definer: true,
        config: ["search_path=pg_catalog, pg_temp"],
      },
      {
        name: "audit_export_mark",
        definer: true,
        config: ["search_path=pg_catalog, pg_temp"],
      },
      {
        name: "audit_export_start",
        definer: true,
        config: ["search_path=pg_catalog, pg_temp", "lock_timeout=200ms"],
      },
    ]);
    // Look-alikes a caller could put ahead: empty tables of the same names.
    await client.query("CREATE SCHEMA shadow");
    for (const name of [
      "audit_export_marks",
      "audit_export_bundles",
      "audit_export_start",
    ])
      await client.query(
        `CREATE TABLE shadow.${name} (LIKE public.${name} INCLUDING ALL)`,
      );
    await client.query("SET search_path = shadow, pg_catalog, public");
    try {
      await row("authz_decisions", null);
      const bundle = await pick("authz_decisions");
      // The read above went to the look-alike, which holds nothing.
      expect(bundle).toBeNull();
      const [mark] = (
        await client.query<{ id: string; version: string }>(
          "SELECT row_id::text AS id, version::text AS version FROM public.audit_export_marks",
        )
      ).rows;
      if (mark === undefined) throw new Error("the trigger wrote no mark");
      await client.query(...confirmQuery([mark], "authz_decisions"));
      expect(
        (
          await client.query(
            "SELECT (SELECT count(*)::int FROM public.audit_export_marks) AS marks, (SELECT count(*)::int FROM public.audit_export_bundles) AS bundles, (SELECT count(*)::int FROM shadow.audit_export_marks) AS shadow_marks, (SELECT count(*)::int FROM shadow.audit_export_bundles) AS shadow_bundles",
          )
        ).rows,
      ).toEqual([{ marks: 0, bundles: 1, shadow_marks: 0, shadow_bundles: 0 }]);
    } finally {
      await client.query("RESET search_path");
    }
  });
});

describe("rows from before the start", () => {
  beforeEach(() => startAuditExport(db));

  // Rows as an installation that turned the export on after them holds them:
  // written, unmarked.
  const unmarked = async (table: keyof typeof INSERT, count: number) => {
    const workspaceId = await workspace();
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1)
      ids.push(await row(table, index % 2 === 0 ? workspaceId : null, 1));
    const asTriggerMarked = (await marksOf(table)).map((mark) => [
      mark.id,
      mark.workspace_id,
    ]);
    await client.query("DELETE FROM audit_export_marks");
    return { ids, asTriggerMarked };
  };
  const backlog = (table: AuditExportTable, maxRows: number) =>
    markAuditExportBacklog(db, { table, maxRows });
  const marked = async (table: AuditExportTable) =>
    (await marksOf(table)).map((mark) => [mark.id, mark.workspace_id]).sort();

  test.each(PLAIN_TABLES)(
    "of %s are marked a page at a time from where the last call stopped, with the workspace the trigger gives, until none is left",
    async (table) => {
      const { ids, asTriggerMarked } = await unmarked(table, 5);
      expect(await backlog(table, 2)).toEqual({ marked: 2, done: false });
      expect(await marked(table)).toHaveLength(2);
      expect(await backlog(table, 2)).toEqual({ marked: 2, done: false });
      expect(await backlog(table, 2)).toEqual({ marked: 1, done: true });
      expect(await marked(table)).toEqual(asTriggerMarked.sort());
      expect(ids).toHaveLength(5);
      // Done stays done: a mark taken down since is not put back.
      await client.query("DELETE FROM audit_export_marks");
      expect(await backlog(table, 2)).toEqual({ marked: 0, done: true });
      expect(await marked(table)).toEqual([]);
    },
  );

  test("an installation whose export started before inbound events were audited takes the ones from before with its next start", async () => {
    const workspaceId = await workspace();
    const before = await row("inbound_events", workspaceId, 1);
    await client.query("DELETE FROM audit_export_marks");
    await client.query(
      "DELETE FROM audit_export_backfills WHERE table_name = 'inbound_events'",
    );
    expect(await backlog("inbound_events", 10)).toEqual({
      marked: 0,
      done: false,
    });
    expect(await startAuditExport(db)).toBe("started");
    // Dated past the start's margin, so it is its trigger's to mark alone.
    await client.query(
      INSERT.inbound_events.replace("now() -", "now() + interval '1 day' -"),
      [workspaceId, 0],
    );
    await client.query("DELETE FROM audit_export_marks");
    expect(await backlog("inbound_events", 10)).toEqual({
      marked: 1,
      done: true,
    });
    expect(await marked("inbound_events")).toEqual([[before, workspaceId]]);
  });

  test("a call that fails part way marks nothing and moves nothing, and the next goes on from the same place", async () => {
    const { asTriggerMarked } = await unmarked("authz_decisions", 4);
    expect(await backlog("authz_decisions", 2)).toEqual({
      marked: 2,
      done: false,
    });
    const before = await marked("authz_decisions");
    await expect(
      db.transaction(async (tx) => {
        await markAuditExportBacklog(tx, {
          table: "authz_decisions",
          maxRows: 2,
        });
        throw new Error("cut off");
      }),
    ).rejects.toThrow("cut off");
    expect(await marked("authz_decisions")).toEqual(before);
    expect(await backlog("authz_decisions", 2)).toEqual({
      marked: 2,
      done: false,
    });
    expect(await backlog("authz_decisions", 2)).toEqual({
      marked: 0,
      done: true,
    });
    expect(await marked("authz_decisions")).toEqual(asTriggerMarked.sort());
  });

  test("a row already marked keeps its mark and its version", async () => {
    const id = await row("receipts", null, 1);
    const before = await marksOf("receipts");
    expect(await backlog("receipts", 10)).toEqual({ marked: 0, done: true });
    expect(await marksOf("receipts")).toEqual(before);
    expect(before.map((mark) => mark.id)).toEqual([id]);
  });

  test("a row written after the first call is left to its trigger: once exported it is not marked again", async () => {
    const { ids } = await unmarked("authz_decisions", 3);
    expect(await backlog("authz_decisions", 1)).toEqual({
      marked: 1,
      done: false,
    });
    await client.query(
      "UPDATE audit_export_backfills SET through_at = now() - interval '1 minute'",
    );
    const later = await row("authz_decisions", null);
    await client.query("DELETE FROM audit_export_marks WHERE row_id = $1", [
      later,
    ]);
    // Two rows left, one a call, and the call that finds none.
    let calls = 0;
    while (!(await backlog("authz_decisions", 1)).done) {
      calls += 1;
      if (calls > 5) throw new Error("the backlog never ends");
    }
    expect((await marked("authz_decisions")).map(([id]) => id)).toEqual(
      [...ids].sort(),
    );
  });

  test("a row dated at the very microsecond the table started is marked, and one a microsecond later is not", async () => {
    const { ids } = await unmarked("receipts", 2);
    const [at, after] = ids;
    await client.query(
      "UPDATE receipts SET created_at = (SELECT through_at FROM audit_export_backfills WHERE table_name = 'receipts') WHERE id = $1",
      [at],
    );
    await client.query(
      "UPDATE receipts SET created_at = (SELECT through_at + interval '1 microsecond' FROM audit_export_backfills WHERE table_name = 'receipts') WHERE id = $1",
      [after],
    );
    await client.query("DELETE FROM audit_export_marks");
    expect(await backlog("receipts", 10)).toEqual({ marked: 1, done: true });
    expect((await marked("receipts")).map(([id]) => id)).toEqual([at]);
  });
});
