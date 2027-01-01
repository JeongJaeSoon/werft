import {
  ADMISSION_STATE_VALUES,
  LOOK_AROUND_UNPOSTED_REASON_VALUES,
  RECEIPT_STATUS_VALUES,
  SESSION_SCOPE_VALUES,
  SESSION_STATUS_VALUES,
  type SlackUserKind,
  WAIT_TARGET_KIND_VALUES,
  type WaitTargetKind,
} from "@werft-ai/contracts";
import { getTableColumns, sql } from "drizzle-orm";
import { customType, type PgTable, pgEnum } from "drizzle-orm/pg-core";

export const bytea = customType<{ data: Uint8Array }>({
  dataType() {
    return "bytea";
  },
});

/**
 * Takes columns out of the statements drizzle writes, ahead of the release
 * that drops them. A column can go only once no running release names it, and
 * drizzle names every declared column: in an INSERT that gives it no value,
 * and in a bare `select()`. An INSERT leaves out the ones named here, whose
 * database default then applies; a read selects the table's set in
 * `live-columns.ts`.
 *
 * The declaration stays until the drop, or `db:generate` would write the drop.
 */
export function retireColumns<
  T extends PgTable,
  K extends keyof T["_"]["columns"] & string,
>(table: T, ...retired: K[]): void {
  const columns = getTableColumns(table);
  for (const name of retired) {
    const column = columns[name];
    if (column === undefined) throw new Error(`no such column: ${name}`);
    // What drizzle asks of a generated column; its types leave it out.
    Object.assign(column, { shouldDisableInsert: () => true });
  }
}

/**
 * Who someone was to the workspace when they wrote a row. `unknown`: nobody
 * could tell, so not a member.
 */
export type PersonKind = SlackUserKind | "unknown";

/**
 * Reasons whose columns hold another name than the code and the API use: a
 * check constraint or an earlier release still reads the stored one.
 */
const STORED_REASONS: ReadonlyMap<string, string> = new Map([
  ["no_active_settings", "no_active_release"],
  ["settings_refused", "release_refused"],
  ["settings_unreadable", "release_unreadable"],
]);
const READ_REASONS: ReadonlyMap<string, string> = new Map(
  [...STORED_REASONS].map(([reason, stored]) => [stored, reason]),
);

/** The name `reason` is stored under. */
export const storedReason = (reason: string): string =>
  STORED_REASONS.get(reason) ?? reason;

/** The reason a stored name stands for. `R` is what the column can hold. */
export const readReason = <R extends string>(stored: string): R =>
  (READ_REASONS.get(stored) ?? stored) as R;

/** The largest `sessions.cost_usd` numeric(14, 6) holds; sums saturate here. */
export const MAX_SESSION_COST_USD = 99_999_999.999999;

export const sessionStatus = pgEnum("session_status", SESSION_STATUS_VALUES);
export const admissionState = pgEnum("admission_state", ADMISSION_STATE_VALUES);
export const receiptStatus = pgEnum("receipt_status", RECEIPT_STATUS_VALUES);

/**
 * The receipts a person is told of, in Slack or by a notice in the console, as
 * `receipts_member_notice_idx` holds them. Password resets have an index of
 * their own: `toldReceipts` reads both.
 */
export const MEMBER_NOTICE_RECEIPT_OPERATIONS = [
  "revoke_api_key",
  "transfer_primary_owner",
  "set_primary_owner",
  "disconnect_slack_system_app",
  "delete_slack_app",
  "link_login_method",
  "unlink_login_method",
  "change_member_role",
  "accept_invite",
  "recover_admin",
  "recover_owner",
] as const;
export const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");

export type StoredWaitKind = Exclude<WaitTargetKind, "time">;
/**
 * The kinds a wait's row and its events' say. A `time` is stored as a reply
 * to a thread, told apart by its `due_at` and its events' source: the version
 * before it answers no page that has a kind it does not know.
 */
export const STORED_WAIT_KIND_VALUES: readonly StoredWaitKind[] =
  WAIT_TARGET_KIND_VALUES.filter((kind) => kind !== "time");
export const storedWaitKind = (kind: WaitTargetKind): StoredWaitKind =>
  kind === "time" ? "slack_reply" : kind;
/** The kind of `agent_waits` row `aw`, a time told apart. */
export const WAIT_KIND_OF_AW = sql.raw(
  "CASE WHEN aw.due_at IS NULL THEN aw.target_kind ELSE 'time' END",
);
export const textArrayLiteral = (values: readonly string[]) =>
  sql.raw(`ARRAY[${sqlList(values)}]::text[]`);
export const SESSION_SCOPES_SQL = textArrayLiteral(SESSION_SCOPE_VALUES);
export const UNPOSTED_REASONS_SQL = sql.raw(
  sqlList(LOOK_AROUND_UNPOSTED_REASON_VALUES),
);
// `<@` ignores dimensions, so a nested array would pass containment and come
// back where TypeScript expects string[]. Empty arrays have no dimensions.
export const oneDimensional = (column: unknown) =>
  sql`coalesce(array_ndims(${column}), 1) = 1`;
