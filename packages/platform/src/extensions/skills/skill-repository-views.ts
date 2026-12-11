import {
  type SkillRepositorySkillView,
  type SkillRepositoryView,
  skillRepositoryGenerationSchema,
} from "@werft-ai/contracts";
import type {
  SkillRepository,
  SkillRepositoryPendingVersion,
  SkillRepositorySkill,
  SkillRepositorySkillCheck,
  SkillRepositoryVersionPoint,
} from "../ports/skill-repository-store.ts";

// How a skill repository and its skills read on the console.

/**
 * A skill switched on that a manager should look at: an update the gate or
 * the checker held back, or no version after a check. Only a later check
 * clears them. A version waiting for approval is counted with the others
 * awaiting review, not here.
 */
export function needsAttention(skill: SkillRepositorySkill): boolean {
  if (!skill.enabled) return false;
  if (skill.currentVersionId === null) {
    return skill.lastCheck !== null && skill.pendingVersion === null;
  }
  const result = skill.lastCheck?.result;
  return result === "blocked" || result === "rejected" || result === "withheld";
}

/** The skills it is given are the repository's: `attention_count` counts them. */
export function skillRepositoryView(
  repository: SkillRepository,
  skills: readonly SkillRepositorySkill[] = [],
): SkillRepositoryView {
  const sync = repository.lastSync;
  return {
    id: repository.id,
    repository_id: repository.repositoryId,
    repository: repository.repository,
    source_name: repository.sourceName,
    ref: repository.ref,
    generation: skillRepositoryGenerationSchema.parse(repository.generation),
    access: repository.access,
    connection_id: repository.connectionId,
    installation_id: repository.installationId,
    owner_id: repository.ownerId,
    license: repository.license,
    state: repository.removedAt === null ? "active" : "removed",
    last_commit: repository.lastCommit,
    last_sync:
      sync === null
        ? null
        : {
            at: sync.at.toISOString(),
            trigger: { kind: sync.trigger.kind, user_id: sync.trigger.userId },
            commit: sync.commit,
            result: sync.result,
            issues: sync.issues,
            ...(sync.retryAt === undefined
              ? {}
              : { retry_at: sync.retryAt.toISOString() }),
          },
    checking: repository.checking,
    discovery: repository.listing?.discovery ?? null,
    plugins: (repository.listing?.plugins ?? []).map(
      ({ name, external, paths }) => ({ name, external, paths }),
    ),
    skill_count: repository.skillCount,
    attention_count:
      repository.removedAt === null ? skills.filter(needsAttention).length : 0,
    created_by: repository.createdBy,
    created_at: repository.createdAt.toISOString(),
    removed_by: repository.removedBy,
    removed_at: repository.removedAt?.toISOString() ?? null,
  };
}

function checkView(
  check: SkillRepositorySkillCheck,
): NonNullable<SkillRepositorySkillView["last_check"]> {
  return {
    at: check.at.toISOString(),
    trigger: { kind: check.trigger.kind, user_id: check.trigger.userId },
    commit: check.commit,
    result: check.result,
    version_id: check.versionId,
    issues: check.issues,
    blocks: check.blocks,
    warnings: check.warnings,
    notices: check.notices,
  };
}

/**
 * Off: what would keep it from being switched on, if anything. On: whether
 * it has a version agents can be given, whatever its last check said (a
 * held-back update leaves the version before it in place).
 */
function statusOf(
  skill: SkillRepositorySkill,
): SkillRepositorySkillView["status"] {
  if (skill.enabled) {
    if (skill.currentVersionId !== null) return "on";
    if (skill.pendingVersion !== null) return "awaiting_approval";
    return skill.lastCheck === null ? "checking" : "failed";
  }
  if (skill.issues.length > 0) return "unavailable";
  // Its own skill holds its name; anyone else's is a conflict.
  return skill.nameOwner !== null && skill.skillName !== skill.fullName
    ? "conflict"
    : "off";
}

/** GitHub's comparison of two commits of `owner/name`; null when there is nothing to compare. */
function compareUrl(
  repository: string,
  from: string | null,
  to: string | null,
): string | null {
  if (from === null || to === null || from === to) return null;
  return `https://github.com/${repository}/compare/${from}...${to}`;
}

/** The version waiting for a manager, as the approval screen reads it. */
function pendingView(
  pending: SkillRepositoryPendingVersion | null,
  repository: SkillRepository,
): SkillRepositorySkillView["pending_version"] {
  if (pending === null) return null;
  const point = (one: SkillRepositoryVersionPoint) => ({
    version_id: one.versionId,
    version: one.version,
    commit: one.commit,
  });
  return {
    ...point(pending),
    baseline: pending.baseline === null ? null : point(pending.baseline),
    current: pending.current === null ? null : point(pending.current),
    compare_url: compareUrl(
      repository.repository,
      pending.baseline?.commit ?? null,
      pending.commit,
    ),
    checked_at: pending.gate?.at.toISOString() ?? null,
    warnings: pending.gate?.warnings ?? [],
    notices: pending.gate?.notices ?? [],
    refusal: pending.refusal,
  };
}

export function skillView(
  skill: SkillRepositorySkill,
  repository: SkillRepository,
): SkillRepositorySkillView {
  return {
    id: skill.id,
    path: skill.path,
    name: skill.name,
    skill_name: skill.skillName ?? skill.fullName,
    description: skill.description,
    license: skill.license,
    status: statusOf(skill),
    issues: skill.issues,
    name_owner: skill.nameOwner,
    name_shared: skill.nameShared,
    present: skill.present,
    enabled: skill.enabled,
    current_version_id: skill.currentVersionId,
    // Approval took the place of the notice; kept for consoles that read it.
    notice: null,
    pending_version: pendingView(skill.pendingVersion, repository),
    last_check: skill.lastCheck === null ? null : checkView(skill.lastCheck),
    tree_sha: skill.treeSha,
    file_count: skill.fileCount,
    size_bytes: skill.totalBytes,
    has_scripts: skill.hasScripts,
  };
}
