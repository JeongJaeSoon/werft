import type {
  GitHubAppPermissionLevel,
  GitHubAppPermissions,
} from "./github-app.ts";
import type { GitHubRefusal } from "./github-settings.ts";

// No runtime import, zod included: the web console takes these as values
// through @werft-ai/core's root entry, which ships no schema library, and
// @werft-ai/react/components.

export const AGENT_GITHUB_ACTIONS_ALLOW_MAX = 32;
/** An allow-list entry's workflow: a file under `.github/workflows/`, never a path. */
export const AGENT_GITHUB_WORKFLOW_FILE = /^[A-Za-z0-9._-]+\.ya?ml$/;
export const AGENT_GITHUB_REF_MAX_LENGTH = 255;

export const GITHUB_PERMISSION_RANK: Record<GitHubAppPermissionLevel, number> =
  { read: 1, write: 2, admin: 3 };

/** The permissions `asked` names that `granted` does not hold at that level. */
export function githubPermissionsMissing(
  granted: GitHubAppPermissions,
  asked: GitHubAppPermissions,
): string[] {
  return Object.entries(asked)
    .filter(([name, level]) => {
      const held = granted[name];
      return (
        held === undefined ||
        GITHUB_PERMISSION_RANK[held] < GITHUB_PERMISSION_RANK[level]
      );
    })
    .map(([name]) => name)
    .sort();
}

/**
 * What an author App is to hold and to hear beside its features, for a
 * session to go on with its pull request as soon as something is new there.
 */
export const GITHUB_FOLLOW_PERMISSIONS = {
  checks: "write",
  issues: "write",
} as const satisfies GitHubAppPermissions;
export const GITHUB_FOLLOW_EVENTS = [
  "check_suite",
  "issue_comment",
  "issues",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
] as const;

/** The branches the platform pushes to; never run by a dispatch. */
export const GITHUB_AGENT_REF_PREFIX = "agent/";

/**
 * An allow-list `ref` against a branch: literal but for `*`, which matches
 * any run of characters other than `/`.
 */
export function githubRefMatches(pattern: string, ref: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${source}$`).test(ref);
}

/**
 * Whether an allow-list `ref` can match an `agent/` branch, which a dispatch
 * never runs: its part before the first `/` matches `agent`.
 */
export function githubRefNamesAgentBranch(pattern: string): boolean {
  const slash = pattern.indexOf("/");
  return (
    slash >= 0 &&
    githubRefMatches(
      pattern.slice(0, slash),
      GITHUB_AGENT_REF_PREFIX.slice(0, -1),
    )
  );
}

/**
 * Who refused, for each reason of the gate: Werft's settings (`policy`), a
 * rule of Werft's that no setting turns off (`platform`), or GitHub, asked for
 * the token.
 */
const GITHUB_REFUSAL_BY: Record<
  GitHubRefusal,
  "policy" | "platform" | "github"
> = {
  session_stopped: "platform",
  github_disabled: "policy",
  repository_not_allowed: "policy",
  feature_off: "policy",
  over_workspace_ceiling: "policy",
  app_permission_missing: "github",
  no_reviewer_app: "policy",
  app_required: "policy",
  workflow_not_allowed: "policy",
  agent_ref_refused: "platform",
  pushed_ref_refused: "platform",
  run_ref_unprovable: "platform",
  actions_off: "policy",
  github_settings_unsupported: "platform",
  github_host_unsupported: "platform",
  repository_none: "policy",
  workflow_review_need_session_repository: "platform",
  ambiguous_app: "policy",
  pinned_app_removed: "policy",
  merge_off: "policy",
  review_off: "policy",
  not_own_pull_request: "platform",
  agent_deleted: "platform",
  mention_not_permitted: "platform",
  mention_late: "platform",
  answers_comment_only: "platform",
};

/** GitHub for a reason that is none of the gate's: it was asked. */
export function githubRefusalBy(
  reason: unknown,
): "policy" | "platform" | "github" {
  return typeof reason === "string" && Object.hasOwn(GITHUB_REFUSAL_BY, reason)
    ? GITHUB_REFUSAL_BY[reason as GitHubRefusal]
    : "github";
}
