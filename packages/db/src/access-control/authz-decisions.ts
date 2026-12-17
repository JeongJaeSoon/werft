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

function decisionRow({ request, decision, ordinary }: DecisionEntry) {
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
    ordinaryAllow: ordinary === true,
  };
}

/**
 * One decision kept in the caller's transaction, with what else it writes:
 * it commits or fails with that transaction, and nothing here writes twice.
 */
export async function recordDecisionIn(
  tx: Database,
  entry: DecisionEntry,
): Promise<void> {
  await tx.insert(authzDecisions).values(decisionRow(entry));
}

/**
 * The most rows one statement carries: a row is 28 values, and a statement
 * holds 65,535 of them, or 32,767 where the count is read as signed (PGlite
 * reads it so). Rows past it go in the next statement; none is dropped.
 */
export const DECISION_ROWS_PER_STATEMENT = 1000;

// The SQLSTATE the failure carries; drizzle wraps the driver's error. A
// socket code such as EPIPE is five letters too, but has no digit.
function sqlstateOf(error: unknown): string | undefined {
  // Bounded: a cause may name the error that names it.
  let e = error;
  for (let depth = 0; depth < 5 && typeof e === "object" && e !== null; ) {
    const { code, cause } = e as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && /^(?=.*\d)[0-9A-Z]{5}$/.test(code)) {
      return code;
    }
    e = cause;
    depth += 1;
  }
  return undefined;
}

// Lost to a concurrent transaction (serialization, deadlock, lock timeout):
// nothing of the statement landed, so the same rows are written again.
const LOST_TO_ANOTHER = new Set(["40001", "40P01", "55P03"]);

/**
 * Keeps decisions as they are made, those made while a write is under way
 * together in the next: one statement, so one transaction, for all of them,
 * and no timer, so a decision made alone waits for nobody. `record` settles
 * only once its row is committed. A statement lost to a concurrent
 * transaction is sent once more, each row under the id it was decided with,
 * so a first write that landed after all leaves no second row. A statement
 * refused for one row's own values (a data or constraint error) is written
 * again row by row, and only that row's decision fails. Any other failure
 * (the connection, the disk, a right) fails every decision of the statement
 * without another try.
 */
export function createPostgresDecisionLog(db: Database): DecisionLog {
  type Row = ReturnType<typeof decisionRow>;
  type Waiting = { row: Row; kept: () => void; failed: (e: unknown) => void };
  let waiting: Waiting[] = [];
  let writing = false;

  const insert = (rows: Row[]) =>
    db
      .insert(authzDecisions)
      .values(rows)
      .onConflictDoNothing({ target: authzDecisions.id });

  async function keep(rows: Row[]): Promise<void> {
    try {
      await insert(rows);
    } catch (error) {
      if (!LOST_TO_ANOTHER.has(sqlstateOf(error) ?? "")) throw error;
      await insert(rows);
    }
  }

  async function write(batch: Waiting[]): Promise<void> {
    try {
      await keep(batch.map(({ row }) => row));
    } catch (error) {
      const ownValues = /^2[23]/.test(sqlstateOf(error) ?? "");
      if (batch.length === 1 || !ownValues) {
        for (const { failed } of batch) failed(error);
        return;
      }
      for (const { row, kept, failed } of batch) {
        await keep([row]).then(kept, failed);
      }
      return;
    }
    for (const { kept } of batch) kept();
  }

  async function drain(): Promise<void> {
    writing = true;
    try {
      while (waiting.length > 0) {
        const batch = waiting.slice(0, DECISION_ROWS_PER_STATEMENT);
        waiting = waiting.slice(DECISION_ROWS_PER_STATEMENT);
        await write(batch);
      }
    } finally {
      writing = false;
    }
  }

  return {
    record(entry) {
      return new Promise<void>((kept, failed) => {
        waiting.push({ row: decisionRow(entry), kept, failed });
        if (!writing) void drain();
      });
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
