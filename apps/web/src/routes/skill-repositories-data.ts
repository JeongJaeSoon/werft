import { queryOptions } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  SkillGateFindingView,
  SkillRepositoryCheckResult,
  SkillRepositoryDetail,
  SkillRepositoryDiscovery,
  SkillRepositoryPendingVersionView,
  SkillRepositorySkillStatus,
  SkillRepositorySkillView,
  SkillRepositorySyncResult,
  SkillRepositoryTriggerKind,
  SkillRepositoryUsage,
  SkillRepositoryView,
} from "@werft-ai/contracts";
import { formatExactTime } from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { refusalText } from "../auth/guard.tsx";
import { reasonCode, reasonKey } from "../components/refusal.ts";
import type { Locale, MessageKey, Translate } from "../i18n/i18n.tsx";
import { CHECK_RULE_LABEL } from "./skills-data.ts";

export type SkillRepositoryId = SkillRepositoryView["id"];

/** How often the repository page reads again while a check runs, and until when. */
export const REPOSITORY_WAIT = { pollMs: 3_000, waitMs: 2 * 60_000 } as const;
export type SkillRepositorySync = NonNullable<SkillRepositoryView["last_sync"]>;
type SkillIssue = SkillRepositorySkillView["issues"][number];

export const skillRepositoryKey = (client: ApiClient, id: SkillRepositoryId) =>
  scopedKey(client, "skill-repositories", id);

export function skillRepositoryQuery(client: ApiClient, id: SkillRepositoryId) {
  return queryOptions({
    queryKey: skillRepositoryKey(client, id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/skill-repositories/{id}", {
          params: { path: { id } },
        }),
      ) as Promise<SkillRepositoryDetail>,
    retry: false,
  });
}

// Under the repository's key, so what invalidates the repository reads it too.
export const skillRepositoryUsageKey = (
  client: ApiClient,
  id: SkillRepositoryId,
) => scopedKey(client, "skill-repositories", id, "usage");

export function skillRepositoryUsageQuery(
  client: ApiClient,
  id: SkillRepositoryId,
) {
  return queryOptions({
    queryKey: skillRepositoryUsageKey(client, id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/skill-repositories/{id}/usage", {
          params: { path: { id } },
        }),
      ) as Promise<SkillRepositoryUsage>,
    retry: false,
  });
}

// contracts' SKILL_REPOSITORY_URL; apps/web takes only types from there. The
// server refuses any other address anyway, this only says so before asking.
const REPOSITORY_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(?!\.\.?(?:\.git)?\/?$)([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;
const OWNER_AND_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * The address the API takes for what was typed, `owner/name` or the whole
 * address; null when it is neither.
 */
export function repositoryUrlOf(typed: string): string | null {
  const value = typed.trim();
  const url = OWNER_AND_NAME.test(value)
    ? `https://github.com/${value}`
    : value;
  return REPOSITORY_URL.test(url) ? url : null;
}

export const SYNC_RESULT_LABEL = {
  listed: "skills.repos.sync.listed",
  github_unavailable: "skills.repos.sync.github_unavailable",
  github_waiting: "skills.repos.sync.github_waiting",
  source_missing: "skills.repos.sync.source_missing",
  rejected: "skills.repos.sync.rejected",
  owner_changed: "skills.repos.sync.owner_changed",
  access_lost: "skills.repos.sync.access_lost",
  access_changed: "skills.repos.sync.access_changed",
} as const satisfies Record<SkillRepositorySyncResult, MessageKey>;

/** A result an API newer than this console names reads as not known. */
export const syncResultLabel = (result: string): MessageKey =>
  known(SYNC_RESULT_LABEL, result) ?? "skills.repos.sync.unknown";

/** What a listing that did not read the repository means for its skills. */
export const SYNC_ALERT = {
  github_unavailable: "skills.repos.syncAlert.github_unavailable",
  github_waiting: "skills.repos.syncAlert.github_waiting",
  source_missing: "skills.repos.syncAlert.source_missing",
  rejected: "skills.repos.syncAlert.rejected",
  owner_changed: "skills.repos.syncAlert.owner_changed",
  access_lost: "skills.repos.syncAlert.access_lost",
  access_changed: "skills.repos.syncAlert.access_changed",
} as const satisfies Record<
  Exclude<SkillRepositorySyncResult, "listed">,
  MessageKey
>;

export const syncAlertText = (result: string): MessageKey =>
  known(SYNC_ALERT, result) ?? "skills.repos.syncAlert.unknown";

/**
 * The alert of a listing that did not read the repository. Waiting for
 * GitHub fails nothing: it is told in the progress tone, not warned of.
 */
export function syncAlertOf(
  t: Translate,
  sync: SkillRepositorySync,
  locale: Locale,
): { text: string; tone: "blue" | "amber" } {
  const until = waitingUntil(sync, locale);
  return {
    text:
      until === null
        ? t(syncAlertText(sync.result))
        : t("skills.repos.syncAlert.github_waiting_until", { time: until }),
    tone: sync.result === "github_waiting" ? "blue" : "amber",
  };
}

export const ACCESS_LABEL = {
  public: "skills.repos.access.public",
  installation: "skills.repos.access.installation",
} as const satisfies Record<SkillRepositoryView["access"], MessageKey>;

const TRIGGER_LABEL = {
  register: "skills.repos.trigger.register",
  manual: "skills.repos.trigger.manual",
  ref: "skills.repos.trigger.ref",
  daily: "skills.repos.trigger.daily",
  enable: "skills.repos.trigger.enable",
  push: "skills.repos.trigger.push",
} as const satisfies Record<SkillRepositoryTriggerKind, MessageKey>;

/** When a repository GitHub's rate limit holds is read again; null otherwise. */
export const waitingUntil = (
  sync: SkillRepositorySync,
  locale: Locale,
): string | null =>
  sync.result === "github_waiting" && sync.retry_at !== undefined
    ? formatExactTime(sync.retry_at, locale)
    : null;

export const syncText = (
  t: Translate,
  sync: SkillRepositorySync,
  locale: Locale,
) => {
  const until = waitingUntil(sync, locale);
  return t("skills.repos.syncValue", {
    // A kind a later API added reads as a check, not a missing label.
    trigger: t(
      known(TRIGGER_LABEL, sync.trigger.kind) ?? "skills.repos.trigger.unknown",
    ),
    result:
      until === null
        ? t(syncResultLabel(sync.result))
        : t("skills.repos.sync.github_waiting_until", { time: until }),
  });
};

/** GitHub's rate limit refused a call: when trying it again is answered. */
export const refusedUntil = (
  error: ApiError,
  locale: Locale,
): string | null => {
  const at = (error.details as { retry_at?: unknown } | null)?.retry_at;
  return error.code === "GITHUB_UNAVAILABLE" &&
    typeof at === "string" &&
    !Number.isNaN(Date.parse(at))
    ? formatExactTime(at, locale)
    : null;
};

export const STATUS_LABEL = {
  off: "skills.repos.status.off",
  unavailable: "skills.repos.status.unavailable",
  conflict: "skills.repos.status.conflict",
  checking: "skills.repos.status.checking",
  on: "skills.repos.status.on",
  failed: "skills.repos.status.failed",
  awaiting_approval: "skills.repos.status.awaiting_approval",
} as const satisfies Record<SkillRepositorySkillStatus, MessageKey>;

export const STATUS_BADGE = {
  off: "gray",
  unavailable: "amber",
  conflict: "amber",
  checking: "blue",
  on: "green",
  failed: "red",
  awaiting_approval: "amber",
} as const satisfies Record<SkillRepositorySkillStatus, string>;

const CHECK_RESULT_REASON = {
  blocked: "skills.repos.result.blocked",
  rejected: "skills.repos.result.rejected",
  source_missing: "skills.repos.result.source_missing",
  github_unavailable: "skills.repos.result.github_unavailable",
  gate_unavailable: "skills.repos.result.gate_unavailable",
  withheld: "skills.repos.result.withheld",
  baseline_changed: "skills.repos.result.baseline_changed",
  name_conflict: "skills.repos.result.name_conflict",
} as const satisfies Record<
  Exclude<SkillRepositoryCheckResult, "passed">,
  MessageKey
>;

// The gate may name a rule this build has no words for; it is shown as sent.
const GATE_RULE_LABEL = {
  file_type: "skills.repos.rule.file_type",
  hidden_override: "skills.repos.rule.hidden_override",
  secret: "skills.repos.rule.secret",
  hidden_unicode: "skills.repos.rule.hidden_unicode",
  instruction_like: "skills.repos.rule.instruction_like",
  host_not_allowlisted: "skills.repos.rule.host_not_allowlisted",
  network_call: "skills.repos.rule.network_call",
  media_run: "skills.repos.rule.media_run",
  license_missing: "skills.repos.rule.license_missing",
  license_unclassified: "skills.repos.rule.license_unclassified",
  license_notice_missing: "skills.repos.rule.license_notice_missing",
} as const satisfies Record<string, MessageKey>;

const ISSUE_LABEL = {
  bad_frontmatter: "skills.repos.issue.bad_frontmatter",
  disallowed_frontmatter_key: "skills.repos.issue.disallowed_frontmatter_key",
  dynamic_context: "skills.repos.issue.dynamic_context",
  denied_path: "skills.repos.issue.denied_path",
  path_not_allowed: "skills.repos.issue.path_not_allowed",
  unsafe_path: "skills.repos.issue.unsafe_path",
  unsupported_entry_kind: "skills.repos.issue.unsupported_entry_kind",
  missing_skill_file: "skills.repos.issue.missing_skill_file",
  marketplace_too_large: "skills.repos.issue.marketplace_too_large",
  marketplace_invalid: "skills.repos.issue.marketplace_invalid",
  external_source: "skills.repos.issue.external_source",
  path_outside_repository: "skills.repos.issue.path_outside_repository",
  too_many_files: "skills.repos.issue.too_many_files",
  file_too_large: "skills.repos.issue.file_too_large",
  bundle_too_large: "skills.repos.issue.bundle_too_large",
  name_changed: "skills.repos.issue.name_changed",
  tree_truncated: "skills.repos.issue.tree_truncated",
  too_many_skills: "skills.repos.issue.too_many_skills",
  path_too_long: "skills.repos.issue.path_too_long",
  listing_too_large: "skills.repos.issue.listing_too_large",
} as const satisfies Record<string, MessageKey>;

const DISCOVERY_LABEL = {
  marketplace: "skills.repos.discovery.marketplace",
  folders: "skills.repos.discovery.folders",
} as const satisfies Record<SkillRepositoryDiscovery, MessageKey>;

/**
 * How the last listing found the skills. Unknown before a listing, and when
 * a host from before `discovery` wrote the last check or left it out.
 */
export function discoveryText(
  t: Translate,
  repository: Pick<SkillRepositoryView, "discovery">,
): string {
  const discovery: unknown = repository.discovery ?? null;
  return t(
    typeof discovery === "string" && Object.hasOwn(DISCOVERY_LABEL, discovery)
      ? DISCOVERY_LABEL[discovery as SkillRepositoryDiscovery]
      : "skills.repos.discovery.unknown",
  );
}

/**
 * A marketplace listing's skills under its plugins, in the file's order:
 * each skill once, under the first plugin that names it, and the ones the
 * file no longer names last, under none (`plugin: null`). Any other
 * listing is one group. `external` names the plugins whose source is not in
 * the repository.
 */
export function skillGroups<S extends { readonly path: string }>(
  repository: Pick<SkillRepositoryView, "discovery" | "plugins">,
  skills: readonly S[],
): {
  marketplace: boolean;
  groups: Array<{ plugin: string | null; skills: S[] }>;
  external: string[];
} {
  // A host from before them leaves both out.
  const plugins = repository.plugins ?? [];
  if (repository.discovery !== "marketplace")
    return {
      marketplace: false,
      groups: [{ plugin: null, skills: [...skills] }],
      external: [],
    };
  const placed = new Set<string>();
  const groups: Array<{ plugin: string | null; skills: S[] }> = [];
  for (const plugin of plugins) {
    if (plugin.external) continue;
    const named = new Set(plugin.paths);
    const own = skills.filter(
      (skill) => named.has(skill.path) && !placed.has(skill.path),
    );
    for (const skill of own) placed.add(skill.path);
    if (own.length > 0) groups.push({ plugin: plugin.name, skills: own });
  }
  const rest = skills.filter((skill) => !placed.has(skill.path));
  if (rest.length > 0) groups.push({ plugin: null, skills: rest });
  return {
    marketplace: true,
    groups,
    external: plugins
      .filter((plugin) => plugin.external)
      .map((plugin) => plugin.name),
  };
}

const CONFLICT_REASON = {
  upload: "skills.repos.reason.conflict.upload",
  github: "skills.repos.reason.conflict.github",
} as const satisfies Record<
  NonNullable<SkillRepositorySkillView["name_owner"]>,
  MessageKey
>;

const known = <M extends Record<string, MessageKey>>(
  labels: M,
  code: string,
): MessageKey | null =>
  Object.hasOwn(labels, code) ? (labels[code as keyof M] as MessageKey) : null;

export const gateRuleText = (t: Translate, rule: string) => {
  const label = known(GATE_RULE_LABEL, rule);
  return label ? t(label) : rule;
};

// A notice merges the library's change checks with the gate's warnings and
// notices; the change checks have the words a reviewer already knows.
const NOTICE_RULE_LABEL = {
  license_changed: "skills.repos.rule.license_changed",
  binary_added: "skills.repos.rule.binary_added",
  module_missing: "skills.repos.rule.module_missing",
  modules_unjudged: "skills.repos.rule.modules_unjudged",
} as const satisfies Record<string, MessageKey>;

const MODULE_RULES: ReadonlySet<string> = new Set([
  "module_missing",
  "modules_unjudged",
]);

/**
 * What a skill's row says of its last check: the warnings, then what its
 * scripts import that the worker image lacks, or that nothing could tell.
 */
export function checkLines(
  t: Translate,
  check: {
    readonly warnings: readonly SkillGateFindingView[];
    readonly notices: readonly SkillGateFindingView[];
  },
): string[] {
  const modules = check.notices
    .filter((finding) => MODULE_RULES.has(finding.rule))
    .map((finding) => noticeFindingText(t, finding));
  if (check.warnings.length === 0) return modules;
  const rules = check.warnings.map((finding) => gateRuleText(t, finding.rule));
  return [
    t("skills.repos.skills.warnings", {
      count: check.warnings.length,
      rules: rules.join(", "),
    }),
    ...modules,
  ];
}

const SAMPLES_SHOWN = 3;

/** One rule of a notice, with the hosts or code points it names. */
export function noticeFindingText(
  t: Translate,
  finding: SkillGateFindingView,
): string {
  const label =
    known(CHECK_RULE_LABEL, finding.rule) ??
    known(NOTICE_RULE_LABEL, finding.rule);
  const rule = label ? t(label) : gateRuleText(t, finding.rule);
  if (finding.samples.length === 0) return rule;
  const paths = finding.samples.slice(0, SAMPLES_SHOWN).join(", ");
  const more = finding.samples.length - SAMPLES_SHOWN;
  return more > 0
    ? t("skills.repos.findingMore", { rule, paths, count: more })
    : t("skills.repos.finding", { rule, paths });
}

/**
 * The version a manager is asked to approve. Switched off, the skill is in
 * no new session and asks for no approval.
 */
export const awaitingApproval = (
  skill: SkillRepositorySkillView,
): SkillRepositoryPendingVersionView | null =>
  skill.enabled ? skill.pending_version : null;

export const APPROVAL_REFUSAL = {
  baseline_changed: "skills.repos.approval.refusal.baseline_changed",
  not_latest: "skills.repos.approval.refusal.not_latest",
  repository_changed: "skills.repos.approval.refusal.repository_changed",
  repository_unreadable: "skills.repos.approval.refusal.repository_unreadable",
} as const satisfies Record<
  NonNullable<SkillRepositoryPendingVersionView["refusal"]>,
  MessageKey
>;

// Issues whose server sentence tells the reader what to do: this screen's
// own sentence stands alone, for the switch beside it may be withheld.
const WORDED: ReadonlySet<string> = new Set(["name_changed"]);

const PATHS_SHOWN = 3;
const ISSUES_SHOWN = 5;

/** The gate's blocks, which an upload's refusal names as issues by their rule. */
const GATE_BLOCK_RULES: ReadonlySet<string> = new Set([
  "file_type",
  "hidden_override",
  "secret",
]);

/** An issue the gate raised, not the checker: its rule is its `code`. */
export const isGateIssue = (issue: { readonly code: string }) =>
  GATE_BLOCK_RULES.has(issue.code);

/**
 * A refused upload's gate issues as the findings a repository's blocked
 * check lists: one per rule, with the files it matched.
 */
export function gateFindingsOf(
  issues: readonly { readonly code: string; readonly path: string }[],
): SkillGateFindingView[] {
  const byRule = new Map<string, string[]>();
  for (const issue of issues)
    if (isGateIssue(issue))
      byRule.set(issue.code, [...(byRule.get(issue.code) ?? []), issue.path]);
  return [...byRule].map(([rule, paths]) => ({ rule, paths, samples: [] }));
}

/** A rule with the files it matched; never the matched text itself. */
export function findingText(
  t: Translate,
  finding: SkillGateFindingView,
): string {
  const rule = gateRuleText(t, finding.rule);
  if (finding.paths.length === 0) return rule;
  const paths = finding.paths.slice(0, PATHS_SHOWN).join(", ");
  const more = finding.paths.length - PATHS_SHOWN;
  return more > 0
    ? t("skills.repos.findingMore", { rule, paths, count: more })
    : t("skills.repos.finding", { rule, paths });
}

/** What to do about the findings, when one of them looks like a secret. */
export const placeholderHelp = (
  t: Translate,
  findings: readonly SkillGateFindingView[],
): string[] =>
  findings.some(({ rule }) => rule === "secret")
    ? [t("skills.refused.placeholder")]
    : [];

/** Why the skill is where it is: a sentence, then the files and rules under it. */
export interface SkillReason {
  readonly text: string;
  readonly details: readonly string[];
}

// The server's sentence is English and says exactly which value failed, so
// it stays under the sentence this screen has for the code. Issues of one
// code share that sentence.
export function issueReasons(
  t: Translate,
  issues: readonly SkillIssue[],
): SkillReason[] {
  const reasons: { text: string; details: string[] }[] = [];
  const byCode = new Map<string, { text: string; details: string[] }>();
  // One issue sent twice is one issue, for what shows and for the count.
  const distinct = [
    ...new Map(
      issues.map((issue) => [
        [issue.code, issue.path, issue.message].join("\n"),
        issue,
      ]),
    ).values(),
  ];
  for (const issue of distinct.slice(0, ISSUES_SHOWN)) {
    const detail =
      issue.path === ""
        ? issue.message
        : t("skills.repos.issueDetail", {
            path: issue.path,
            message: issue.message,
          });
    const label = known(ISSUE_LABEL, issue.code);
    const same = byCode.get(issue.code);
    if (same) {
      if (!WORDED.has(issue.code)) same.details.push(detail);
      continue;
    }
    const reason =
      label === null
        ? { text: detail, details: [] }
        : { text: t(label), details: WORDED.has(issue.code) ? [] : [detail] };
    // A code without words here shows each of its sentences on its own.
    if (label !== null) byCode.set(issue.code, reason);
    reasons.push(reason);
  }
  const more = distinct.length - ISSUES_SHOWN;
  if (more > 0)
    reasons.push({
      text: t("skills.refused.moreIssues", { count: more }),
      details: [],
    });
  return reasons;
}

type SkillCheck = NonNullable<SkillRepositorySkillView["last_check"]>;

/** Whether this check switched the skill off by itself. */
const turnedOffBy = (check: SkillCheck) =>
  check.result === "name_conflict" ||
  check.issues.some((issue) => issue.code === "name_changed");

/**
 * A check that passed another version than the current one or the one
 * waiting for approval: an owner approved the current one past it (an
 * upgrade keeps the check from before), so it says nothing of what runs.
 */
export const checkOfOtherVersion = (skill: SkillRepositorySkillView) =>
  skill.current_version_id !== null &&
  skill.last_check !== null &&
  skill.last_check.result === "passed" &&
  skill.last_check.version_id !== null &&
  skill.last_check.version_id !== skill.current_version_id &&
  skill.last_check.version_id !== skill.pending_version?.version_id;

/** A current version beside a check that did not pass: the update waits. */
export const updateHeld = (skill: SkillRepositorySkillView) =>
  skill.enabled &&
  skill.current_version_id !== null &&
  skill.last_check !== null &&
  skill.last_check.result !== "passed";

/**
 * Everything that keeps the skill from being on with its newest content, in
 * the order a manager meets it: the listing, the name, the source, the check.
 */
export function skillReasons(
  t: Translate,
  skill: SkillRepositorySkillView,
): SkillReason[] {
  const reasons = issueReasons(t, skill.issues);
  if (skill.status === "conflict") {
    reasons.push({
      text: t(
        skill.name_owner === null
          ? "skills.repos.reason.conflict.unknown"
          : CONFLICT_REASON[skill.name_owner],
      ),
      details: [],
    });
  } else if (skill.name_shared && skill.status === "off") {
    reasons.push({ text: t("skills.repos.reason.nameShared"), details: [] });
  }
  if (!skill.present)
    reasons.push({ text: t("skills.repos.reason.gone"), details: [] });
  const check = skill.last_check;
  if (skill.status === "checking" && check === null)
    reasons.push({ text: t("skills.repos.reason.checking"), details: [] });
  // On with no version and no check that says why: the one that passed was
  // rejected or archived by hand.
  if (
    skill.status === "failed" &&
    (check === null || check.result === "passed")
  )
    reasons.push({ text: t("skills.repos.reason.noVersion"), details: [] });
  if (skill.enabled && checkOfOtherVersion(skill))
    reasons.push({
      text: t("skills.repos.reason.currentUnchecked"),
      details: [],
    });
  // A switch turned off keeps its last check; only one that turned it off
  // itself (the name went to another skill, or SKILL.md names another) still
  // says why it is off.
  if (
    check !== null &&
    check.result !== "passed" &&
    (skill.enabled || turnedOffBy(check))
  ) {
    if (updateHeld(skill))
      reasons.push({ text: t("skills.repos.reason.updateHeld"), details: [] });
    reasons.push({
      // Kept on, the name stays this skill's: only the update was held back.
      text: t(
        check.result === "name_conflict" && skill.enabled
          ? "skills.repos.result.name_conflict_update"
          : CHECK_RESULT_REASON[check.result],
      ),
      details: [
        ...check.blocks.map((finding) => findingText(t, finding)),
        ...placeholderHelp(t, check.blocks),
      ],
    });
    reasons.push(...issueReasons(t, check.issues));
  }
  return reasons;
}

const REFUSALS = {
  no_installation: "skills.repos.refused.no_installation",
  repository_not_reachable: "skills.repos.refused.repository_not_reachable",
  // From an API before private repositories.
  repository_not_found: "skills.repos.refused.repository_not_found",
  repository_not_public: "skills.repos.refused.repository_not_public",
  access_changed: "skills.repos.refused.access_changed",
  owner_changed: "skills.repos.refused.owner_changed",
  ref_not_found: "skills.refused.ref_not_found",
  listing_refused: "skills.repos.refused.listing_refused",
  repository_already_registered:
    "skills.repos.refused.repository_already_registered",
  source_name_taken: "skills.repos.refused.source_name_taken",
  skill_listing_refused: "skills.repos.refused.skill_listing_refused",
  skill_missing: "skills.repos.refused.skill_missing",
  repository_removed: "skills.repos.refused.repository_removed",
  skill_name_conflict: "skills.repos.refused.skill_name_conflict",
  repository_changed: "skills.repos.refused.repository_changed",
} as const satisfies Record<string, MessageKey>;

export function issuesOf(error: ApiError): SkillIssue[] {
  const issues = (error.details as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.filter((issue: unknown): issue is SkillIssue => {
    const fields = issue as Partial<Record<keyof SkillIssue, unknown>> | null;
    return (
      typeof fields?.path === "string" &&
      typeof fields.code === "string" &&
      typeof fields.message === "string"
    );
  });
}

/**
 * Whether a call that failed may still have been applied, and a check it
 * started may still be running: the server did not answer it, or not in
 * full. A refusal the server worded changed nothing.
 */
export const unanswered = (error: ApiError) =>
  error.code === "BACKEND_UNAVAILABLE" ||
  error.code === "INTERNAL_ERROR" ||
  error.code === "NETWORK_ERROR";

/** Refused because no installation of the workspace's App reads the repository. */
export const refusedAsUnreachable = (error: ApiError) => {
  const reason = reasonCode(error);
  return (
    reason === "repository_not_reachable" || reason === "repository_not_public"
  );
};

/** Refused because the repository was removed meanwhile. */
export const refusedAsRemoved = (error: ApiError) =>
  reasonCode(error) === "repository_removed";

/** A refused repository call in this screen's words, by its `reason_code`. */
export function repositoryRefusalText(
  t: Translate,
  error: ApiError,
  role: string | undefined,
  locale: Locale,
): string {
  const until = refusedUntil(error, locale);
  if (until !== null) {
    return t("skills.repos.refused.github_waiting", { time: until });
  }
  const key = reasonKey(error, REFUSALS);
  if (key === null && unanswered(error))
    return t("skills.repos.refused.unanswered");
  if (key === null) return refusalText(t, error, "workspace.manage", role);
  // `listing_refused` names each limit the repository is past.
  const issues = issueReasons(t, issuesOf(error)).map((issue) =>
    [issue.text, ...issue.details].join(" "),
  );
  // `source_name_taken` names the repositories that hold the names.
  const holders = holdersOf(error);
  return [
    t(key),
    ...issues,
    ...(holders.length === 0
      ? []
      : [t("skills.repos.refused.source_name_holders", { holders })]),
  ].join(" ");
}

function holdersOf(error: ApiError): string {
  const holders = (error.details as { holders?: unknown } | null)?.holders;
  if (!Array.isArray(holders)) return "";
  return holders
    .filter(
      (one: unknown): one is { repository: string; source_name: string } => {
        const fields = one as {
          repository?: unknown;
          source_name?: unknown;
        } | null;
        return (
          typeof fields?.repository === "string" &&
          typeof fields.source_name === "string"
        );
      },
    )
    .map((one) => `${one.repository} (${one.source_name})`)
    .join(", ");
}
