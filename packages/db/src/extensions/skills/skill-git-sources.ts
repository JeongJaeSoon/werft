import {
  SKILL_AUTO_APPROVAL_REASON_VALUES,
  SKILL_CHECK_RULE_VALUES,
  SKILL_SYNC_RESULT_VALUES,
  SKILL_SYNC_TRIGGER_VALUES,
  type SkillAutoApprovalReason,
  type SkillCheckFinding,
  type SkillCheckRule,
  type SkillSyncResult,
  type SkillSyncTriggerKind,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  SkillAutoApproval,
  SkillGitLocation,
  SkillGitSource,
  SkillGitSourceStore,
  SkillSyncCheck,
  SkillSyncTrigger,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { lockActorAccount } from "../../access-control/index.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { memberships, skillGitSources, users } from "../../schema.ts";

type Row = typeof skillGitSources.$inferSelect;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};

export function triggerJson(trigger: SkillSyncTrigger) {
  return {
    kind: trigger.kind,
    delivery_id: trigger.deliveryId,
    user_id: trigger.userId,
  };
}

export function triggerOf(value: unknown): SkillSyncTrigger {
  const json = record(value);
  const kind = (SKILL_SYNC_TRIGGER_VALUES as readonly string[]).includes(
    String(json.kind),
  )
    ? (json.kind as SkillSyncTriggerKind)
    : "daily";
  return {
    kind,
    deliveryId: typeof json.delivery_id === "string" ? json.delivery_id : null,
    userId: typeof json.user_id === "string" ? json.user_id : null,
  };
}

export function gitVersionJson(
  location: SkillGitLocation,
  trigger: SkillSyncTrigger,
) {
  return {
    repository_id: location.repositoryId,
    path: location.path,
    ref: location.ref,
    commit: location.commit,
    trigger: triggerJson(trigger),
  };
}

export function gitVersionOf(
  value: unknown,
): (SkillGitLocation & { trigger: SkillSyncTrigger }) | null {
  if (value === null || value === undefined) return null;
  const json = record(value);
  return {
    repositoryId: Number(json.repository_id),
    path: String(json.path ?? ""),
    ref: String(json.ref ?? ""),
    commit: String(json.commit ?? ""),
    trigger: triggerOf(json.trigger),
  };
}

export function checkJson(check: SkillSyncCheck) {
  const auto = check.autoApproval;
  return {
    at: check.at.toISOString(),
    trigger: triggerJson(check.trigger),
    commit: check.commit,
    result: check.result,
    version_id: check.versionId,
    issues: check.issues,
    auto_approval:
      auto === null
        ? null
        : {
            result: auto.result,
            reason: auto.reason,
            checks: auto.checks,
          },
  };
}

function autoApprovalOf(value: unknown): SkillAutoApproval | null {
  if (value === null || value === undefined) return null;
  const json = record(value);
  // A reason from before the fixed-rule checks decided alone reads as none.
  const reason = (
    SKILL_AUTO_APPROVAL_REASON_VALUES as readonly unknown[]
  ).includes(json.reason)
    ? (json.reason as SkillAutoApprovalReason)
    : null;
  return {
    result: json.result === "approved" ? "approved" : "pending",
    reason,
    checks: checksOf(json.checks),
  };
}

/** A check written before the fixed-rule checks has none. */
function checksOf(value: unknown): SkillCheckFinding[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const json = record(entry);
    if (!(SKILL_CHECK_RULE_VALUES as readonly unknown[]).includes(json.rule)) {
      return [];
    }
    const texts = (list: unknown) =>
      Array.isArray(list)
        ? list.filter((item) => typeof item === "string")
        : [];
    return [
      {
        rule: json.rule as SkillCheckRule,
        paths: texts(json.paths),
        samples: texts(json.samples),
      },
    ];
  });
}

function checkOf(value: unknown): SkillSyncCheck | null {
  if (value === null || value === undefined) return null;
  const json = record(value);
  const result = (SKILL_SYNC_RESULT_VALUES as readonly string[]).includes(
    String(json.result),
  )
    ? (json.result as SkillSyncResult)
    : "github_unavailable";
  return {
    at: new Date(String(json.at)),
    trigger: triggerOf(json.trigger),
    commit: typeof json.commit === "string" ? json.commit : null,
    result,
    versionId: typeof json.version_id === "string" ? json.version_id : null,
    issues: Array.isArray(json.issues)
      ? json.issues.map((issue) => {
          const one = record(issue);
          return {
            path: String(one.path ?? ""),
            code: String(one.code ?? ""),
            message: String(one.message ?? ""),
          };
        })
      : [],
    autoApproval: autoApprovalOf(json.auto_approval),
  };
}

export function sourceOf(row: Row): SkillGitSource {
  return {
    workspaceId: row.workspaceId,
    name: row.name,
    connectionId: row.connectionId,
    installationId: row.installationId,
    access: row.access === "public" ? "public" : "installation",
    repositoryId: row.repositoryId,
    repository: row.repository,
    path: row.path,
    ref: row.ref,
    repositorySourceId: row.repositorySourceId,
    lastCheck: checkOf(row.lastCheck),
  };
}

const byName = (workspaceId: string, name: string) =>
  and(
    eq(skillGitSources.workspaceId, workspaceId),
    eq(skillGitSources.name, name),
  );

/** The source row under its lock, for a write that reads its settings again. */
/**
 * The other workspace name the engine calls by the same name: a bare `x` is
 * plugin `x`, folder `x`, as a repository's `x:x` is. Null for the rest.
 */
export function engineTwinOf(name: string): string | null {
  const [first, second] = name.split(":");
  if (second === undefined) return `${name}:${name}`;
  return first === second ? second : null;
}

/**
 * One writer of a skill's name at a time: every version's write, review and
 * move of the name takes this first. A name and its engine twin are one name
 * to the engine, so both are locked, the bare one first.
 */
export async function lockSkillName(
  tx: Database,
  workspaceId: string,
  name: string,
): Promise<void> {
  const twin = engineTwinOf(name);
  const keys =
    twin === null ? [name] : name.includes(":") ? [twin, name] : [name, twin];
  for (const key of keys) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`extension_bundles:${workspaceId}:${key}`}, 0))`,
    );
  }
}

export async function lockedSource(
  tx: Database,
  workspaceId: string,
  name: string,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(skillGitSources)
    .where(byName(workspaceId, name))
    .limit(1)
    .for("update");
  return row;
}

/**
 * The actor's live role, and whether another live manager exists. The actor's user row, then the memberships of the
 * actor and of every manager in user_id order, as a suspension and a role
 * change take them, so the "only manager" rule queues behind those instead
 * of deadlocking them; none of them loses the role before this commits.
 */
export async function lockedManagers(
  tx: Database,
  workspaceId: string,
  userId: string,
  roles: readonly WorkspaceRole[],
): Promise<{ role: WorkspaceRole | null; another: boolean }> {
  await lockActorAccount(tx, userId);
  const rows = await tx
    .select({
      userId: memberships.userId,
      role: memberships.role,
      live: sql<boolean>`${memberships.disabledAt} is null and ${users.disabledAt} is null`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        or(
          eq(memberships.userId, userId),
          inArray(memberships.role, [...roles]),
        ),
      ),
    )
    .orderBy(asc(memberships.userId))
    .for("share", { of: memberships });
  const mine = rows.find((row) => row.userId === userId && row.live);
  return {
    role: (mine?.role as WorkspaceRole | undefined) ?? null,
    another: rows.some(
      (row) =>
        row.userId !== userId &&
        row.live &&
        roles.includes(row.role as WorkspaceRole),
    ),
  };
}

export async function recordCheckInTx(
  tx: Database,
  workspaceId: string,
  name: string,
  check: SkillSyncCheck,
): Promise<void> {
  await tx
    .update(skillGitSources)
    .set({
      lastCheck: checkJson(check),
      lastCheckedAt: check.at,
      updatedAt: DB_NOW,
    })
    .where(byName(workspaceId, name));
}

export function createPostgresSkillGitSourceStore(
  db: Database,
): SkillGitSourceStore {
  return {
    async list(workspaceId) {
      const rows = await db
        .select()
        .from(skillGitSources)
        .where(eq(skillGitSources.workspaceId, workspaceId))
        .orderBy(asc(skillGitSources.name));
      return rows.map(sourceOf);
    },
  };
}
