import type { GitHubAppCredential } from "../../github/ports/github-app-store.ts";
import type { BundleInputFile } from "../bundles/bundle-validator.ts";
import type { SkillSyncIssue } from "../ports/skill-git-source-store.ts";
import type { SkillRepository } from "../ports/skill-repository-store.ts";

// How a skill repository's check reads GitHub: the reader port, its shapes,
// and the timings of the check and the daily pass.
type AppKey = Pick<GitHubAppCredential, "appId" | "apiBase" | "privateKey">;

/** A skill directory read at one commit, as the reader found it. */
export type GitHubSkillTree =
  | { kind: "files"; files: BundleInputFile[] }
  /** The path is not a directory at that commit. */
  | { kind: "missing" }
  /** Refused before its contents were fetched (size, count, a submodule). */
  | { kind: "refused"; issues: SkillSyncIssue[] };

/**
 * A repository as one installation's token reads it. A public repository
 * reads whether or not that installation covers it.
 */
export type GitHubSkillRepository = {
  id: number;
  /** `owner/name` now. */
  fullName: string;
  /** The owning account's id: a transfer changes it, a rename does not. */
  ownerId: number;
  /** GitHub's `visibility` is `public`; private and internal are not. */
  public: boolean;
  /** The branch a repository registered with no ref follows. */
  defaultBranch: string;
  /** The license as GitHub names it, an SPDX id; null when it names none. */
  license: string | null;
};

/** One entry of a commit's tree, as GitHub lists it. */
export type GitHubTreeEntry = {
  /** Counted down the tree, starting at the repository root. */
  path: string;
  /** `120000` is a symlink, `100755` a file with an execute bit. */
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  /** A blob's bytes; 0 for a tree or a submodule. */
  size: number;
};

export type GitHubRepositoryTree = {
  /** The root tree's sha. */
  sha: string;
  entries: GitHubTreeEntry[];
  /** GitHub cut the listing short: this is not the whole tree. */
  truncated: boolean;
};

/** GitHub as one installation's token reads it. Throws GitHubAppCheckError. */
export interface GitHubSkillReader {
  /** The repository named `owner/name`; null when the token cannot read it. */
  repository(
    app: AppKey,
    installationId: number,
    owner: string,
    name: string,
  ): Promise<GitHubSkillRepository | null>;
  /** The repository with that GitHub id, under whatever name it has now. */
  repositoryById(
    app: AppKey,
    installationId: number,
    repositoryId: number,
  ): Promise<GitHubSkillRepository | null>;
  /** The commit `ref` names now (by repository id); null when none. */
  resolve(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    ref: string,
  ): Promise<string | null>;
  /** The files under `path` at `commit`, paths relative to `path`. */
  read(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    commit: string,
    path: string,
  ): Promise<GitHubSkillTree>;
  /** Every entry under the root of `commit`, in one read; null when the commit is not there. */
  tree(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    commit: string,
  ): Promise<GitHubRepositoryTree | null>;
  /** The bytes of those blobs by sha; one not there, or binary, is left out. */
  blobs(
    app: AppKey,
    installationId: number,
    repositoryId: number,
    shas: readonly string[],
  ): Promise<Map<string, Uint8Array>>;
}

/**
 * The reader of each way a repository is read. `public` holds no permission
 * to contents, so GitHub answers it with those of public repositories alone.
 */
export type GitHubSkillReaders = Record<
  SkillRepository["access"],
  GitHubSkillReader
>;

export const SKILL_CHECK_LEASE_MS = 5 * 60_000;
export const SKILL_DAILY_INTERVAL_MS = 24 * 60 * 60_000;
/** How often a replica looks for sources whose day has passed. */
export const SKILL_DAILY_CHECK_PASS_MS = 10 * 60_000;
/**
 * How long the daily pass's claim on a source lasts: a replica that died
 * before checking it lets it go then. Longer than a batch takes.
 */
export const SKILL_DAILY_CLAIM_MS = 30 * 60_000;

/**
 * Which of an App's installations reads a public repository it is not
 * installed on: the oldest one not suspended, so the choice is stable.
 */
export function publicReadingInstallation<
  T extends { id: number; suspendedAt: Date | null },
>(installations: readonly T[]): T | null {
  return (
    installations
      .filter((one) => one.suspendedAt === null)
      .sort((a, b) => a.id - b.id)[0] ?? null
  );
}
