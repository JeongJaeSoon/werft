import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  type components,
  unwrap,
} from "@werft-ai/client";
import type {
  AgentSkillList,
  Skill,
  SkillCheckRule,
  SkillList,
  SkillRepositoryList,
  SkillVersion,
  SkillVersionFiles,
  UsingAgent,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { reasonKey } from "../components/refusal.ts";
import type { MessageKey, Translate } from "../i18n/i18n.tsx";

export const skillsKey = (client: ApiClient) => scopedKey(client, "skills");

export function skillsQuery(client: ApiClient, enabled = true) {
  return queryOptions({
    queryKey: skillsKey(client),
    queryFn: () =>
      unwrap(client.GET("/v1/workspace/skills")) as Promise<SkillList>,
    enabled,
    retry: false,
  });
}

export const skillFilesKey = (client: ApiClient, versionId: string) =>
  scopedKey(client, "skills", "files", versionId);

export function skillFilesQuery(client: ApiClient, versionId: string) {
  return queryOptions({
    queryKey: skillFilesKey(client, versionId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/skills/versions/{id}/files", {
          params: { path: { id: versionId } },
        }),
      ) as Promise<SkillVersionFiles>,
    retry: false,
  });
}

export const agentSkillsKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-skills", agentId);

export function agentSkillsQuery(
  client: ApiClient,
  agentId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: agentSkillsKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/skills", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<AgentSkillList>,
    enabled,
    retry: false,
  });
}

/**
 * Versions awaiting review across the workspace, for its managers only: they
 * are the ones who approve, and a member asks for nothing.
 */
export function usePendingSkillCount(): number {
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const skills = useQuery({
    ...skillsQuery(client, manages),
    select: (list) =>
      list.items.reduce((sum, skill) => sum + skill.pending_count, 0),
  });
  // A failed refetch keeps the old count, which may no longer hold.
  return manages && !skills.isError ? (skills.data ?? 0) : 0;
}

export const skillRepositoriesKey = (client: ApiClient) =>
  scopedKey(client, "skill-repositories");

export function skillRepositoriesQuery(client: ApiClient, enabled = true) {
  return queryOptions({
    queryKey: skillRepositoriesKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/skill-repositories"),
      ) as Promise<SkillRepositoryList>,
    enabled,
    retry: false,
  });
}

/**
 * Repository skills switched on that a manager should look at: a held-back
 * update, or no version and none waiting. Counted apart from the versions
 * awaiting review, which the review count already holds.
 */
export function useSkillUpdateCount(): number {
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const repositories = useQuery({
    ...skillRepositoriesQuery(client, manages),
    select: (list) =>
      list.items.reduce(
        // An api from before the count answers without it.
        (sum, repository) => sum + (repository.attention_count ?? 0),
        0,
      ),
  });
  return manages && !repositories.isError ? (repositories.data ?? 0) : 0;
}

export const digestShort = (digest: string) => digest.slice(0, 12);

export function versionLabel(t: Translate, version: SkillVersion): string {
  const digest = digestShort(version.digest);
  return version.version === null
    ? t("skills.legacyVersion", { digest })
    : t("skills.versionLabel", { version: version.version, digest });
}

export const MODE_LABEL = {
  required: "skills.mode.required",
  forbidden: "skills.mode.forbidden",
} as const satisfies Record<string, MessageKey>;

export type PutSkillAttachmentRequest =
  components["schemas"]["PutSkillAttachmentRequest"];
export type AttachMode = PutSkillAttachmentRequest["mode"];
export const MODES = ["required", "forbidden"] as const satisfies AttachMode[];

/**
 * The versions a scope can name, newest first. `forbidden` only keeps the
 * name out, so it takes any unarchived version; the other modes take the
 * ones the server says it hands out.
 */
export const attachable = (skill: Skill, mode: AttachMode) =>
  skill.versions
    .filter(
      (item) =>
        item.archived_at === null &&
        (mode === "forbidden" ||
          // An api from before the list answers without it.
          (skill.attachable_version_ids?.includes(item.id) ??
            item.review === "approved")),
    )
    .reverse();

/** The workspace gives the skill to every agent. */
export const givenToAll = (skill: Skill) =>
  skill.workspace_attachment?.mode === "required";

/**
 * The agents that use a skill of the repository, each once; undefined when an
 * api from before the names answered.
 */
export function agentsOfRepository(
  skills: readonly Skill[],
  repositoryId: string,
): UsingAgent[] | undefined {
  const found = new Map<string, UsingAgent>();
  for (const skill of skills) {
    if (skill.git?.skill_repository_id !== repositoryId) continue;
    if (skill.agents === undefined) return undefined;
    for (const agent of skill.agents) found.set(agent.id, agent);
  }
  return [...found.values()];
}

export const REVIEW_LABEL = {
  pending: "skills.review.pending",
  approved: "skills.review.approved",
  rejected: "skills.review.rejected",
  superseded: "skills.review.superseded",
} as const satisfies Record<SkillVersion["review"], MessageKey>;

export const REVIEW_BADGE = {
  pending: "amber",
  approved: "green",
  rejected: "red",
  superseded: "gray",
} as const satisfies Record<SkillVersion["review"], string>;

export const CHECK_RULE_LABEL = {
  scripts_added: "skills.checks.rule.scripts_added",
  large_change: "skills.checks.rule.large_change",
  new_url: "skills.checks.rule.new_url",
  hidden_unicode: "skills.checks.rule.hidden_unicode",
  instruction_like: "skills.checks.rule.instruction_like",
  description_changed: "skills.checks.rule.description_changed",
} as const satisfies Record<SkillCheckRule, MessageKey>;

export const CHECK_RULE_WHY = {
  scripts_added: "skills.checks.why.scripts_added",
  large_change: "skills.checks.why.large_change",
  new_url: "skills.checks.why.new_url",
  hidden_unicode: "skills.checks.why.hidden_unicode",
  instruction_like: "skills.checks.why.instruction_like",
  description_changed: "skills.checks.why.description_changed",
} as const satisfies Record<SkillCheckRule, MessageKey>;

const REFUSALS = {
  self_review: "skills.refused.self_review",
  version_archived: "skills.refused.version_archived",
  version_attached: "skills.refused.version_attached",
  version_current: "skills.refused.version_moved",
  version_moved: "skills.refused.version_moved",
  name_taken: "skills.refused.name_taken",
  source_mismatch: "skills.refused.source_mismatch",
  name_retired: "skills.refused.name_retired",
  skill_invalid: "skills.refused.skill_invalid",
  ref_not_found: "skills.refused.ref_not_found",
  github_unreachable: "skills.refused.github_unreachable",
  gate_unavailable: "skills.refused.gate_unavailable",
  github_rejected: "skills.refused.github_rejected",
  not_approved: "skills.refused.not_approved",
  version_not_approved: "skills.refused.version_not_approved",
  outranked: "skills.refused.outranked",
  settings_changed: "skills.refused.settings_changed",
  baseline_changed: "skills.repos.approval.refusal.baseline_changed",
  not_latest: "skills.repos.approval.refusal.not_latest",
  repository_changed: "skills.repos.approval.refusal.repository_changed",
  repository_unreadable: "skills.repos.approval.refusal.repository_unreadable",
} as const satisfies Record<string, MessageKey>;

/** The words for a refusal whose reason this screen knows; null otherwise. */
export const skillRefusalKey = (error: ApiError): MessageKey | null =>
  reasonKey(error, REFUSALS);
