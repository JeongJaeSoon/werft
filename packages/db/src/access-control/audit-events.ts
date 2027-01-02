import {
  AUDIT_RETENTION_DEFAULT_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  type AuditEvent,
  GITHUB_MCP_SERVER,
  type ReceiptOperation,
} from "@werft-ai/contracts";
import type { AuditLogFilter, AuditLogReader } from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  type AuditCursor,
  decodeAuditCursor,
  encodeAuditCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  authzDecisionRepeats,
  authzDecisions,
  memberships,
  receipts,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// UTC with every microsecond: the cursor compares what Postgres stores, and
// a JS Date would cut it to milliseconds.
function atText(column: PgColumn): SQL<string> {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

// Rows older than the workspace's retention stay in the table; this window is
// what the list shows of them.
async function retentionStart(db: Database, ownerId: string): Promise<string> {
  const rows = rowsOf<{ start: string }>(
    await db.execute(sql`
      SELECT to_char(
        (statement_timestamp() - make_interval(days => greatest(
          ${AUDIT_RETENTION_MIN_DAYS}::int,
          coalesce(
            CASE WHEN jsonb_typeof(w.settings -> 'audit_retention_days') = 'number'
              THEN floor((w.settings ->> 'audit_retention_days')::numeric)::int END,
            ${AUDIT_RETENTION_DEFAULT_DAYS}::int
          )
        ))) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ) AS start
      FROM ${workspaces} w WHERE w.id::text = ${ownerId}`),
  );
  const start = rows[0]?.start;
  // Reading with the default instead could show rows a shorter window hides.
  if (start === undefined) throw new Error("workspace retention unreadable");
  return start;
}

type ReceiptActor = {
  principal?: { kind?: string; id?: string };
  actor_user_id?: string | null;
  agent_id?: string | null;
} | null;

type TargetRef = {
  session_id?: string;
  resource?: { kind?: string; id?: string };
  user_id?: string;
};

function receiptTarget(ref: TargetRef): AuditEvent["target"] {
  if (typeof ref.session_id === "string") {
    return { kind: "session", id: ref.session_id };
  }
  if (typeof ref.resource?.kind === "string") {
    return { kind: ref.resource.kind, id: ref.resource.id ?? null };
  }
  if (typeof ref.user_id === "string") return { kind: "user", id: ref.user_id };
  return { kind: "unknown", id: null };
}

// Descending (at, kind, id): every part is fixed-width or compared as the
// database orders it (lowercase uuid text sorts as the uuid does).
function newerFirst(a: AuditEvent, b: AuditEvent): number {
  const x = `${a.at} ${a.kind} ${a.id}`;
  const y = `${b.at} ${b.kind} ${b.id}`;
  return x === y ? 0 : x > y ? -1 : 1;
}

// The full (at, kind, id) triple against each table's fixed kind, so a row
// of the other table at the same instant is neither skipped nor repeated.
function before(
  cursor: AuditCursor | null,
  at: PgColumn,
  kind: AuditEvent["kind"],
  id: PgColumn,
): SQL | undefined {
  return cursor
    ? sql`(${at}, ${kind}::text, ${id}) < (${cursor.at}::timestamptz, ${cursor.kind}::text, ${cursor.id}::uuid)`
    : undefined;
}

// An agent's GitHub write leaves a start record before GitHub is called and
// the service's own receipt after, both with the call's request id: listed as
// one line, the service's. A start record with nothing beside it, a call cut
// off before the service wrote anything, stays listed.
const notPairedGitHubStart = sql`NOT (
  ${receipts.operation} = 'call_mcp'
  AND ${receipts.status} = 'accepted'
  AND ${receipts.result} ->> 'server_id' = ${GITHUB_MCP_SERVER}
  AND ${receipts.requestId} IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM ${receipts} AS same_call
    WHERE same_call.owner_id = ${receipts.ownerId}
      AND same_call.request_id = ${receipts.requestId}
      AND same_call.id <> ${receipts.id}
  )
)`;

// What an agent did in its session, or its conversation, whose result names
// that agent as `agent_id` (receipt-agent-refs.ts). On a session nobody created
// they carry no actor at all. Elsewhere `agent_id` is the agent a command was
// about.
const AGENT_OPERATIONS = [
  "arm_wait",
  "hand_off_work",
  "call_mcp",
  "fetch_github_package",
  "fetch_package",
  "mint_github_token",
  "dispatch_workflow",
  "rerun_workflow",
  "review_pull_request",
  "merge_pull_request",
  "answer_comment",
  "attach_repository",
] as const satisfies readonly ReceiptOperation[];

// A push names no agent: the platform pushes for a session, and the
// session's release says whose it is. Cleanup keeps that column.
const pushAgentId = sql<string | null>`(
  SELECT ${agentReleases.agentId}::text
  FROM ${sessions}
  JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
  WHERE ${sessions.id} = (${receipts.targetRef} ->> 'session_id')::uuid
    AND ${sessions.ownerId} = ${receipts.ownerId}
)`;

// A receipt's agent: its actor's, else the session's agent its result names
// or, for a push, its session's.
const receiptAgentId = sql<string | null>`coalesce(
  ${receipts.actor} ->> 'agent_id',
  CASE
    WHEN ${inArray(receipts.operation, [...AGENT_OPERATIONS])}
      THEN ${receipts.result} ->> 'agent_id'
    WHEN ${receipts.operation} = 'push' THEN ${pushAgentId}
  END
)`;

// The routine a call's or a push request's receipt names (the turn that asked
// was a routine run's), as the uuid it was written as.
const routineIdOf = sql<string | null>`CASE
  WHEN ${inArray(receipts.operation, ["call_mcp", "request_push", "push"])}
    AND ${receipts.result} ->> 'routine_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN ${receipts.result} ->> 'routine_id' END`;

const noActor = sql`coalesce(jsonb_typeof(${receipts.actor}), 'null') = 'null'`;

// What started the check of a skill repository that wrote a receipt by itself
// (`by: sync`), which has no actor: whoever asked for the check, if anyone did.
// A receipt from before the trigger was kept says nothing here.
const syncTrigger = (field: "kind" | "user_id") => sql<string | null>`CASE
  WHEN ${receipts.result} ->> 'by' = 'sync' AND ${noActor}
  THEN coalesce(
    ${receipts.result} -> 'trigger',
    ${receipts.result} #> '{git,trigger}'
  ) ->> ${field}::text END`;

// The checks no one asks for: GitHub's word of a push, and the daily pass.
const AUTOMATIC_SYNCS = ["daily", "push", "webhook"];

const receiptUserId = sql<string | null>`coalesce(
  ${receipts.actor} ->> 'actor_user_id',
  ${syncTrigger("user_id")}
)`;

// Written by the platform alone, or with the person who asked on record. A
// command of a person or an operator that can leave one of these without an
// actor takes its name out of the list.
const AUTOMATIC_OPERATIONS = [
  "adjust_unknown_budget",
  "archive_deleted_code_channel",
  "create_egress_ca",
  "defer_inactive_session",
  "delete_conversation",
  "delete_departed_memory",
  "delete_inactive_session",
  "delete_memory_again",
  "enroll_conversation_runtime_token",
  "expire_conversation_runtime_token",
  "finish_disable_member",
  "lock_login",
  "note_slack_deactivation",
  "purge_inactive_session",
  "read_workspace_mcp_tools",
  "refuse_egress",
  "release_conversation_deletions",
  "revoke_egress_token",
  "revoke_mcp_token",
  "rotate_egress_ca",
] as const satisfies readonly ReceiptOperation[];

// What a result says wrote it, whatever the operation.
const AUTOMATIC_BY = [
  "answers_when_called",
  "env_import",
  "reconciler",
  "scheduled_check",
  "shadow_day",
  "slack_answer",
  "slack_event",
] as const;

// Operations people and operators do too: what in the result tells it apart.
const AUTOMATIC_MARKS = [
  [
    "via",
    "slack",
    [
      "block_member",
      "disable_member",
      "disconnect_slack_system_app",
      "unblock_member",
    ],
  ],
  [
    "via",
    "login_provider",
    ["block_member", "disable_member", "enable_member", "unblock_member"],
  ],
  ["via", "upgrade", ["set_primary_owner"]],
  [
    "reason_code",
    "team_without_manager",
    ["add_team_member", "set_team_member_role"],
  ],
  ["pinned_by", "claim", ["set_repository_github_app"]],
  ["from_environment", "true", ["connect_monitoring"]],
] as const satisfies readonly (readonly [
  field: string,
  value: string,
  operations: readonly ReceiptOperation[],
])[];

// What the platform did by itself. An actor alone does not tell: a receipt of a
// person no account is linked to, or of an operator's command, has none either.
const automatic = sql<boolean>`coalesce(${and(
  noActor,
  or(
    inArray(receipts.operation, [...AUTOMATIC_OPERATIONS]),
    inArray(sql`${receipts.result} ->> 'by'`, [...AUTOMATIC_BY]),
    and(
      inArray(syncTrigger("kind"), AUTOMATIC_SYNCS),
      isNull(syncTrigger("user_id")),
    ),
    ...AUTOMATIC_MARKS.map(([field, value, operations]) =>
      and(
        inArray(receipts.operation, [...operations]),
        sql`${receipts.result} ->> ${field}::text = ${value}`,
      ),
    ),
  ),
)}, false)`;

// A command on the server says so under one of these, by its operation.
const operator = sql<boolean>`coalesce(${and(
  noActor,
  sql`'operator_cli' IN (
    ${receipts.result} ->> 'by',
    ${receipts.result} ->> 'via',
    ${receipts.result} ->> 'issued_by'
  )`,
)}, false)`;

// The first receipt of the request a receipt was written again for; null on
// that one. The proxy holds a request for 75 seconds at most, so the minutes
// only keep the read to a few rows of the session. In plain text, since a
// select of one table drops the table from the columns given to it.
const firstAsked = sql<string | null>`(
  SELECT first.id FROM receipts AS first
  WHERE first.owner_id = receipts.owner_id
    AND first.target_ref ->> 'session_id' = receipts.target_ref ->> 'session_id'
    AND first.result ->> 'exchange_id' = receipts.result ->> 'exchange_id'
    AND first.created_at > receipts.created_at - interval '5 minutes'
    AND (first.created_at, first.id) < (receipts.created_at, receipts.id)
  ORDER BY first.created_at, first.id LIMIT 1)`;

// What a filter keeps of each table, so a count reads the rows a page lists.
function matching(ownerId: string, filter: AuditLogFilter, start: string) {
  const userId = filter.actor_user_id?.toLowerCase();
  const agentId = filter.agent_id?.toLowerCase();
  const window = (at: PgColumn) =>
    and(
      sql`${at} >= ${start}::timestamptz`,
      filter.from ? sql`${at} >= ${filter.from}::timestamptz` : undefined,
      filter.to ? sql`${at} < ${filter.to}::timestamptz` : undefined,
    );
  return {
    decisions:
      filter.kind === "receipt"
        ? undefined
        : and(
            eq(authzDecisions.ownerId, ownerId),
            window(authzDecisions.at),
            userId ? eq(authzDecisions.actorUserId, userId) : undefined,
            agentId ? eq(authzDecisions.agentId, agentId) : undefined,
            filter.action
              ? eq(authzDecisions.action, filter.action)
              : undefined,
            filter.outcome
              ? eq(authzDecisions.outcome, filter.outcome)
              : undefined,
            // As the partial index spells it, so the default list reads
            // past the ordinary allows without visiting them.
            filter.include_ordinary_allows === "true"
              ? undefined
              : sql`NOT ${authzDecisions.ordinaryAllow}`,
            filter.justification_category
              ? eq(
                  authzDecisions.justificationCategory,
                  filter.justification_category,
                )
              : undefined,
          ),
    receipts:
      filter.kind === "decision" || filter.justification_category
        ? undefined
        : and(
            eq(receipts.ownerId, ownerId),
            window(receipts.createdAt),
            userId ? sql`${receiptUserId} = ${userId}` : undefined,
            agentId ? sql`${receiptAgentId} = ${agentId}` : undefined,
            filter.action ? eq(receipts.operation, filter.action) : undefined,
            // Text, so an outcome that is no receipt status matches nothing
            // instead of failing the enum cast.
            filter.outcome
              ? sql`${receipts.status}::text = ${filter.outcome}`
              : undefined,
            notPairedGitHubStart,
          ),
  };
}

export function createPostgresAuditLogReader(db: Database): AuditLogReader {
  return {
    actors: (workspaceId) =>
      db
        .select({ user_id: users.id, display_name: users.displayName })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, workspaceId))
        .orderBy(asc(memberships.createdAt), asc(memberships.userId)),

    async count(ownerId, filter, stopAt) {
      const start = await retentionStart(db, ownerId);
      const where = matching(ownerId, filter, start);
      // Reads at most stopAt rows of each table: the log grows with every
      // request, and the screen needs no more than "past the cap".
      const upTo = async (
        table: typeof authzDecisions | typeof receipts,
        condition: SQL | undefined,
      ) => {
        const rows = rowsOf<{ n: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS n FROM (
              SELECT 1 FROM ${table} WHERE ${condition} LIMIT ${stopAt}
            ) AS kept`),
        );
        return rows[0]?.n ?? 0;
      };
      const [decision, receipt] = await Promise.all([
        where.decisions ? upTo(authzDecisions, where.decisions) : 0,
        where.receipts ? upTo(receipts, where.receipts) : 0,
      ]);
      return { decision, receipt };
    },

    async page(ownerId, filter, cursorText, limit) {
      const cursor = cursorText ? decodeAuditCursor(cursorText) : null;
      const start = await retentionStart(db, ownerId);
      const where = matching(ownerId, filter, start);

      const decisions =
        where.decisions === undefined
          ? []
          : await db
              .select({
                id: authzDecisions.id,
                at: atText(authzDecisions.at),
                requestId: authzDecisions.requestId,
                principalKind: authzDecisions.principalKind,
                principalId: authzDecisions.principalId,
                userId: authzDecisions.actorUserId,
                agentId: authzDecisions.agentId,
                action: authzDecisions.action,
                resourceKind: authzDecisions.resourceKind,
                resourceId: authzDecisions.resourceId,
                outcome: authzDecisions.outcome,
                reasonCode: authzDecisions.reasonCode,
                justification: authzDecisions.justification,
                justificationCategory: authzDecisions.justificationCategory,
                justificationReference: authzDecisions.justificationReference,
                turnId: authzDecisions.turnId,
                surface: sql<
                  string | null
                >`${authzDecisions.surface} ->> 'kind'`,
                count: authzDecisionRepeats.count,
                lastAt: atText(authzDecisionRepeats.lastAt),
              })
              .from(authzDecisions)
              // The count of a read is kept beside its row, which takes no
              // update; every other decision has none.
              .leftJoin(
                authzDecisionRepeats,
                eq(authzDecisionRepeats.decisionId, authzDecisions.id),
              )
              .where(
                and(
                  where.decisions,
                  before(
                    cursor,
                    authzDecisions.at,
                    "decision",
                    authzDecisions.id,
                  ),
                ),
              )
              .orderBy(desc(authzDecisions.at), desc(authzDecisions.id))
              .limit(limit + 1)
              .catch(rethrowCursorCastError);

      const receiptRows =
        where.receipts === undefined
          ? []
          : await db
              .select({
                id: receipts.id,
                at: atText(receipts.createdAt),
                requestId: receipts.requestId,
                actor: receipts.actor,
                userId: receiptUserId,
                agentId: receiptAgentId,
                mcpServer: sql<string | null>`CASE
                  WHEN ${receipts.operation} = 'call_mcp'
                  THEN ${receipts.result} ->> 'server_id' END`,
                mcpTool: sql<string | null>`${receipts.result} ->> 'tool'`,
                routineId: routineIdOf,
                operation: receipts.operation,
                targetRef: receipts.targetRef,
                status: receipts.status,
                keyName: sql<string | null>`CASE
                  WHEN ${receipts.operation} = 'revoke_api_key'
                  THEN ${receipts.result} ->> 'name' END`,
                adminReason: sql<string | null>`CASE
                  WHEN ${receipts.operation} = 'revoke_api_key'
                    AND ${receipts.result} ->> 'by_admin' = 'true'
                  THEN ${receipts.result} ->> 'reason' END`,
                // Only these fixed words leave `result` here: without them the
                // turn's one summary reads as a single refusal, and whoever
                // said how a push ended as who pushed. Of an error its code alone:
                // its message may name what this reader is not told of.
                reasonCode: sql<string | null>`CASE
                  WHEN ${receipts.operation} = 'push'
                    AND ${receipts.result} ->> 'said_by_person' = 'true'
                  THEN 'said_by_person'
                  WHEN ${receipts.operation} = 'call_mcp'
                    AND ${receipts.result} ->> 'reason' = 'more_refusals'
                  THEN 'more_refusals'
                  ELSE ${receipts.error} ->> 'code' END`,
                egressBlock: sql<boolean | null>`CASE
                  WHEN ${receipts.operation} IN
                    ('allow_egress_destination', 'remove_egress_destination')
                    AND ${receipts.result} ->> 'kind' = 'block'
                  THEN true END`,
                package: sql<AuditEvent["package"] | null>`CASE
                  WHEN ${receipts.operation} = 'fetch_package'
                  THEN jsonb_build_object(
                    'registry', ${receipts.result} ->> 'registry',
                    'name', ${receipts.result} ->> 'package',
                    'version', ${receipts.result} ->> 'version',
                    'reason', ${receipts.result} ->> 'reason_code') END`,
                renamed: sql<AuditEvent["renamed"] | null>`CASE
                  WHEN ${receipts.operation} = 'rename_workspace'
                  THEN jsonb_build_object(
                    'before', ${receipts.result} ->> 'name_before',
                    'after', ${receipts.result} ->> 'name_after') END`,
                // The receipt names whose it was, but for the workspace's.
                connectionLayer: sql<AuditEvent["connection_layer"] | null>`CASE
                  WHEN ${receipts.operation} IN
                    ('connect_workspace_mcp_server', 'disconnect_workspace_mcp_server')
                  THEN coalesce(
                    substring(${receipts.result} ->> 'subject' from '^(agent|user):'),
                    'workspace') END`,
                // A person's connection is theirs alone: no server for one, nor
                // for one that does not say whose it was.
                tokenRevocation: sql<AuditEvent["token_revocation"] | null>`CASE
                  WHEN ${receipts.operation} = 'revoke_mcp_token'
                    AND ${receipts.result} ->> 'outcome' IS NOT NULL
                  THEN jsonb_build_object(
                    'server', CASE
                      WHEN ${receipts.result} ->> 'subject' ~ '^(workspace|agent:.+)$'
                      THEN nullif(${receipts.result} ->> 'name', '') END,
                    'outcome', ${receipts.result} ->> 'outcome') END`,
                automatic,
                operator,
                cause: sql<AuditEvent["cause"] | null>`CASE
                  WHEN ${automatic}
                    AND ${receipts.result} ->> 'via' IN ('slack', 'login_provider')
                  THEN jsonb_build_object(
                    'kind', ${receipts.result} ->> 'via',
                    'name', ${receipts.result} ->> 'provider_name') END`,
                recheckOf: firstAsked,
              })
              .from(receipts)
              .where(
                and(
                  where.receipts,
                  before(cursor, receipts.createdAt, "receipt", receipts.id),
                ),
              )
              .orderBy(desc(receipts.createdAt), desc(receipts.id))
              .limit(limit + 1)
              .catch(rethrowCursorCastError);

      const merged: AuditEvent[] = [
        ...decisions.map(
          (row): AuditEvent => ({
            kind: "decision",
            id: row.id,
            at: row.at,
            request_id: row.requestId,
            actor: {
              principal_kind: row.principalKind,
              principal_id: row.principalId,
              user_id: row.userId,
              agent_id: row.agentId,
            },
            action: row.action,
            target: { kind: row.resourceKind, id: row.resourceId },
            ...(row.action === "session.audit_read" &&
              row.turnId !== null && { turn_id: row.turnId }),
            outcome: row.outcome,
            reason_code: row.reasonCode,
            justification: row.justification,
            justification_category: row.justificationCategory,
            justification_reference: row.justificationReference,
            surface: row.surface,
            mcp: null,
            ...(row.count !== null && {
              counted: { count: row.count, last_at: row.lastAt },
            }),
          }),
        ),
        ...receiptRows.map((row): AuditEvent => {
          const actor = row.actor as ReceiptActor;
          return {
            kind: "receipt",
            id: row.id,
            at: row.at,
            request_id: row.requestId,
            actor: {
              principal_kind: actor?.principal?.kind ?? null,
              principal_id: actor?.principal?.id ?? null,
              user_id: row.userId,
              agent_id: row.agentId,
            },
            action: row.operation,
            target: receiptTarget(row.targetRef as TargetRef),
            outcome: row.status,
            reason_code: row.reasonCode,
            justification: null,
            justification_category: null,
            justification_reference: null,
            surface: null,
            mcp:
              row.mcpServer === null
                ? null
                : { server: row.mcpServer, tool: row.mcpTool },
            ...(row.routineId !== null && {
              routine: { id: row.routineId, name: null },
            }),
            ...(row.adminReason !== null && {
              key_revocation: { name: row.keyName, reason: row.adminReason },
            }),
            ...(row.egressBlock && { egress_block: true as const }),
            ...(row.package && { package: row.package }),
            ...(row.renamed && { renamed: row.renamed }),
            ...(row.connectionLayer && {
              connection_layer: row.connectionLayer,
            }),
            ...(row.tokenRevocation && {
              token_revocation: row.tokenRevocation,
            }),
            ...(row.automatic && { automatic: true as const }),
            ...(row.operator && { operator: true as const }),
            ...(row.cause && { cause: row.cause }),
            ...(row.recheckOf !== null && { recheck_of: row.recheckOf }),
          };
        }),
      ].sort(newerFirst);
      // Each table gave its newest limit + 1, so whatever this page leaves
      // out sorts after its last row.
      const items = merged.slice(0, limit);
      const cursors = items.map((row) =>
        encodeAuditCursor({ at: row.at, kind: row.kind, id: row.id }),
      );
      return {
        items,
        next_cursor: merged.length > limit ? (cursors.at(-1) ?? null) : null,
        retention_start: start,
        cursors,
      };
    },
  };
}
