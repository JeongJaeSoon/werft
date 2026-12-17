import {
  AUDIT_RETENTION_DEFAULT_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  type AuthorizationReason,
  auditRetentionDaysSchema,
} from "@werft-ai/contracts";
import {
  type AuditRetentionStore,
  type DecisionEntry,
  type DecisionLog,
  MANAGEMENT_ROLES,
  type RefusalOf,
  type UnrecordedAllow,
} from "@werft-ai/platform";
import {
  and,
  eq,
  getTableName,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  authzDecisions,
  memberships,
  type toolCallAudits,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockActorAccount } from "./people-locks.ts";

function decisionRow({ request, decision }: DecisionEntry) {
  const { subject, resource, access } = request;
  const rule = decision.access?.rule;
  const policyRule = rule?.mode === "policy" ? rule : undefined;
  return {
    accessAxis: access?.axis ?? null,
    sessionId: access?.session_id ?? null,
    turnId: access?.turn_id ?? null,
    granted: decision.access?.granted ?? null,
    ruleMode: rule?.mode ?? null,
    accessPolicyRevision: policyRule?.revision ?? null,
    ruleId: policyRule?.rule_id ?? null,
    rulePosition: policyRule?.position ?? null,
    id: decision.decision_id,
    ownerId: resource.owner_scope,
    workspaceId: subject.principal?.workspace_id ?? null,
    principalKind: subject.principal?.kind ?? null,
    principalId: subject.principal?.id ?? null,
    actorUserId: subject.actor_user_id ?? null,
    agentId: subject.agent?.agent_id ?? null,
    agentReleaseId: subject.agent?.release_id ?? null,
    linkedAccountId: subject.linked_account?.id ?? null,
    linkedAccountRevision: subject.linked_account?.revision ?? null,
    surface: subject.surface,
    action: request.action,
    resourceKind: resource.kind,
    resourceId: resource.id,
    outcome: decision.outcome,
    reasonCode: decision.reason_code,
    justification: subject.justification ?? null,
    policyVersion: decision.policy_version,
    requestId: request.request_id,
  };
}

export function createPostgresDecisionLog(db: Database): DecisionLog {
  return {
    async record(entry) {
      await db.insert(authzDecisions).values(decisionRow(entry));
    },
  };
}

function denied(allowed: UnrecordedAllow, reason: AuthorizationReason) {
  const { decision } = allowed;
  return decisionRow({
    request: allowed.request,
    decision: {
      outcome: "deny",
      reason_code: reason,
      effective_scopes: [],
      policy_version: decision.policy_version,
      decision_id: decision.decision_id,
    },
  });
}

/**
 * Runs a store's body in a transaction that also keeps the request's one
 * decision row: the allow, or a deny for the rule `refusalOf` reads in the
 * outcome. The row commits with the change or not at all, so no refusal
 * decided under the store's locks is left on record as an allow. A throw
 * leaves the request a deny `error` instead, written after the rollback.
 */
export function decidedTransaction<Result extends { outcome: string }>(
  db: Database,
  allowed: UnrecordedAllow,
  refusalOf: RefusalOf<Result["outcome"]>,
): (body: (tx: Database) => Promise<Result>) => Promise<Result> {
  if (allowed.decision.outcome !== "allow") {
    throw new Error("only an allow is left for the store to keep");
  }
  return async (body) => {
    try {
      return await db.transaction(async (tx) => {
        const result = await body(tx);
        const reason = refusalOf(result.outcome);
        await tx
          .insert(authzDecisions)
          .values(
            reason === null ? decisionRow(allowed) : denied(allowed, reason),
          );
        return result;
      });
    } catch (error) {
      // A commit whose answer was lost may have kept its row; the same
      // decision id keeps this one from being a second. When storage is
      // down this fails too, and the request's own error is what surfaces.
      await db
        .insert(authzDecisions)
        .values(denied(allowed, "error"))
        .onConflictDoNothing({ target: authzDecisions.id })
        .catch(() => undefined);
      throw error;
    }
  };
}

export function createPostgresAuditRetention(
  db: Database,
): AuditRetentionStore {
  return {
    async setAuditRetentionDays({ workspaceId, adminUserId, principal, days }) {
      // A value the settings schema refuses would break every later read.
      auditRetentionDaysSchema.parse(days);
      // Same lock as offboarding takes, so an admin disabled mid-request
      // cannot still write the setting.
      return db.transaction(async (tx) => {
        await lockActorAccount(tx, adminUserId);
        const admin = await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(
            and(
              eq(memberships.workspaceId, workspaceId),
              eq(memberships.userId, adminUserId),
              inArray(memberships.role, [
                ...(MANAGEMENT_ROLES["audit_retention.manage"] ?? []),
              ]),
              isNull(memberships.disabledAt),
              isNull(users.disabledAt),
            ),
          )
          .limit(1)
          .for("share", { of: memberships });
        if (admin.length === 0) return false;
        // The row is held so the value before is the one this replaces.
        const [before] = await tx
          .select({
            days: sql<unknown>`${workspaces.settings} -> 'audit_retention_days'`,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (!before) return false;
        await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{audit_retention_days}', to_jsonb(${days}::int))`,
          })
          .where(eq(workspaces.id, workspaceId));
        // Shortening it can expire decisions that would show who did so,
        // and those decisions are themselves expired by it: the receipt is
        // what keeps the change.
        await writeSucceededReceipt(tx, principal, {
          operation: "set_audit_retention",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            audit_retention_days_before: before.days ?? null,
            audit_retention_days_after: days,
          },
        });
        return true;
      });
    },
  };
}

export function expireAuthzDecisions(
  db: Database,
  input: { limit: number; dryRun: boolean },
): Promise<number> {
  return expireByAuditRetention(db, authzDecisions, input);
}

/**
 * authz_decisions as the audit export reads it: the table, the column that
 * dates a row, and the workspace of row `t`.
 */
export function authzDecisionsAuditSource() {
  return {
    table: authzDecisions,
    at: "at",
    workspace: sql`t.workspace_id`,
  } as const;
}

/**
 * Rows of an audit table past their workspace's retention. They are deleted
 * by the table's own function, a migration's: the role a Compose
 * installation's apps connect as may not delete an audit row itself. That
 * function decides what is expired by the same rule as the dry run here.
 */
export async function expireByAuditRetention(
  db: Database,
  table: typeof authzDecisions | typeof toolCallAudits,
  input: { limit: number; dryRun: boolean },
): Promise<number> {
  if (!input.dryRun) {
    const expire = sql.identifier(`${getTableName(table)}_expire`);
    const deleted = await db.execute<{ id: string }>(
      sql`SELECT id FROM ${expire}(${input.limit}::int) AS id`,
    );
    return rowsOf<{ id: string }>(deleted).length;
  }
  const expired = sql`
    SELECT d.id FROM ${table} d
    WHERE ${pastAuditRetention(sql`d.at`, sql`d.workspace_id`)}
    ORDER BY d.at
    LIMIT ${input.limit}`;
  const result = await db.execute<{ id: string }>(expired);
  return rowsOf<{ id: string }>(result).length;
}

/**
 * Whether a row stamped `at` in workspace `workspaceId` is past that
 * workspace's audit retention: its setting, never below the floor, the
 * default without one (or without a workspace).
 */
export function pastAuditRetention(at: SQL, workspaceId: SQL): SQL {
  return sql`${at} < statement_timestamp() - make_interval(days => ${AUDIT_RETENTION_MIN_DAYS}::int)
      AND ${at} < statement_timestamp() - make_interval(days => greatest(
      ${AUDIT_RETENTION_MIN_DAYS}::int,
      coalesce(
        (SELECT CASE WHEN jsonb_typeof(w.settings -> 'audit_retention_days') = 'number'
          THEN floor((w.settings ->> 'audit_retention_days')::numeric)::int END
          FROM ${workspaces} w WHERE w.id = ${workspaceId}),
        ${AUDIT_RETENTION_DEFAULT_DAYS}::int
      )
    ))`;
}
