import { randomUUID } from "node:crypto";
import {
  SKILL_REPOSITORY_CHECK_RESULT_VALUES,
  SKILL_REPOSITORY_DISCOVERY_VALUES,
  SKILL_REPOSITORY_SYNC_RESULT_VALUES,
  SKILL_REPOSITORY_TRIGGER_VALUES,
  type SkillRepositoryCheckResult,
  type SkillRepositoryDiscovery,
  type SkillRepositorySyncResult,
  type SkillRepositoryTriggerKind,
} from "@werft-ai/contracts";
import type {
  RepositoryGateRecord,
  SkillGateFindingRecord,
  SkillListingEntry,
  SkillListingPlugin,
  SkillListingSource,
  SkillRepository,
  SkillRepositorySkillCheck,
  SkillRepositoryStore,
  SkillRepositorySync,
  SkillRepositoryTrigger,
} from "@werft-ai/platform";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { lockedRole } from "../../access-control/index.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  extensionAttachments,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";

/** A 40-character commit never moves, so the daily pass leaves it alone. */
export const COMMIT_REF = "^[0-9a-f]{40}$";

export type Row = typeof skillRepositories.$inferSelect;

export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};

export const triggerJson = (trigger: SkillRepositoryTrigger) => ({
  kind: trigger.kind,
  user_id: trigger.userId,
});

/**
 * Which kept trigger a new one may replace: a person's check is not turned
 * into the daily pass's.
 */
export const RANK: Record<SkillRepositoryTriggerKind, number> = {
  daily: 0,
  push: 0,
  register: 1,
  manual: 1,
  ref: 1,
  enable: 1,
};

/** A kind a later host wrote reads as a person's check. */
export function triggerOf(value: unknown): SkillRepositoryTrigger {
  const json = record(value);
  return {
    kind: (SKILL_REPOSITORY_TRIGGER_VALUES as readonly unknown[]).includes(
      json.kind,
    )
      ? (json.kind as SkillRepositoryTriggerKind)
      : "manual",
    userId: typeof json.user_id === "string" ? json.user_id : null,
  };
}

export const issuesOf = (value: unknown): SkillListingEntry["issues"] =>
  Array.isArray(value)
    ? value.map((issue) => {
        const one = record(issue);
        return {
          path: String(one.path ?? ""),
          code: String(one.code ?? ""),
          message: String(one.message ?? ""),
        };
      })
    : [];

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === "string") : [];

const findingsOf = (value: unknown): SkillGateFindingRecord[] =>
  Array.isArray(value)
    ? value.flatMap((entry) => {
        const one = record(entry);
        return typeof one.rule === "string"
          ? [
              {
                rule: one.rule,
                paths: texts(one.paths),
                samples: texts(one.samples),
              },
            ]
          : [];
      })
    : [];

export const skillCheckJson = (check: SkillRepositorySkillCheck) => ({
  at: check.at.toISOString(),
  trigger: triggerJson(check.trigger),
  commit: check.commit,
  result: check.result,
  version_id: check.versionId,
  issues: check.issues,
  blocks: check.blocks,
  warnings: check.warnings,
  notices: check.notices,
});

/** A result a later host wrote reads as the gate not answering: never a pass. */
export function skillCheckOf(value: unknown): SkillRepositorySkillCheck | null {
  if (value === null || value === undefined) return null;
  const json = record(value);
  return {
    at: new Date(String(json.at)),
    trigger: triggerOf(json.trigger),
    commit: typeof json.commit === "string" ? json.commit : null,
    result: (
      SKILL_REPOSITORY_CHECK_RESULT_VALUES as readonly unknown[]
    ).includes(json.result)
      ? (json.result as SkillRepositoryCheckResult)
      : "gate_unavailable",
    versionId: typeof json.version_id === "string" ? json.version_id : null,
    issues: issuesOf(json.issues),
    blocks: findingsOf(json.blocks),
    warnings: findingsOf(json.warnings),
    notices: findingsOf(json.notices),
  };
}

/** The gate's pass as a version keeps it (`extension_bundles.gate`). */
export const gateRecordJson = (gate: RepositoryGateRecord) => ({
  digest: gate.digest,
  baseline_id: gate.baselineId,
  generation: gate.generation,
  grant_id: gate.grantId,
  tree_sha: gate.treeSha,
  commit: gate.commit,
  at: gate.at.toISOString(),
  warnings: gate.warnings,
  notices: gate.notices,
});

export function gateRecordOf(value: unknown): RepositoryGateRecord | null {
  if (value === null || typeof value !== "object") return null;
  const gate = value as Record<string, unknown>;
  return {
    digest: String(gate.digest),
    baselineId: typeof gate.baseline_id === "string" ? gate.baseline_id : null,
    generation: Number(gate.generation),
    grantId: String(gate.grant_id),
    treeSha: String(gate.tree_sha),
    commit: String(gate.commit),
    at: new Date(String(gate.at)),
    warnings: findingsOf(gate.warnings),
    notices: findingsOf(gate.notices),
  };
}

/** Results of a repository's last check after which nothing of it is taken in. */
const UNREADABLE_SYNC: ReadonlySet<unknown> = new Set([
  "source_missing",
  "owner_changed",
  "access_lost",
  "access_changed",
]);

/**
 * Why a manager may not approve a registered repository's version now; null
 * when they may. It is to be the one version waiting (`not_latest`), on a pass
 * of the gate whose baseline is still the approved version before it
 * (`baseline_changed`), of a repository that is there, still read and switched
 * on (`repository_unreadable`), under the generation, the grant and the tree
 * the gate passed, which the directory's last check passed too, from the check
 * the manager saw (`checkedAt`, when given) (`repository_changed`).
 */
export function approvalRefusal(input: {
  version: {
    id: string;
    digest: string;
    review: string;
    gate: RepositoryGateRecord | null;
  };
  highestWaitingId: string | null;
  /** The baseline a gate measures the version from now (`checkBaseline`). */
  baselineId: string | null;
  /** When the check the manager decided on ran, as the console showed it. */
  checkedAt?: string;
  repository:
    | { removedAt: Date | null; generation: number; lastSync: unknown }
    | undefined;
  directory:
    | {
        present: boolean;
        enabled: boolean;
        enableGrantId: string | null;
        treeSha: string;
        lastGate: unknown;
      }
    | undefined;
}):
  | "baseline_changed"
  | "not_latest"
  | "repository_changed"
  | "repository_unreadable"
  | null {
  const { version, repository, directory } = input;
  if (version.review !== "pending" || input.highestWaitingId !== version.id) {
    return "not_latest";
  }
  const gate = version.gate;
  if (gate === null || gate.digest !== version.digest) {
    return "baseline_changed";
  }
  if (
    repository === undefined ||
    repository.removedAt !== null ||
    UNREADABLE_SYNC.has(record(repository.lastSync).result) ||
    directory === undefined ||
    !directory.present ||
    !directory.enabled
  ) {
    return "repository_unreadable";
  }
  // A later check of the same tree that blocked it, or one the manager did
  // not see, leaves this pass behind.
  const last = skillCheckOf(directory.lastGate);
  if (
    repository.generation !== gate.generation ||
    directory.enableGrantId !== gate.grantId ||
    directory.treeSha !== gate.treeSha ||
    last?.result !== "passed" ||
    last.versionId !== version.id ||
    (input.checkedAt !== undefined && input.checkedAt !== gate.at.toISOString())
  ) {
    return "repository_changed";
  }
  return input.baselineId === gate.baselineId ? null : "baseline_changed";
}

/**
 * A sync as `last_sync` keeps it, with how the last listing found its
 * directories under `listing`: a sync that read none carries the one before.
 */
export const syncJson = (
  sync: SkillRepositorySync,
  listing: SkillListingSource | null,
) => ({
  at: sync.at.toISOString(),
  trigger: triggerJson(sync.trigger),
  commit: sync.commit,
  result: sync.result,
  issues: sync.issues,
  retry_at: sync.retryAt?.toISOString(),
  ...(listing === null
    ? {}
    : {
        listing: {
          discovery: listing.discovery,
          plugins: listing.plugins.map(({ name, external, paths }) => ({
            name,
            external,
            paths,
          })),
        },
      }),
});

/**
 * The `listing` a sync carries; null without one (a host from before it
 * wrote the sync) or in a form this host does not read.
 */
export function listingOf(value: unknown): SkillListingSource | null {
  const json = record(record(value).listing);
  if (
    !(SKILL_REPOSITORY_DISCOVERY_VALUES as readonly unknown[]).includes(
      json.discovery,
    ) ||
    !Array.isArray(json.plugins)
  ) {
    return null;
  }
  const plugins: SkillListingPlugin[] = [];
  for (const value of json.plugins) {
    const { name, external, paths } = record(value);
    if (
      typeof name !== "string" ||
      typeof external !== "boolean" ||
      !Array.isArray(paths) ||
      !paths.every((path) => typeof path === "string")
    ) {
      return null;
    }
    plugins.push({ name, external, paths });
  }
  return { discovery: json.discovery as SkillRepositoryDiscovery, plugins };
}

/** A result a later host wrote reads as GitHub not answering. */
function syncOf(value: unknown): SkillRepositorySync | null {
  if (value === null || value === undefined) return null;
  const json = record(value);
  const retry = new Date(String(json.retry_at));
  return {
    at: new Date(String(json.at)),
    trigger: triggerOf(json.trigger),
    commit: typeof json.commit === "string" ? json.commit : null,
    result: (
      SKILL_REPOSITORY_SYNC_RESULT_VALUES as readonly unknown[]
    ).includes(json.result)
      ? (json.result as SkillRepositorySyncResult)
      : "github_unavailable",
    issues: issuesOf(json.issues),
    ...(json.result === "github_waiting" && +retry > 0 && { retryAt: retry }),
  };
}

export function repositoryOf(row: Row, skillCount: number): SkillRepository {
  return {
    workspaceId: row.workspaceId,
    id: row.id,
    repositoryId: row.repositoryId,
    repository: row.repository,
    sourceName: row.sourceName,
    ref: row.ref,
    access: row.access === "installation" ? "installation" : "public",
    connectionId: row.connectionId,
    installationId: row.installationId,
    ownerId: row.ownerId,
    license: row.license,
    generation: row.generation,
    lastCommit: row.lastCommit,
    lastSync: syncOf(row.lastSync),
    checking:
      row.checkingUntil !== null && row.checkingUntil.getTime() > Date.now(),
    listing: listingOf(row.lastSync),
    skillCount,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    removedBy: row.removedBy,
    removedAt: row.removedAt,
  };
}

export const ofWorkspace = (workspaceId: string, id: string) =>
  and(
    eq(skillRepositories.workspaceId, workspaceId),
    eq(skillRepositories.id, id),
  );

/** How many directories of each repository the last listing found. */
export async function skillCounts(
  tx: Database,
  ids: readonly string[],
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: skillRepositorySkills.skillRepositoryId,
      count: sql<number>`count(*)::int`,
    })
    .from(skillRepositorySkills)
    .where(
      and(
        inArray(skillRepositorySkills.skillRepositoryId, [...ids]),
        eq(skillRepositorySkills.present, true),
      ),
    )
    .groupBy(skillRepositorySkills.skillRepositoryId);
  return new Map(rows.map((row) => [row.id, row.count]));
}

export async function withCount(
  tx: Database,
  row: Row,
): Promise<SkillRepository> {
  return repositoryOf(row, (await skillCounts(tx, [row.id])).get(row.id) ?? 0);
}

/**
 * Writes what a listing found: a directory it names is written over the row
 * of that path, switch untouched, and every other row is marked gone.
 */
export async function writeListing(
  tx: Database,
  repository: Pick<
    Row,
    "id" | "workspaceId" | "repositoryId" | "repository" | "sourceName"
  >,
  entries: readonly SkillListingEntry[],
  sync: Pick<SkillRepositorySync, "at" | "trigger" | "commit">,
): Promise<void> {
  const repositoryId = repository.id;
  await switchOffRenamed(tx, repository, entries, sync);
  if (entries.length > 0) {
    await tx
      .insert(skillRepositorySkills)
      .values(
        entries.map((entry) => ({
          id: randomUUID(),
          skillRepositoryId: repositoryId,
          path: entry.path,
          name: entry.name,
          description: entry.description,
          license: entry.license,
          treeSha: entry.treeSha,
          fileCount: entry.fileCount,
          totalBytes: entry.totalBytes,
          hasScripts: entry.hasScripts,
          listingIssues: entry.issues,
        })),
      )
      .onConflictDoUpdate({
        target: [
          skillRepositorySkills.skillRepositoryId,
          skillRepositorySkills.path,
        ],
        set: {
          name: sql`excluded.name`,
          description: sql`excluded.description`,
          license: sql`excluded.license`,
          treeSha: sql`excluded.tree_sha`,
          fileCount: sql`excluded.file_count`,
          totalBytes: sql`excluded.total_bytes`,
          hasScripts: sql`excluded.has_scripts`,
          listingIssues: sql`excluded.listing_issues`,
          present: true,
          updatedAt: DB_NOW,
        },
      });
  }
  await tx
    .update(skillRepositorySkills)
    .set({ present: false, updatedAt: DB_NOW })
    .where(
      and(
        eq(skillRepositorySkills.skillRepositoryId, repositoryId),
        eq(skillRepositorySkills.present, true),
        entries.length === 0
          ? undefined
          : notInArray(
              skillRepositorySkills.path,
              entries.map((entry) => entry.path),
            ),
      ),
    );
}

/**
 * A directory switched on that has no version yet takes the name its
 * SKILL.md gives when its first version is written. Whoever switched it on
 * saw the name it had then: when a listing reads another, the switch goes
 * off, and it is switched on again under the name it shows. One with a
 * version keeps its name, and its check refuses the renamed content.
 */
async function switchOffRenamed(
  tx: Database,
  repository: Pick<
    Row,
    "id" | "workspaceId" | "repositoryId" | "repository" | "sourceName"
  >,
  entries: readonly SkillListingEntry[],
  sync: Pick<SkillRepositorySync, "at" | "trigger" | "commit">,
): Promise<void> {
  const on = await tx
    .select({
      id: skillRepositorySkills.id,
      path: skillRepositorySkills.path,
      name: skillRepositorySkills.name,
    })
    .from(skillRepositorySkills)
    .where(
      and(
        eq(skillRepositorySkills.skillRepositoryId, repository.id),
        eq(skillRepositorySkills.enabled, true),
      ),
    )
    .for("update");
  const nameAt = new Map(entries.map((entry) => [entry.path, entry.name]));
  const renamed = on.flatMap((skill) => {
    const now = nameAt.get(skill.path);
    return typeof now === "string" && skill.name !== null && now !== skill.name
      ? [
          {
            ...skill,
            name: `${repository.sourceName}:${skill.name}`,
            now: `${repository.sourceName}:${now}`,
          },
        ]
      : [];
  });
  if (renamed.length === 0) return;
  const versioned = new Set(
    (
      await tx
        .select({ path: skillGitSources.path })
        .from(skillGitSources)
        .where(eq(skillGitSources.repositorySourceId, repository.id))
    ).map((row) => row.path),
  );
  for (const skill of renamed) {
    if (versioned.has(skill.path)) continue;
    await tx
      .update(skillRepositorySkills)
      .set({
        ...SWITCH_OFF,
        lastGate: skillCheckJson({
          at: sync.at,
          trigger: sync.trigger,
          commit: sync.commit,
          result: "rejected",
          versionId: null,
          issues: [
            {
              path: "SKILL.md",
              code: "name_changed",
              message: `It was switched on as "${skill.name}" and now names "${skill.now}"; switch it on again under that name.`,
            },
          ],
          blocks: [],
          warnings: [],
          notices: [],
        }),
        updatedAt: DB_NOW,
      })
      .where(eq(skillRepositorySkills.id, skill.id));
    await writeSucceededReceipt(
      tx,
      { ownerId: repository.workspaceId },
      {
        operation: "set_skill_repository_switch",
        resource: { kind: "workspace", id: repository.workspaceId },
        workspaceId: repository.workspaceId,
        result: {
          action: "off",
          by: "sync",
          reason: "name_changed",
          skill_repository_id: repository.id,
          repository_id: repository.repositoryId,
          repository: repository.repository,
          skill_id: skill.id,
          path: skill.path,
          name: skill.name,
          renamed_to: skill.now,
        },
      },
    );
  }
}

/** The actor's live role, or why the write is refused. */
export async function managerOf(
  tx: Database,
  input: Parameters<SkillRepositoryStore["remove"]>[0],
): Promise<{ userId: string } | { outcome: "actor_inactive" | "outranked" }> {
  const userId = input.principal.actor?.userId;
  if (!userId) return { outcome: "actor_inactive" };
  const role = await lockedRole(tx, input.workspaceId, userId);
  if (role === null) return { outcome: "actor_inactive" };
  if (!input.managerRoles.includes(role)) return { outcome: "outranked" };
  return { userId };
}

/** The repository row; a switch and a version's write read it under a shared lock. */
export async function locked(
  tx: Database,
  workspaceId: string,
  id: string,
  strength: "update" | "share" = "update",
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(skillRepositories)
    .where(ofWorkspace(workspaceId, id))
    .limit(1)
    .for(strength);
  return row;
}

/**
 * Points the repository, and the source rows of its skills, at another reader
 * under a new generation: a check that read GitHub under the one before writes
 * nothing, and a version's approval waits for a check under this one.
 */
export async function moveReader(
  tx: Database,
  row: Row,
  reader: {
    connectionId: string;
    installationId: number;
    access: "public" | "installation";
  },
): Promise<Row> {
  const [updated] = await tx
    .update(skillRepositories)
    .set({
      ...reader,
      generation: row.generation + 1,
      updatedAt: DB_NOW,
    })
    .where(eq(skillRepositories.id, row.id))
    .returning();
  if (!updated) throw new Error("skill repository vanished in its tx");
  await tx
    .update(skillGitSources)
    .set({ ...reader, updatedAt: DB_NOW })
    .where(
      and(
        eq(skillGitSources.workspaceId, row.workspaceId),
        eq(skillGitSources.repositorySourceId, row.id),
      ),
    );
  return updated;
}

export const LEASE_FREE = {
  checkingUntil: null,
  checkingToken: null,
  checkAgain: null,
} as const;

/**
 * Takes a skill that moved to another directory away from the agents it was
 * given to. An attachment names the skill, so left in place it would follow
 * the name to a directory no manager chose for those agents; a forbidding one
 * gives nothing and stays.
 */
export async function detachMovedSkill(
  tx: Database,
  workspaceId: string,
  name: string,
): Promise<{ agentId: string; mode: "required" }[]> {
  const removed = await tx
    .delete(extensionAttachments)
    .where(
      and(
        eq(extensionAttachments.workspaceId, workspaceId),
        eq(extensionAttachments.name, name),
        eq(extensionAttachments.scope, "agent"),
        eq(extensionAttachments.mode, "required"),
      ),
    )
    .returning({
      agentId: extensionAttachments.agentId,
      mode: extensionAttachments.mode,
    });
  return removed
    .flatMap((row) =>
      row.agentId === null
        ? []
        : [
            {
              agentId: row.agentId,
              mode: "required" as const,
            },
          ],
    )
    .sort((a, b) => a.agentId.localeCompare(b.agentId));
}

/** A switch off: no grant, so a check that read it on writes nothing more. */
export const SWITCH_OFF = {
  enabled: false,
  enabledBy: null,
  enabledAt: null,
  enableGrantId: null,
  // A name conflict a switch on kept held back only an update: left, it
  // would read as the reason the switch is off. One a check turned the
  // switch off with stays.
  lastGate: sql`CASE WHEN ${skillRepositorySkills.enabled} AND ${skillRepositorySkills.lastGate} ->> 'result' = 'name_conflict' THEN NULL ELSE ${skillRepositorySkills.lastGate} END`,
} as const;
