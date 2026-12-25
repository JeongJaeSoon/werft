import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * "running", or why the export sends nothing: the object store is turned
 * off, the reconciler has no key file, its key is not the database's, the
 * object store failed, or some rows could not be read or confirmed.
 */
export type AuditExportState =
  | "running"
  | "object_store_disabled"
  | "key_missing"
  | "key_differs"
  | "object_store_failed"
  | "rows_failed";

/**
 * The version an audit row's mark carries: one value per write of the row,
 * larger for a later write, also after its mark came down in between. Writes
 * of one row wait on that row, so they take their values in order.
 */
export const auditExportVersionSeq = pgSequence("audit_export_version_seq");

/**
 * Since when the installation exports its audit rows: one row, absent until
 * an owner first turns the export on, and kept when it is turned off, as the
 * rows written meanwhile are to go out once it is on again. Without it the
 * triggers write nothing. Written only by audit_export_start.
 */
export const auditExportStart = pgTable(
  "audit_export_start",
  {
    /** Always true; with the check, what keeps the table to one row. */
    id: boolean().primaryKey().default(true),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  },
  (table) => [check("audit_export_start_single_row_check", sql`${table.id}`)],
);

/**
 * An audit row still to be copied to the bucket, as (table, row id). Once
 * the export has started, a trigger on each audited table writes it in the
 * transaction that writes the row, and raises `version` when the row changes again; `marked_at` stays
 * the time it first went up. It comes down only through
 * audit_export_confirm, with the bundle that holds that version of the row,
 * or with the row itself. `workspace_id` is the row's workspace as the
 * trigger read it, null for a row of no workspace.
 */
export const auditExportMarks = pgTable(
  "audit_export_marks",
  {
    tableName: text("table_name").notNull(),
    rowId: uuid("row_id").notNull(),
    workspaceId: uuid("workspace_id"),
    version: bigint({ mode: "number" }).notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tableName, table.rowId] }),
    // The oldest marks of a table, which the export takes first.
    index("audit_export_marks_oldest_idx").on(table.tableName, table.markedAt),
  ],
);

/**
 * One object of exported audit rows: `row_count` rows of one table and one
 * workspace, as gzip JSON Lines at `object_key`, version `version_id`, held.
 * `sha256` is of the object as stored; the two times are those of its first
 * and last row. Written only by audit_export_confirm and never changed: an
 * object in the bucket that no row here names is a copy left by a pass that
 * stopped before it confirmed.
 */
export const auditExportBundles = pgTable(
  "audit_export_bundles",
  {
    objectKey: text("object_key").primaryKey(),
    versionId: text("version_id").notNull(),
    sha256: text().notNull(),
    tableName: text("table_name").notNull(),
    workspaceId: uuid("workspace_id"),
    rowCount: integer("row_count").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_export_bundles_table_idx").on(
      table.tableName,
      table.workspaceId,
      table.firstAt,
    ),
    check(
      "audit_export_bundles_rows_check",
      sql`${table.rowCount} > 0 AND ${table.firstAt} <= ${table.lastAt}`,
    ),
  ],
);

/**
 * How the export went when the reconciler last looked: one row, absent until
 * a first pass with the export on. `state` is "running", or why nothing goes
 * out, since `state_since`; `locked` is whether the bucket holds each object
 * against deletion. Read by the console's status line and by nothing that
 * decides.
 */
export const auditExportStatus = pgTable(
  "audit_export_status",
  {
    /** Always true; with the check, what keeps the table to one row. */
    id: boolean().primaryKey().default(true),
    state: text().$type<AuditExportState>().notNull(),
    stateSince: timestamp("state_since", { withTimezone: true }).notNull(),
    locked: boolean(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
  },
  (table) => [check("audit_export_status_single_row_check", sql`${table.id}`)],
);

/**
 * How far the marking of an audited table's rows from before the export
 * started has come: rows written up to `through_at` are read in id order,
 * `after_id` is the last one read, and `done_at` is set once none is left.
 * audit_export_start writes the row; no row, no marking. Only
 * audit_export_backlog moves it on: a row moved past by hand would never be
 * exported.
 */
export const auditExportBackfills = pgTable("audit_export_backfills", {
  tableName: text("table_name").primaryKey(),
  throughAt: timestamp("through_at", { withTimezone: true }).notNull(),
  afterId: uuid("after_id"),
  doneAt: timestamp("done_at", { withTimezone: true }),
});
