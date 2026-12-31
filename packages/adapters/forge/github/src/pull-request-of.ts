import {
  PULL_REQUEST_MERGE_METHOD_VALUES,
  type PullRequestMergeMethod,
} from "@werft-ai/contracts";
import type { ForgePullRequest } from "@werft-ai/platform";

export function repositoryOf(
  data: {
    id: number | bigint;
    default_branch: string;
    private: boolean;
    size?: number;
  } & Parameters<typeof mergeMethodsOf>[0],
) {
  return {
    id: Number(data.id),
    defaultBranch: data.default_branch,
    private: data.private,
    ...(data.size !== undefined && { sizeKilobytes: data.size }),
    ...mergeMethodsOf(data),
  };
}

/** The merge methods a repository's settings allow, when its answer has them. */
function mergeMethodsOf(repository: {
  allow_squash_merge?: boolean;
  allow_merge_commit?: boolean;
  allow_rebase_merge?: boolean;
}): { mergeMethods?: PullRequestMergeMethod[] } {
  const allowed = {
    squash: repository.allow_squash_merge,
    merge: repository.allow_merge_commit,
    rebase: repository.allow_rebase_merge,
  };
  // GitHub leaves them out for a token that may not write the contents.
  if (Object.values(allowed).every((set) => set === undefined)) return {};
  return {
    mergeMethods: PULL_REQUEST_MERGE_METHOD_VALUES.filter(
      (method) => allowed[method] !== false,
    ),
  };
}

export function pullRequestOf(data: {
  number: number;
  html_url: string;
  state: string;
  head: { ref: string; sha: string };
  base: { ref: string; repo?: { id: number | bigint } };
  merged_at?: string | null;
  closed_at?: string | null;
}): ForgePullRequest {
  return {
    number: data.number,
    url: data.html_url,
    state: data.state === "open" ? "open" : "closed",
    head: data.head.ref,
    headSha: data.head.sha,
    base: data.base.ref,
    mergedAt: data.merged_at ?? null,
    closedAt: data.closed_at ?? null,
    ...(data.base.repo?.id === undefined
      ? {}
      : { githubRepositoryId: Number(data.base.repo.id) }),
  };
}
