import { randomUUID } from "node:crypto";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { authzDecisionsAuditSource } from "../access-control/index.ts";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  auditExportMarks,
  egressAccesses,
  egressDenials,
  launchPlans,
  receipts,
  toolCallAudits,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { auditExportProof } from "./audit-export-key.ts";
import { receiptRowExported } from "./receipt-memory.ts";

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
  "launch_plans",
  "inbound_events",
] as const;
export type AuditExportTable = (typeof AUDIT_EXPORT_TABLES)[number];

type AuditSource = {
  readonly table: SQLWrapper;
  /** The column that dates a row. */
  readonly at: string;
  /** More keys of a line, before `row`, read off the row `t`. */
  readonly beside?: SQL;
  /** The row `t` as jsonb, where not all of it goes out as stored. */
  readonly row?: SQL;
};

// Read when called: access-control's index may still be loading when this
// module is.
function sourceOf(table: AuditExportTable): AuditSource {
  switch (table) {
    case "receipts":
      return { table: receipts, at: "created_at", row: receiptRowExported() };
    case "authz_decisions":
      return authzDecisionsAuditSource();
    case "tool_call_audits":
      return { table: toolCallAudits, at: "at" };
    case "egress_denials":
      return { table: egressDenials, at: "created_at" };
    case "egress_accesses":
      return { table: egressAccesses, at: "first_allowed_at" };
    // The whole row, the RuntimeClass name included: the export is the
    // operator's.
    case "launch_plans":
      return { table: launchPlans, at: "created_at" };
    // By its name alone: sessions read nothing of what the agent hears.
    case "inbound_events":
      return { table: sql.identifier(table), at: "received_at" };
  }
}

/**
 * Starts the export: from here on the triggers mark every audit row as it is
 * written or changed, and each table's rows from before are left to
 * markAuditExportBacklog. Once started it stays started, the export turned
 * off or not.
 *
 * All the tables start in one transaction, locked in AUDIT_EXPORT_TABLES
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
    /** Rows passed over, by their ids. */
    except?: readonly string[];
  },
): Promise<AuditExportBundle | null> {
  const { table, except = [] } = input;
  const source = sourceOf(table);
  const at = sql`t.${sql.identifier(source.at)}`;
  const due = sql`m.table_name = ${table} AND m.marked_at <= statement_timestamp() - make_interval(secs => ${input.settledForMs / 1000}::double precision)${except.length === 0 ? sql`` : sql` AND m.row_id <> ALL(${sql.param([...except])}::uuid[])`}`;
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
            'version', m.version,${source.beside === undefined ? sql`` : sql` ${source.beside},`}
            'row', ${source.row ?? sql`to_jsonb(t)`})::text AS line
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

/** Whether the database would take a confirmation made with this key. */
export async function auditExportKeyMatches(
  db: Database,
  key: string,
): Promise<boolean> {
  const text = randomUUID();
  const [row] = rowsOf<{ matches: boolean }>(
    await db.execute(
      sql`SELECT audit_export_key_matches(${text}, ${auditExportProof(key, "match", text)}) AS matches`,
    ),
  );
  return row?.matches ?? false;
}

/**
 * Records a bundle's object and takes down the marks of its rows, in one
 * statement of audit_export_confirm, the only way a mark comes down while
 * its row stays. Only marks still at the version the bundle holds go. The
 * number taken down; null, with nothing changed, when the object is already
 * recorded; "key_differs", with nothing changed, when `key` is not the
 * database's.
 */
export async function confirmAuditExportBundle(
  db: Database,
  key: string,
  input: {
    table: AuditExportTable;
    workspaceId: string | null;
    objectKey: string;
    versionId: string;
    /** Of the object as stored. */
    sha256: string;
    rows: readonly Pick<AuditExportRow, "id" | "version" | "at">[];
  },
): Promise<number | null | "key_differs"> {
  const first = input.rows[0];
  const last = input.rows.at(-1);
  if (first === undefined || last === undefined) {
    throw new Error("An audit export bundle holds at least one row");
  }
  const bundle = JSON.stringify({
    object_key: input.objectKey,
    version_id: input.versionId,
    sha256: input.sha256,
    table: input.table,
    workspace_id: input.workspaceId,
    first_at: first.at,
    last_at: last.at,
    rows: input.rows.map(({ id, version }) => ({ id, version })),
  });
  try {
    const [row] = rowsOf<{ cleared: number | null }>(
      await db.execute(
        sql`SELECT audit_export_confirm(${bundle}, ${auditExportProof(key, "confirm", bundle)}) AS cleared`,
      ),
    );
    return row?.cleared ?? null;
  } catch (error) {
    if (findPgError(error, "WX001")) return "key_differs";
    throw error;
  }
}

/**
 * Marks the next `maxRows` rows of a table from before the export started,
 * where the last call stopped: the rows dated up to the table's start, and a
 * few minutes on for an app whose clock runs ahead, in id order. A row
 * already marked keeps its mark. `done` once none is left; a
 * call that finds another one at work, or the table not started, marks
 * nothing. One statement of audit_export_backlog, the only way the progress
 * moves on.
 */
export async function markAuditExportBacklog(
  db: Database,
  input: { table: AuditExportTable; maxRows: number },
): Promise<{ marked: number; done: boolean }> {
  const [page] = rowsOf<{ marked: number; done: boolean }>(
    await db.execute(sql`
      SELECT marked, done
      FROM audit_export_backlog(${input.table}, ${input.maxRows}::int)`),
  );
  if (page === undefined)
    throw new Error("audit_export_backlog returned no row");
  return { marked: page.marked, done: page.done };
}
