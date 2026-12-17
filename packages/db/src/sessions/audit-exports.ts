import { type SQL, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { authzDecisionsAuditSource } from "../access-control/index.ts";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  auditExportBackfills,
  auditExportMarks,
  egressAccesses,
  egressDenials,
  receipts,
  sessions,
  toolCallAudits,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Audit rows on their way to the bucket. The database stays the record: once
 * the export has started, a trigger marks a row in the transaction that
 * writes it
 * (audit_export_marks), the export takes the marked rows of one table and
 * one workspace as a bundle, and once the object that holds them is created,
 * held and read back, confirming it records the bundle and takes down the
 * marks. A row that changed in between keeps its mark, at a larger version,
 * and goes out again: a reader takes the largest version of a row as what it
 * is now. Nothing here talks to the bucket.
 */

/**
 * The audited tables, each with a trigger that marks its rows, in the order
 * startAuditExport locks them: two starts at once take them in the same
 * order, so neither waits on the other in a cycle.
 */
export const AUDIT_EXPORT_TABLES = [
  "receipts",
  "authz_decisions",
  "tool_call_audits",
  "egress_denials",
  "egress_accesses",
] as const;
export type AuditExportTable = (typeof AUDIT_EXPORT_TABLES)[number];

type AuditSource = {
  readonly table: PgTable;
  /** The column that dates a row. */
  readonly at: string;
  /** The workspace of row `t`, as the table's trigger reads it. */
  readonly workspace: SQL;
};

const UUID_TEXT =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

// Read when called: access-control's index may still be loading when this
// module is.
function sourceOf(table: AuditExportTable): AuditSource {
  switch (table) {
    case "receipts":
      return {
        table: receipts,
        at: "created_at",
        workspace: sql`CASE WHEN t.owner_id ~ ${UUID_TEXT} THEN t.owner_id::uuid END`,
      };
    case "authz_decisions":
      return authzDecisionsAuditSource();
    case "tool_call_audits":
      return {
        table: toolCallAudits,
        at: "at",
        workspace: sql`t.workspace_id`,
      };
    case "egress_denials":
      return {
        table: egressDenials,
        at: "created_at",
        workspace: sql`(SELECT s.workspace_id FROM ${sessions} s WHERE s.id = t.session_id)`,
      };
    case "egress_accesses":
      return {
        table: egressAccesses,
        at: "first_allowed_at",
        workspace: sql`t.workspace_id`,
      };
  }
}

/**
 * Starts the export: from here on the triggers mark every audit row as it is
 * written or changed, and each table's rows from before are left to
 * markAuditExportBacklog. Once started it stays started, the export turned
 * off or not.
 *
 * All five tables start in one transaction, locked in AUDIT_EXPORT_TABLES
 * order, each waiting a moment for the writes of that table under way. A
 * wait that runs out, or a deadlock with a transaction writing the tables in
 * another order, rolls the whole start back and is "busy": nothing is
 * started, and the next call begins again from the first table. Any other
 * failure is thrown.
 */
export async function startAuditExport(
  db: Database,
): Promise<"started" | "busy"> {
  try {
    await db.transaction(async (tx) => {
      for (const table of AUDIT_EXPORT_TABLES)
        await tx.execute(sql`SELECT audit_export_start(${table})`);
    });
    return "started";
  } catch (error) {
    if (findPgError(error, "55P03") || findPgError(error, "40P01"))
      return "busy";
    throw error;
  }
}

export type AuditExportRow = {
  id: string;
  /** The mark's version when the row was read, as the database's digits. */
  version: string;
  /** When the row is dated: UTC, with every microsecond. */
  at: string;
  /** `{"table", "id", "version", "row"}`, the row as Postgres prints it. */
  line: string;
};

export type AuditExportBundle = {
  table: AuditExportTable;
  workspaceId: string | null;
  /** By time and id. */
  rows: AuditExportRow[];
};

/**
 * The next bundle of a table: the rows of the workspace whose mark has
 * waited longest, oldest marks first, at most `maxRows` of them and
 * `maxBytes` of lines (always one row). A mark younger than `settledForMs`
 * is left for a later pass, so a row that changes every few seconds goes out
 * once it rests and not at each change; `marked_at` is when the mark first
 * went up, so one that never rests still goes out. Null when nothing is due.
 *
 * One statement reads the marks and their rows, so each line is the row at
 * the version it is returned with. A mark whose row is gone is passed over.
 */
export async function pickAuditExportBundle(
  db: Database,
  input: {
    table: AuditExportTable;
    settledForMs: number;
    maxRows: number;
    maxBytes: number;
  },
): Promise<AuditExportBundle | null> {
  const { table } = input;
  const source = sourceOf(table);
  const at = sql`t.${sql.identifier(source.at)}`;
  const due = sql`m.table_name = ${table} AND m.marked_at <= statement_timestamp() - make_interval(secs => ${input.settledForMs / 1000}::double precision)`;
  const rows = rowsOf<AuditExportRow & { workspace_id: string | null }>(
    await db.execute(sql`
      WITH head AS (
        SELECT m.workspace_id FROM ${auditExportMarks} m
        JOIN ${source.table} t ON t.id = m.row_id
        WHERE ${due}
        ORDER BY m.marked_at LIMIT 1
      )
      SELECT p.id, p.version, p.workspace_id, p.at, p.line FROM (
        SELECT m.row_id::text AS id, m.version::text AS version,
          m.workspace_id::text AS workspace_id, ${at} AS dated, t.id AS row_id,
          to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
          json_build_object('table', ${table}::text, 'id', m.row_id,
            'version', m.version, 'row', to_jsonb(t))::text AS line
        FROM head
        JOIN ${auditExportMarks} m ON ${due}
          AND m.workspace_id IS NOT DISTINCT FROM head.workspace_id
        JOIN ${source.table} t ON t.id = m.row_id
        ORDER BY m.marked_at, m.row_id LIMIT ${input.maxRows}
      ) p ORDER BY p.dated, p.row_id`),
  );
  const first = rows[0];
  if (first === undefined) return null;
  const bundle: AuditExportRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    bytes += Buffer.byteLength(row.line, "utf8") + 1;
    if (bundle.length > 0 && bytes > input.maxBytes) break;
    bundle.push({
      id: row.id,
      version: row.version,
      at: row.at,
      line: row.line,
    });
  }
  return { table, workspaceId: first.workspace_id, rows: bundle };
}

/**
 * Records a bundle's object and takes down the marks of its rows, in one
 * statement of audit_export_confirm, the only way a mark comes down while
 * its row stays. Only marks still at the version the bundle holds go. The
 * number taken down; null, with nothing changed, when the object is already
 * recorded.
 */
export async function confirmAuditExportBundle(
  db: Database,
  input: {
    table: AuditExportTable;
    workspaceId: string | null;
    objectKey: string;
    versionId: string;
    /** Of the object as stored. */
    sha256: string;
    rows: readonly Pick<AuditExportRow, "id" | "version" | "at">[];
  },
): Promise<number | null> {
  const first = input.rows[0];
  const last = input.rows.at(-1);
  if (first === undefined || last === undefined) {
    throw new Error("An audit export bundle holds at least one row");
  }
  const marks = JSON.stringify(
    input.rows.map(({ id, version }) => ({ id, version })),
  );
  const [row] = rowsOf<{ cleared: number | null }>(
    await db.execute(sql`
      SELECT audit_export_confirm(${input.objectKey}, ${input.versionId},
        ${input.sha256}, ${input.table}, ${input.workspaceId}::uuid,
        ${first.at}::timestamptz, ${last.at}::timestamptz,
        ${marks}::jsonb) AS cleared`),
  );
  return row?.cleared ?? null;
}

/**
 * Marks the next `maxRows` rows of a table from before the export started,
 * where the last call stopped: the rows dated up to the table's start, in id
 * order. A row already marked keeps its mark. `done` once none is left; a
 * call that finds another one at work, or the table not started, marks
 * nothing.
 */
export function markAuditExportBacklog(
  db: Database,
  input: { table: AuditExportTable; maxRows: number },
): Promise<{ marked: number; done: boolean }> {
  const { table } = input;
  const source = sourceOf(table);
  return db.transaction(async (tx) => {
    const [progress] = rowsOf<{ done: boolean }>(
      await tx.execute(sql`
        SELECT done_at IS NOT NULL AS done FROM ${auditExportBackfills}
        WHERE table_name = ${table} FOR UPDATE SKIP LOCKED`),
    );
    if (progress === undefined) return { marked: 0, done: false };
    if (progress.done) return { marked: 0, done: true };
    const [page] = rowsOf<{
      read: number;
      marked: number;
      last: string | null;
    }>(
      await tx.execute(sql`
        WITH page AS (
          SELECT t.id, ${source.workspace} AS workspace_id
          FROM ${source.table} t, ${auditExportBackfills} b
          WHERE b.table_name = ${table}
            AND t.${sql.identifier(source.at)} <= b.through_at
            AND (b.after_id IS NULL OR t.id > b.after_id)
          ORDER BY t.id LIMIT ${input.maxRows}
        ), marked AS (
          INSERT INTO ${auditExportMarks} (table_name, row_id, workspace_id, version)
          SELECT ${table}, page.id, page.workspace_id,
            nextval('public.audit_export_version_seq')
          FROM page
          ON CONFLICT (table_name, row_id) DO NOTHING
          RETURNING 1
        )
        SELECT (SELECT count(*)::int FROM page) AS read,
          (SELECT count(*)::int FROM marked) AS marked,
          (SELECT id::text FROM page ORDER BY id DESC LIMIT 1) AS last`),
    );
    const read = page?.read ?? 0;
    const done = read < input.maxRows;
    await tx.execute(sql`
      UPDATE ${auditExportBackfills}
      SET after_id = coalesce(${page?.last ?? null}::uuid, after_id),
        done_at = CASE WHEN ${done} THEN statement_timestamp() END
      WHERE table_name = ${table}`);
    return { marked: page?.marked ?? 0, done };
  });
}
