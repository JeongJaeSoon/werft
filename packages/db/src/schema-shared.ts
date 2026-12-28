import {
  ADMISSION_STATE_VALUES,
  AUDIENCE_KIND_VALUES,
  type AuthorizationAction,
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

/** The largest `sessions.cost_usd` numeric(14, 6) holds; sums saturate here. */
export const MAX_SESSION_COST_USD = 99_999_999.999999;

export const sessionStatus = pgEnum("session_status", SESSION_STATUS_VALUES);
export const admissionState = pgEnum("admission_state", ADMISSION_STATE_VALUES);
export const receiptStatus = pgEnum("receipt_status", RECEIPT_STATUS_VALUES);

// The actions a grants row may hold, which its CHECK constraints pin: a
// subset of the contract's AUTHORIZATION_ACTION_VALUES.
export const GRANT_ACTION_VALUES = [
  "workspace.read",
  "workspace.manage",
  "agent.manage",
  "binding.manage",
  "binding.approve",
  "routine.manage",
  "session.read",
  "session.submit",
  "session.approve",
  "session.control",
  "session.recover",
  "memory.read",
  "memory.write",
  "artifact.read",
  "delivery.send",
] as const satisfies readonly AuthorizationAction[];
// Still exported from here, as before the contracts held it.
export { AUDIENCE_KIND_VALUES };
export const GRANT_RESOURCE_KIND_VALUES = [
  "workspace",
  "session",
  "invite",
  "agent",
  "agent_release",
  "surface_binding",
  "session_link",
  "dispatch",
  "memory",
  "routine",
  "artifact",
] as const;
// Which resource kinds each action may be granted on: `session.read` on a
// workspace would be a workspace-wide read smuggled in through the resource.
export const GRANT_ACTION_RESOURCE_KINDS: Record<
  (typeof GRANT_ACTION_VALUES)[number],
  readonly (typeof GRANT_RESOURCE_KIND_VALUES)[number][]
> = {
  "workspace.read": ["workspace"],
  "workspace.manage": ["workspace"],
  "agent.manage": ["workspace", "agent"],
  "binding.manage": ["workspace", "agent", "surface_binding"],
  "binding.approve": ["workspace", "agent", "surface_binding"],
  "routine.manage": ["workspace", "agent", "routine"],
  "session.read": ["session", "session_link"],
  "session.submit": ["session", "session_link", "surface_binding"],
  "session.approve": ["session", "session_link"],
  "session.control": ["session", "session_link"],
  "session.recover": ["session"],
  "memory.read": ["workspace", "agent", "memory"],
  "memory.write": ["workspace", "agent", "memory"],
  "artifact.read": ["artifact", "session"],
  "delivery.send": ["session", "session_link", "surface_binding"],
};
/** The receipts a person is told of, in Slack or by a notice in the console. */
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
export const GRANT_ACTIONS_SQL = textArrayLiteral(GRANT_ACTION_VALUES);
export const RESOURCE_KINDS_SQL = sql.raw(sqlList(GRANT_RESOURCE_KIND_VALUES));
export const AUDIENCE_KINDS_SQL = sql.raw(sqlList(AUDIENCE_KIND_VALUES));
export const UNPOSTED_REASONS_SQL = sql.raw(
  sqlList(LOOK_AROUND_UNPOSTED_REASON_VALUES),
);
// `actions` must be a subset of what the row's resource kind admits.
export const ACTIONS_FOR_RESOURCE_SQL = sql.raw(
  `CASE "resource_kind" ${GRANT_RESOURCE_KIND_VALUES.map((kind) => {
    const allowed = GRANT_ACTION_VALUES.filter((action) =>
      GRANT_ACTION_RESOURCE_KINDS[action].includes(kind),
    );
    return `WHEN '${kind}' THEN ARRAY[${sqlList(allowed)}]::text[]`;
  }).join(" ")} ELSE ARRAY[]::text[] END`,
);
// `<@` ignores dimensions, so a nested array would pass containment and come
// back where TypeScript expects string[]. Empty arrays have no dimensions.
export const oneDimensional = (column: unknown) =>
  sql`coalesce(array_ndims(${column}), 1) = 1`;
