import type {
  GitHubAppPermissionLevel,
  GitHubAppPermissions,
} from "./github-app.ts";

// No runtime import, zod included: the web console takes these as values
// through @werft-ai/core's root entry, which ships no schema library.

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
