import { randomUUID } from "node:crypto";
import {
  SKILL_REPOSITORY_CHECK_RESULT_VALUES,
  SKILL_REPOSITORY_DISCOVERY_VALUES,
  SKILL_REPOSITORY_SYNC_RESULT_VALUES,
  SKILL_REPOSITORY_TRIGGER_VALUES,
  type SkillRepositoryCheckResult,
  type SkillRepositoryDiscovery,
  type SkillRepositoryId,
  type SkillRepositorySyncResult,
  type SkillRepositoryTriggerKind,
} from "@werft-ai/contracts";
import type {
  ExtensionBundleReview,
  RepositoryGateRecord,
  SkillGateFindingRecord,
  SkillListingEntry,
  SkillListingPlugin,
  SkillListingSource,
  SkillRepository,
  SkillRepositoryPendingVersion,
  SkillRepositorySkillCheck,
  SkillRepositoryStore,
  SkillRepositorySync,
  SkillRepositoryTrigger,
  SourceNameHolder,
} from "@werft-ai/platform";
import {
  checkBaseline,
  repositoryVersionUsable,
  sourceKeyOf,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { lockedRole } from "../../access-control/index.ts";
import { unarchivedAgents } from "../../agents/index.ts";
import { DB_NOW, fromDbNow } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import {
  extensionAttachments,
  extensionBundles,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";
import { liveSessionsPinning } from "../../sessions/index.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import {
  engineTwinOf,
  lockSkillName,
  recordCheckInTx,
} from "./skill-git-sources.ts";

/** A 40-character commit never moves, so the daily pass leaves it alone. */
const COMMIT_REF = "^[0-9a-f]{40}$";

type Row = typeof skillRepositories.$inferSelect;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};

const triggerJson = (trigger: SkillRepositoryTrigger) => ({
  kind: trigger.kind,
  user_id: trigger.userId,
});

/**
 * Which kept trigger a new one may replace: a person's check is not turned
 * into the daily pass's.
 */
const RANK: Record<SkillRepositoryTriggerKind, number> = {
  daily: 0,
  push: 0,
  register: 1,
  manual: 1,
  ref: 1,
  enable: 1,
};

/** A kind a later host wrote reads as a person's check. */
function triggerOf(value: unknown): SkillRepositoryTrigger {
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

const issuesOf = (value: unknown): SkillListingEntry["issues"] =>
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

export const findingsOf = (value: unknown): SkillGateFindingRecord[] =>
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
function skillCheckOf(value: unknown): SkillRepositorySkillCheck | null {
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
const syncJson = (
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
function listingOf(value: unknown): SkillListingSource | null {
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

function repositoryOf(row: Row, skillCount: number): SkillRepository {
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

const ofWorkspace = (workspaceId: string, id: string) =>
  and(
    eq(skillRepositories.workspaceId, workspaceId),
    eq(skillRepositories.id, id),
  );

/** How many directories of each repository the last listing found. */
async function skillCounts(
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

async function withCount(tx: Database, row: Row): Promise<SkillRepository> {
  return repositoryOf(row, (await skillCounts(tx, [row.id])).get(row.id) ?? 0);
}

/**
 * Writes what a listing found: a directory it names is written over the row
 * of that path, switch untouched, and every other row is marked gone.
 */
async function writeListing(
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
async function managerOf(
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

async function locked(
  tx: Database,
  workspaceId: string,
  id: string,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(skillRepositories)
    .where(ofWorkspace(workspaceId, id))
    .limit(1)
    .for("update");
  return row;
}

/** The repository row under a shared lock: what a switch and a version's write read it under. */
async function lockedShared(
  tx: Database,
  workspaceId: string,
  id: string,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(skillRepositories)
    .where(ofWorkspace(workspaceId, id))
    .limit(1)
    .for("share");
  return row;
}

/**
 * Points the repository, and the source rows of its skills, at another reader
 * under a new generation: a check that read GitHub under the one before writes
 * nothing, and a version's approval waits for a check under this one.
 */
async function moveReader(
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

const LEASE_FREE = {
  checkingUntil: null,
  checkingToken: null,
  checkAgain: null,
} as const;

/** A switch off: no grant, so a check that read it on writes nothing more. */
/**
 * Takes a skill that moved to another directory away from the agents it was
 * given to. An attachment names the skill, so left in place it would follow
 * the name to a directory no manager chose for those agents; a forbidding one
 * gives nothing and stays.
 */
async function detachMovedSkill(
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

export function createPostgresSkillRepositoryStore(
  db: Database,
): SkillRepositoryStore {
  return {
    async list(workspaceId) {
      const rows = await db
        .select()
        .from(skillRepositories)
        .where(eq(skillRepositories.workspaceId, workspaceId))
        .orderBy(asc(skillRepositories.createdAt), asc(skillRepositories.id));
      const counts = await skillCounts(
        db,
        rows.map((row) => row.id),
      );
      return rows.map((row) => repositoryOf(row, counts.get(row.id) ?? 0));
    },

    async find(workspaceId, id) {
      const [row] = await db
        .select()
        .from(skillRepositories)
        .where(ofWorkspace(workspaceId, id))
        .limit(1);
      return row ? withCount(db, row) : null;
    },

    async skills(workspaceId, id) {
      const rows = await db
        .select({ skill: skillRepositorySkills, repository: skillRepositories })
        .from(skillRepositorySkills)
        .innerJoin(
          skillRepositories,
          eq(skillRepositories.id, skillRepositorySkills.skillRepositoryId),
        )
        .where(ofWorkspace(workspaceId, id))
        .orderBy(asc(skillRepositorySkills.path));
      // Its own source name before it: another repository's directories
      // never share a name with this one's.
      const fullOf = (skill: typeof skillRepositorySkills.$inferSelect) =>
        skill.name === null
          ? null
          : `${rows[0]?.repository.sourceName}:${skill.name}`;
      const names = [
        ...new Set(rows.flatMap(({ skill }) => fullOf(skill) ?? [])),
      ];
      const owners =
        names.length === 0
          ? []
          : await db
              .selectDistinct({
                name: extensionBundles.name,
                source: extensionBundles.source,
              })
              .from(extensionBundles)
              .where(
                and(
                  eq(extensionBundles.workspaceId, workspaceId),
                  inArray(extensionBundles.name, names),
                ),
              );
      const ownerOf = new Map(owners.map((row) => [row.name, row.source]));
      // The skills these directories are, each under the name its first
      // version took, and their current versions.
      const own = await db
        .select({ name: skillGitSources.name, path: skillGitSources.path })
        .from(skillGitSources)
        .where(
          and(
            eq(skillGitSources.workspaceId, workspaceId),
            eq(skillGitSources.repositorySourceId, id),
          ),
        );
      const versions =
        own.length === 0
          ? []
          : await db
              .select()
              .from(extensionBundles)
              .where(
                and(
                  eq(extensionBundles.workspaceId, workspaceId),
                  inArray(
                    extensionBundles.name,
                    own.map((row) => row.name),
                  ),
                ),
              );
      // A current version no session may use (`repositoryVersionUsable`) is
      // none: the next check reads its directory again and stages it.
      const current = versions.filter(
        (row) =>
          row.current &&
          repositoryVersionUsable({
            ...row,
            review: row.review as ExtensionBundleReview,
            gate: gateRecordOf(row.gate),
          }),
      );
      const skillAt = new Map(own.map((row) => [row.path, row.name]));
      // A name whose directory left the source goes to another directory of
      // this repository switched on under it (setSwitch), which is no conflict.
      const presentAt = new Map(
        rows.map(({ skill }) => [skill.path, skill.present]),
      );
      const released = new Set(
        own
          .filter((row) => presentAt.get(row.path) === false)
          .map((row) => row.name),
      );
      const pathOf = new Map(own.map((row) => [row.name, row.path]));
      const currentOf = new Map(current.map((row) => [row.name, row.id]));
      /** The skill's one version waiting for a manager, and whether it may be approved now. */
      const pendingFor = (
        skill: typeof skillRepositorySkills.$inferSelect,
        repository: typeof skillRepositories.$inferSelect,
      ): SkillRepositoryPendingVersion | null => {
        const name = skillAt.get(skill.path);
        if (name === undefined) return null;
        const named = versions.filter((row) => row.name === name);
        const waiting = named
          .filter((row) => row.review === "pending" && row.archivedAt === null)
          .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
        const row = waiting[0];
        if (row === undefined) return null;
        const gate = gateRecordOf(row.gate);
        const baselineId = checkBaseline(named, row.id)?.id ?? null;
        const baseline = named.find((one) => one.id === gate?.baselineId);
        const current = named.find((one) => one.id === currentOf.get(name));
        const commitOf = (git: unknown) => {
          const commit = record(git).commit;
          return typeof commit === "string" ? commit : null;
        };
        return {
          versionId: row.id,
          version: row.version ?? 0,
          // The commit this pass read: a re-staged version may sit elsewhere now.
          commit: gate?.commit ?? commitOf(row.git),
          baseline:
            baseline === undefined
              ? null
              : {
                  versionId: baseline.id,
                  version: baseline.version ?? 0,
                  commit: commitOf(baseline.git),
                },
          current:
            current === undefined
              ? null
              : {
                  versionId: current.id,
                  version: current.version ?? 0,
                  commit: commitOf(current.git),
                },
          gate,
          refusal: approvalRefusal({
            version: {
              id: row.id,
              digest: row.digest,
              review: row.review,
              gate,
            },
            highestWaitingId: row.id,
            baselineId,
            repository,
            directory: skill,
          }),
        };
      };
      return rows.map(({ skill, repository }) => {
        const full = fullOf(skill);
        return {
          id: skill.id,
          path: skill.path,
          name: skill.name,
          description: skill.description,
          license: skill.license,
          treeSha: skill.treeSha,
          fileCount: skill.fileCount,
          totalBytes: skill.totalBytes,
          hasScripts: skill.hasScripts,
          issues: issuesOf(skill.listingIssues),
          present: skill.present,
          enabled: skill.enabled,
          grantId: skill.enableGrantId,
          skillName: skillAt.get(skill.path) ?? null,
          fullName: full,
          currentVersionId:
            currentOf.get(skillAt.get(skill.path) ?? "") ?? null,
          lastCheck: skillCheckOf(skill.lastGate),
          passedTreeSha: skill.passedTreeSha,
          pendingVersion: pendingFor(skill, repository),
          nameOwner:
            full === null ||
            !ownerOf.has(full) ||
            (released.has(full) && skillAt.get(skill.path) === undefined) ||
            // Gone, its name moved to another directory of this repository.
            (!skill.present && (pathOf.get(full) ?? skill.path) !== skill.path)
              ? null
              : ownerOf.get(full) === "github"
                ? "github"
                : "upload",
          // A directory gone from the source cannot be switched on to take it.
          nameShared:
            skill.present &&
            rows.some(
              ({ skill: other }) =>
                other.present &&
                other.name === skill.name &&
                other.id !== skill.id,
            ),
        };
      });
    },

    register(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        // One registration of a GitHub repository at a time, so two cannot
        // both find no row.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`skill_repositories:${input.workspaceId}:${input.github.repositoryId}`}, 0))`,
        );
        const [existing] = await tx
          .select()
          .from(skillRepositories)
          .where(
            and(
              eq(skillRepositories.workspaceId, input.workspaceId),
              eq(skillRepositories.repositoryId, input.github.repositoryId),
            ),
          )
          .limit(1)
          .for("update");
        if (existing && existing.removedAt === null) {
          return {
            outcome: "already_registered",
            repository: await withCount(tx, existing),
          };
        }
        const read = {
          repository: input.github.repository,
          ref: input.ref,
          connectionId: input.connectionId,
          installationId: input.installationId,
          access: input.access,
          ownerId: input.github.ownerId,
          license: input.read.license,
          lastCommit: input.read.commit,
          lastSync: syncJson(
            {
              at: input.at,
              trigger: { kind: "register", userId: manager.userId },
              commit: input.read.commit,
              result: "listed",
              issues: [],
            },
            input.read,
          ),
          lastCheckedAt: input.at,
        };
        let row: Row | undefined;
        if (existing) {
          // A repository keeps the source name it took.
          [row] = await tx
            .update(skillRepositories)
            .set({
              ...read,
              ...LEASE_FREE,
              generation: existing.generation + 1,
              removedAt: null,
              removedBy: null,
              updatedAt: DB_NOW,
            })
            .where(eq(skillRepositories.id, existing.id))
            .returning();
          // A repository comes back with every switch off.
          await tx
            .update(skillRepositorySkills)
            .set({ ...SWITCH_OFF, updatedAt: DB_NOW })
            .where(eq(skillRepositorySkills.skillRepositoryId, existing.id));
        } else {
          // One new source name at a time in a workspace, so two
          // repositories of one name cannot both find it free.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`skill_repository_source_names:${input.workspaceId}`}, 0))`,
          );
          // Compared by key, removed repositories too: a name they keep
          // would come back with them.
          const held = await tx
            .select({
              id: skillRepositories.id,
              repository: skillRepositories.repository,
              sourceName: skillRepositories.sourceName,
            })
            .from(skillRepositories)
            .where(eq(skillRepositories.workspaceId, input.workspaceId))
            .orderBy(
              asc(skillRepositories.createdAt),
              asc(skillRepositories.id),
            );
          const holderOf = (name: string) =>
            held.find(
              (one) => sourceKeyOf(one.sourceName) === sourceKeyOf(name),
            );
          const sourceName = input.sourceNames.find(
            (one) => holderOf(one) === undefined,
          );
          if (sourceName === undefined) {
            const holders: SourceNameHolder[] = [];
            for (const name of input.sourceNames) {
              const holder = holderOf(name);
              if (holder && !holders.some((one) => one.id === holder.id)) {
                holders.push({
                  ...holder,
                  id: holder.id as SkillRepositoryId,
                });
              }
            }
            return { outcome: "source_name_taken", holders };
          }
          [row] = await tx
            .insert(skillRepositories)
            .values({
              ...read,
              id: input.id,
              sourceName,
              workspaceId: input.workspaceId,
              repositoryId: input.github.repositoryId,
              createdBy: manager.userId,
            })
            .returning();
        }
        if (!row) throw new Error("skill repository vanished in its tx");
        await writeListing(tx, row, input.read.entries, {
          at: input.at,
          trigger: { kind: "register", userId: manager.userId },
          commit: input.read.commit,
        });
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "register_skill_repository",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            action: existing ? "restore" : "register",
            skill_repository_id: row.id,
            url: input.url,
            repository_id: row.repositoryId,
            repository: row.repository,
            source_name: row.sourceName,
            owner_id: row.ownerId,
            ref: row.ref,
            commit: input.read.commit,
            license: row.license,
            generation: row.generation,
            skills: input.read.entries.length,
          },
        });
        return {
          outcome: existing ? "restored" : "registered",
          repository: repositoryOf(row, input.read.entries.length),
          receiptId: input.receiptId,
        };
      });
    },

    remove(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        const row = await locked(tx, input.workspaceId, input.id);
        if (!row) return { outcome: "not_found" };
        if (row.removedAt !== null) {
          return { outcome: "unchanged", repository: await withCount(tx, row) };
        }
        const [removed] = await tx
          .update(skillRepositories)
          .set({
            ...LEASE_FREE,
            generation: row.generation + 1,
            removedAt: DB_NOW,
            removedBy: manager.userId,
            updatedAt: DB_NOW,
          })
          .where(eq(skillRepositories.id, row.id))
          .returning();
        if (!removed) throw new Error("skill repository vanished in its tx");
        const repository = await withCount(tx, removed);
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "remove_skill_repository",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            skill_repository_id: removed.id,
            repository_id: removed.repositoryId,
            repository: removed.repository,
            generation: removed.generation,
            skills: repository.skillCount,
          },
        });
        return { outcome: "removed", repository, receiptId: input.receiptId };
      });
    },

    setRef(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        const row = await locked(tx, input.workspaceId, input.id);
        if (!row || row.removedAt !== null) return { outcome: "not_found" };
        // Ahead of `unchanged`: a call made from an older read is told so,
        // whatever the ref now is.
        if (input.ifMatch !== undefined && row.generation !== input.ifMatch) {
          return { outcome: "mismatch", current: row.generation };
        }
        if (row.ref === input.ref) {
          return { outcome: "unchanged", repository: await withCount(tx, row) };
        }
        // The ref was resolved against the row as it was then.
        if (row.generation !== input.generation) return { outcome: "changed" };
        const [updated] = await tx
          .update(skillRepositories)
          .set({
            ref: input.ref,
            generation: row.generation + 1,
            updatedAt: DB_NOW,
          })
          .where(eq(skillRepositories.id, row.id))
          .returning();
        if (!updated) throw new Error("skill repository vanished in its tx");
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "update_skill_repository_ref",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            skill_repository_id: updated.id,
            repository_id: updated.repositoryId,
            from: row.ref,
            to: updated.ref,
            generation: updated.generation,
          },
        });
        return {
          outcome: "updated",
          repository: await withCount(tx, updated),
          receiptId: input.receiptId,
        };
      });
    },

    setAccess(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        const row = await locked(tx, input.workspaceId, input.id);
        if (!row || row.removedAt !== null) return { outcome: "not_found" };
        if (input.ifMatch !== undefined && row.generation !== input.ifMatch) {
          return { outcome: "mismatch", current: row.generation };
        }
        if (row.access === "installation") {
          return { outcome: "unchanged", repository: await withCount(tx, row) };
        }
        // The installation was looked up against the row as it was then.
        if (row.generation !== input.generation) return { outcome: "changed" };
        const updated = await moveReader(tx, row, {
          connectionId: input.connectionId,
          installationId: input.installationId,
          access: "installation",
        });
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "update_skill_repository_access",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            skill_repository_id: updated.id,
            repository_id: updated.repositoryId,
            from: row.access,
            to: updated.access,
            connection_id: updated.connectionId,
            installation_id: updated.installationId,
            generation: updated.generation,
          },
        });
        return {
          outcome: "updated",
          repository: await withCount(tx, updated),
          receiptId: input.receiptId,
        };
      });
    },

    moveInstallation(input) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, input.workspaceId, input.id);
        if (
          !row ||
          row.removedAt !== null ||
          row.checkingToken !== input.token ||
          row.generation !== input.generation ||
          row.access !== "installation"
        ) {
          return null;
        }
        const updated = await moveReader(tx, row, {
          connectionId: row.connectionId,
          installationId: input.installationId,
          access: "installation",
        });
        return withCount(tx, updated);
      });
    },

    begin(workspaceId, id, trigger, leaseMs, ifMatch) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            removedAt: skillRepositories.removedAt,
            generation: skillRepositories.generation,
            busy: sql<boolean>`${skillRepositories.checkingUntil} IS NOT NULL AND ${skillRepositories.checkingUntil} > clock_timestamp()`,
            again: skillRepositories.checkAgain,
          })
          .from(skillRepositories)
          .where(ofWorkspace(workspaceId, id))
          .limit(1)
          .for("update");
        if (!row || row.removedAt !== null) {
          return { outcome: "not_found" as const };
        }
        if (ifMatch !== undefined && row.generation !== ifMatch) {
          return { outcome: "mismatch" as const, current: row.generation };
        }
        if (row.busy) {
          const kept =
            row.again === null || row.again === undefined
              ? null
              : triggerOf(row.again);
          if (kept === null || RANK[trigger.kind] >= RANK[kept.kind]) {
            await tx
              .update(skillRepositories)
              .set({ checkAgain: triggerJson(trigger) })
              .where(ofWorkspace(workspaceId, id));
          }
          return { outcome: "queued" as const };
        }
        // A trigger kept for a listing whose replica died stays, so the new
        // holder runs it once more.
        const lease = randomUUID();
        await tx
          .update(skillRepositories)
          .set({ checkingUntil: fromDbNow(leaseMs), checkingToken: lease })
          .where(ofWorkspace(workspaceId, id));
        return { outcome: "started" as const, token: lease };
      });
    },

    finish(workspaceId, id, leaseMs, lease) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, workspaceId, id);
        if (!row || row.checkingToken !== lease) return null;
        const kept =
          row.checkAgain === null || row.checkAgain === undefined
            ? null
            : triggerOf(row.checkAgain);
        await tx
          .update(skillRepositories)
          .set({
            checkingUntil: kept === null ? null : fromDbNow(leaseMs),
            checkingToken: kept === null ? null : lease,
            checkAgain: null,
          })
          .where(eq(skillRepositories.id, row.id));
        return kept;
      });
    },

    record(input) {
      return db.transaction(async (tx) => {
        const row = await locked(tx, input.workspaceId, input.id);
        if (
          !row ||
          row.removedAt !== null ||
          row.checkingToken !== input.token ||
          row.generation !== input.generation
        ) {
          return false;
        }
        await tx
          .update(skillRepositories)
          .set({
            lastSync: syncJson(
              input.sync,
              input.read ?? listingOf(row.lastSync),
            ),
            lastCheckedAt: input.dayFrom ?? input.sync.at,
            ...(input.read === null
              ? {}
              : {
                  lastCommit: input.read.commit,
                  license: input.read.license,
                }),
            updatedAt: DB_NOW,
          })
          .where(eq(skillRepositories.id, row.id));
        if (input.read !== null) {
          await writeListing(tx, row, input.read.entries, input.sync);
        }
        return true;
      });
    },

    setSwitch(input) {
      return db.transaction(async (tx) => {
        const manager = await managerOf(tx, input);
        if ("outcome" in manager) return manager;
        // Turning one on may move the name to it, so the name's lock comes
        // first, then the name's source row, the repository row shared and
        // the directory's row: the order a version's write and a check's
        // record take them in, so none cross. A removal, a restore, a ref
        // change and a listing's write wait behind the shared lock.
        const [named] = input.enabled
          ? await tx
              .select({
                name: skillRepositorySkills.name,
                sourceName: skillRepositories.sourceName,
              })
              .from(skillRepositorySkills)
              .innerJoin(
                skillRepositories,
                eq(
                  skillRepositories.id,
                  skillRepositorySkills.skillRepositoryId,
                ),
              )
              .where(
                and(
                  eq(skillRepositorySkills.skillRepositoryId, input.id),
                  eq(skillRepositorySkills.id, input.skillId),
                ),
              )
              .limit(1)
          : [];
        // The workspace name it takes: `<source>:<SKILL.md name>`.
        const full = named?.name ? `${named.sourceName}:${named.name}` : null;
        if (full !== null) {
          await lockSkillName(tx, input.workspaceId, full);
        }
        const [source] =
          full !== null
            ? await tx
                .select({
                  repositorySourceId: skillGitSources.repositorySourceId,
                  path: skillGitSources.path,
                })
                .from(skillGitSources)
                .where(
                  and(
                    eq(skillGitSources.workspaceId, input.workspaceId),
                    eq(skillGitSources.name, full),
                  ),
                )
                .limit(1)
                .for("update")
            : [];
        const repository = await lockedShared(tx, input.workspaceId, input.id);
        if (!repository) return { outcome: "not_found" };
        if (repository.removedAt !== null) return { outcome: "removed" };
        if (
          input.ifMatch !== undefined &&
          repository.generation !== input.ifMatch
        ) {
          return { outcome: "mismatch", current: repository.generation };
        }
        const [skill] = await tx
          .select()
          .from(skillRepositorySkills)
          .where(
            and(
              eq(skillRepositorySkills.skillRepositoryId, repository.id),
              eq(skillRepositorySkills.id, input.skillId),
            ),
          )
          .limit(1)
          .for("update");
        if (!skill) return { outcome: "not_found" };
        if (skill.enabled === input.enabled) return { outcome: "unchanged" };
        // The directory that held the name, when turning this one on moves it.
        let moved: typeof skill | undefined;
        if (input.enabled) {
          // Its name changed before the lock: the call read another row.
          if (skill.name !== (named?.name ?? null)) {
            return { outcome: "mismatch", current: repository.generation };
          }
          if (!skill.present) return { outcome: "missing" };
          if (full === null || issuesOf(skill.listingIssues).length > 0) {
            return { outcome: "unavailable" };
          }
          if (source) {
            if (
              source.repositorySourceId !== repository.id ||
              source.path !== skill.path
            ) {
              // A directory gone from this repository lets go of its name:
              // the skill moved, and this directory takes it on. Gone or
              // listed stays so under the shared lock, so only a gone one is
              // locked: two listed ones never wait on each other.
              const heldAt = and(
                eq(skillRepositorySkills.skillRepositoryId, repository.id),
                eq(skillRepositorySkills.path, source.path),
              );
              const [held] =
                source.repositorySourceId === repository.id
                  ? await tx
                      .select({ present: skillRepositorySkills.present })
                      .from(skillRepositorySkills)
                      .where(heldAt)
                      .limit(1)
                  : [];
              if (!held || held.present) {
                return { outcome: "name_conflict", owner: "github" };
              }
              // A directory that is another skill already keeps that one.
              const [other] = await tx
                .select({ name: skillGitSources.name })
                .from(skillGitSources)
                .where(
                  and(
                    eq(skillGitSources.workspaceId, input.workspaceId),
                    eq(skillGitSources.repositorySourceId, repository.id),
                    eq(skillGitSources.path, skill.path),
                  ),
                )
                .limit(1);
              if (other) return { outcome: "name_conflict", owner: "github" };
              [moved] = await tx
                .select()
                .from(skillRepositorySkills)
                .where(heldAt)
                .limit(1)
                .for("update");
            }
          } else {
            // `skills:skills` is what the engine calls an upload `skills` too.
            const twin = engineTwinOf(full);
            const [held] = await tx
              .select({ source: extensionBundles.source })
              .from(extensionBundles)
              .where(
                and(
                  eq(extensionBundles.workspaceId, input.workspaceId),
                  inArray(
                    extensionBundles.name,
                    twin === null ? [full] : [full, twin],
                  ),
                ),
              )
              .limit(1);
            if (held) {
              return {
                outcome: "name_conflict",
                owner: held.source === "github" ? "github" : "upload",
              };
            }
            if (twin !== null) {
              const [path] = await tx
                .select({ name: skillGitSources.name })
                .from(skillGitSources)
                .where(
                  and(
                    eq(skillGitSources.workspaceId, input.workspaceId),
                    eq(skillGitSources.name, twin),
                  ),
                )
                .limit(1);
              if (path) return { outcome: "name_conflict", owner: "github" };
            }
          }
        }
        await tx
          .update(skillRepositorySkills)
          .set(
            input.enabled
              ? {
                  enabled: true,
                  enabledBy: manager.userId,
                  enabledAt: DB_NOW,
                  // The receipt is the grant: a check that read the switch
                  // under another writes nothing.
                  enableGrantId: input.receiptId,
                  lastGate: null,
                  updatedAt: DB_NOW,
                }
              : { ...SWITCH_OFF, updatedAt: DB_NOW },
          )
          .where(eq(skillRepositorySkills.id, skill.id));
        // The skill moves here: its versions and name come along, the
        // directory it left stays off, and no agent is given it unasked.
        let detached: { agentId: string; mode: "required" }[] = [];
        if (moved && full !== null) {
          await tx
            .update(skillGitSources)
            .set({ path: skill.path, updatedAt: DB_NOW })
            .where(
              and(
                eq(skillGitSources.workspaceId, input.workspaceId),
                eq(skillGitSources.name, full),
              ),
            );
          await tx
            .update(skillRepositorySkills)
            .set({ ...SWITCH_OFF, updatedAt: DB_NOW })
            .where(eq(skillRepositorySkills.id, moved.id));
          detached = await detachMovedSkill(tx, input.workspaceId, full);
        }
        await writeSucceededReceipt(tx, input.principal, {
          id: input.receiptId,
          operation: "set_skill_repository_switch",
          resource: { kind: "workspace", id: input.workspaceId },
          workspaceId: input.workspaceId,
          result: {
            action: input.enabled ? "on" : "off",
            skill_repository_id: repository.id,
            repository_id: repository.repositoryId,
            repository: repository.repository,
            generation: repository.generation,
            skill_id: skill.id,
            path: skill.path,
            name:
              skill.name === null
                ? null
                : `${repository.sourceName}:${skill.name}`,
            ...(input.enabled
              ? {
                  ref: repository.ref,
                  commit: repository.lastCommit,
                  tree_sha: skill.treeSha,
                  license: {
                    repository: repository.license,
                    skill: skill.license,
                  },
                }
              : {}),
            ...(moved
              ? {
                  moved_from: { skill_id: moved.id, path: moved.path },
                  // By mode, as lists of ids: a reader who may not use an
                  // agent has its id masked (RECEIPT_AGENT_REFS).
                  detached: {
                    required: detached.map((one) => one.agentId),
                  },
                }
              : {}),
          },
        });
        return { outcome: "updated", receiptId: input.receiptId, detached };
      });
    },

    recordSkillCheck(input) {
      return db.transaction(async (tx) => {
        // The skill's source row first, as a version's write takes it before
        // the repository's and the directory's.
        const [listed] = await tx
          .select({ path: skillRepositorySkills.path })
          .from(skillRepositorySkills)
          .where(
            and(
              eq(skillRepositorySkills.skillRepositoryId, input.id),
              eq(skillRepositorySkills.id, input.skillId),
            ),
          )
          .limit(1);
        if (!listed) return false;
        const [source] = await tx
          .select({ name: skillGitSources.name })
          .from(skillGitSources)
          .where(
            and(
              eq(skillGitSources.workspaceId, input.workspaceId),
              eq(skillGitSources.repositorySourceId, input.id),
              eq(skillGitSources.path, listed.path),
            ),
          )
          .limit(1)
          .for("update");
        const repository = await lockedShared(tx, input.workspaceId, input.id);
        if (
          !repository ||
          repository.removedAt !== null ||
          repository.checkingToken !== input.token ||
          repository.generation !== input.generation
        ) {
          return false;
        }
        const written = await tx
          .update(skillRepositorySkills)
          .set({ lastGate: skillCheckJson(input.check), updatedAt: DB_NOW })
          .where(
            and(
              eq(skillRepositorySkills.skillRepositoryId, repository.id),
              eq(skillRepositorySkills.id, input.skillId),
              eq(skillRepositorySkills.enabled, true),
              eq(skillRepositorySkills.enableGrantId, input.grantId),
            ),
          )
          .returning({ id: skillRepositorySkills.id });
        if (written.length === 0) return false;
        if (source && input.sourceCheck !== null) {
          await recordCheckInTx(tx, input.workspaceId, source.name, {
            at: input.check.at,
            trigger: input.sourceCheck.trigger,
            commit: input.check.commit,
            result: input.sourceCheck.result,
            versionId: null,
            issues: input.sourceCheck.issues,
            autoApproval: null,
          });
        }
        return true;
      });
    },

    async repositoryOf(workspaceId, name) {
      const [row] = await db
        .select({ id: skillGitSources.repositorySourceId })
        .from(skillGitSources)
        .where(
          and(
            eq(skillGitSources.workspaceId, workspaceId),
            eq(skillGitSources.name, name),
          ),
        )
        .limit(1);
      return row?.id ?? null;
    },

    async usage(workspaceId, id) {
      const [repository] = await db
        .select({ id: skillRepositories.id })
        .from(skillRepositories)
        .where(ofWorkspace(workspaceId, id))
        .limit(1);
      if (!repository) return null;
      const listed = await db
        .select({
          id: skillRepositorySkills.id,
          path: skillRepositorySkills.path,
        })
        .from(skillRepositorySkills)
        .where(eq(skillRepositorySkills.skillRepositoryId, id))
        .orderBy(asc(skillRepositorySkills.path));
      // The workspace skills its directories are, by the name each took.
      const own = await db
        .select({ name: skillGitSources.name, path: skillGitSources.path })
        .from(skillGitSources)
        .where(
          and(
            eq(skillGitSources.workspaceId, workspaceId),
            eq(skillGitSources.repositorySourceId, id),
          ),
        );
      const names = own.map((row) => row.name);
      const agentsOf = new Map<string, Set<string>>();
      const sessionsOf = new Map<string, Set<string>>();
      const add = (to: Map<string, Set<string>>, name: string, one: string) =>
        to.set(name, (to.get(name) ?? new Set()).add(one));
      if (names.length > 0) {
        const attached = await db
          .select({
            name: extensionAttachments.name,
            agentId: extensionAttachments.agentId,
          })
          .from(extensionAttachments)
          .where(
            and(
              eq(extensionAttachments.workspaceId, workspaceId),
              eq(extensionAttachments.scope, "agent"),
              inArray(extensionAttachments.name, names),
              eq(extensionAttachments.mode, "required"),
            ),
          );
        const live = await unarchivedAgents(
          db,
          workspaceId,
          attached.flatMap((row) => row.agentId ?? []),
        );
        for (const row of attached) {
          if (row.agentId !== null && live.has(row.agentId)) {
            add(agentsOf, row.name, row.agentId);
          }
        }
        // A session keeps the versions it started with, by id.
        const versions = await db
          .select({ id: extensionBundles.id, name: extensionBundles.name })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, workspaceId),
              inArray(extensionBundles.name, names),
            ),
          );
        const nameOf = new Map(versions.map((row) => [row.id, row.name]));
        for (const pin of await liveSessionsPinning(db, workspaceId, [
          ...nameOf.keys(),
        ])) {
          const name = nameOf.get(pin.bundleId);
          if (name !== undefined) add(sessionsOf, name, pin.sessionId);
        }
      }
      const nameAt = new Map(own.map((row) => [row.path, row.name]));
      const count = (of: Map<string, Set<string>>, path: string) =>
        of.get(nameAt.get(path) ?? "")?.size ?? 0;
      const all = (of: Map<string, Set<string>>) =>
        new Set([...of.values()].flatMap((one) => [...one])).size;
      return {
        agents: all(agentsOf),
        sessions: all(sessionsOf),
        skills: listed.map((skill) => ({
          skillId: skill.id,
          agents: count(agentsOf, skill.path),
          sessions: count(sessionsOf, skill.path),
        })),
      };
    },

    async extend(workspaceId, id, leaseMs, token) {
      const held = await db
        .update(skillRepositories)
        .set({ checkingUntil: fromDbNow(leaseMs) })
        .where(
          and(
            ofWorkspace(workspaceId, id),
            eq(skillRepositories.checkingToken, token),
          ),
        )
        .returning({ id: skillRepositories.id });
      return held.length > 0;
    },

    async due(before, limit, claimMs) {
      // Claimed as a skill's source is: the last check moves to `claimMs`
      // past `before`, so another replica's pass leaves it and one that died
      // before checking it lets it go then; a recorded check overwrites it.
      const claimed = new Date(before.getTime() + claimMs);
      const daily = and(
        sql`${skillRepositories.ref} !~ ${COMMIT_REF}`,
        or(
          isNull(skillRepositories.lastCheckedAt),
          lt(skillRepositories.lastCheckedAt, before),
        ),
      );
      // A trigger kept past its holder's hold: the process that was to run it
      // is gone. Due whenever it was last checked; its check takes a new
      // hold, so the next pass leaves it.
      const orphaned = sql<boolean>`${skillRepositories.checkAgain} IS NOT NULL AND (${skillRepositories.checkingUntil} IS NULL OR ${skillRepositories.checkingUntil} <= clock_timestamp())`;
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({
            workspaceId: skillRepositories.workspaceId,
            id: skillRepositories.id,
            daily: sql<boolean>`coalesce(${daily}, false)`,
          })
          .from(skillRepositories)
          .where(and(isNull(skillRepositories.removedAt), or(daily, orphaned)))
          .orderBy(
            sql`${orphaned} DESC`,
            sql`${skillRepositories.lastCheckedAt} ASC NULLS FIRST`,
          )
          .limit(limit)
          .for("update", { skipLocked: true });
        for (const row of rows) {
          if (!row.daily) continue;
          await tx
            .update(skillRepositories)
            .set({ lastCheckedAt: claimed })
            .where(eq(skillRepositories.id, row.id));
        }
        return rows.map(({ workspaceId, id }) => ({ workspaceId, id }));
      });
    },

    async pushTargets(input) {
      if (input.connectionIds.length === 0) return [];
      const r = skillRepositories;
      const rows = await db
        .select({ workspaceId: r.workspaceId, id: r.id })
        .from(r)
        .where(
          and(
            inArray(r.connectionId, [...input.connectionIds]),
            eq(r.installationId, input.installationId),
            eq(r.repositoryId, input.repositoryId),
            eq(r.access, "installation"),
            isNull(r.removedAt),
            sql`${r.ref} !~ ${COMMIT_REF}`,
            or(
              eq(r.ref, input.ref),
              and(
                sql`${r.ref} NOT LIKE 'refs/%'`,
                or(
                  sql`'refs/heads/' || ${r.ref} = ${input.ref}`,
                  sql`'refs/tags/' || ${r.ref} = ${input.ref}`,
                ),
              ),
            ),
            // Stopped there, only a person or the daily check reads it again.
            sql`coalesce(${r.lastSync} ->> 'result', '') NOT IN ('access_lost', 'owner_changed')`,
            sql`EXISTS (SELECT 1 FROM ${skillRepositorySkills} WHERE ${skillRepositorySkills.skillRepositoryId} = ${r.id} AND ${skillRepositorySkills.enabled})`,
          ),
        );
      return rows.map((row) => ({
        workspaceId: row.workspaceId,
        id: row.id as SkillRepositoryId,
      }));
    },
  };
}
