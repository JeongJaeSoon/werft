import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubMergeConditions,
} from "@werft-ai/platform";
import { statusOf } from "./once-failure.ts";
import { githubRetryAt } from "./retry-at.ts";
import { graphqlBaseOf, unexpected } from "./skill-blobs.ts";

const CONDITIONS = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    reviewDecision
    latestOpinionatedReviews(first: ${GITHUB_PAGE_ITEMS}, writersOnly: true) {
      totalCount nodes { state author { login } } }
    reviewThreads(first: ${GITHUB_PAGE_ITEMS}) { totalCount nodes { isResolved } }
    baseRef { refUpdateRule {
      requiredApprovingReviewCount requiredStatusCheckContexts
      requiresConversationResolution requiresCodeOwnerReviews } }
  } } }`;

type Listed<T> = { totalCount: number; nodes: (T | null)[] } | null;
type RawConditions = {
  reviewDecision: GitHubMergeConditions["reviewDecision"];
  latestOpinionatedReviews: Listed<{
    state: string;
    author: { login: string } | null;
  }>;
  reviewThreads: Listed<{ isResolved: boolean }>;
  baseRef: {
    refUpdateRule: {
      requiredApprovingReviewCount: number | null;
      requiredStatusCheckContexts: (string | null)[] | null;
      requiresConversationResolution: boolean;
      requiresCodeOwnerReviews: boolean;
    } | null;
  } | null;
};
type RawRule = {
  type: string;
  parameters?: {
    required_approving_review_count?: number;
    require_code_owner_review?: boolean;
    required_review_thread_resolution?: boolean;
    required_status_checks?: { context: string }[];
    strict_required_status_checks_policy?: boolean;
  };
};

/** Rules that can hold a merge and say nothing here of what is missing. */
const OTHER_RULES = new Set([
  "code_quality",
  "code_scanning",
  "merge_queue",
  "required_deployments",
  "required_signatures",
  "workflows",
]);

const reviewsOf = (
  listed: RawConditions["latestOpinionatedReviews"],
): GitHubMergeConditions["reviews"] => {
  if (listed === null || listed.totalCount > listed.nodes.length) return null;
  const by = (state: string) =>
    listed.nodes.flatMap((review) => (review?.state === state ? [review] : []));
  return {
    approvals: by("APPROVED").length,
    changesRequestedBy: by("CHANGES_REQUESTED").flatMap(({ author }) =>
      author === null ? [] : [author.login],
    ),
  };
};

const conversationsOf = (
  listed: RawConditions["reviewThreads"],
): GitHubMergeConditions["conversations"] =>
  listed && {
    unresolved: listed.nodes.filter((thread) => thread?.isResolved === false)
      .length,
    more: listed.totalCount > listed.nodes.length,
  };

/** What stands between a pull request and its merge, as one grant reads it. */
export function mergeReadsOf(deps: {
  /** One request each, never retried or held back. */
  once: Octokit;
  failed: (what: string, error: unknown) => Error;
  apiBase: string;
  target: { owner: string; repo: string };
  headers: { authorization: string };
}): Pick<GitHubApi, "getMergeConditions"> {
  const { once, failed, target, headers } = deps;

  async function pullRequestOf(
    number: number,
  ): Promise<{ read: RawConditions; whole: boolean }> {
    const { data: answered } = (await once.request("POST /graphql", {
      baseUrl: graphqlBaseOf(deps.apiBase),
      query: CONDITIONS,
      variables: { ...target, number },
      headers,
    })) as {
      data: {
        data?: { repository: { pullRequest: RawConditions | null } | null };
        errors?: unknown;
      };
    };
    // A field GitHub may not show is null beside an error; the rest stands.
    const read = answered.data?.repository?.pullRequest;
    if (!read) throw unexpected("GitHub answered no pull request");
    return { read, whole: answered.errors === undefined };
  }

  /** The active rulesets' rules on a branch; none where it has no rulesets. */
  async function rulesOf(branch: string): Promise<RawRule[]> {
    try {
      const { data } = await once.request(
        "GET /repos/{owner}/{repo}/rules/branches/{branch}",
        { ...target, branch, per_page: GITHUB_PAGE_ITEMS, headers },
      );
      return data as RawRule[];
    } catch (error) {
      // A plan or an Enterprise Server without rulesets. A 403 for the rate
      // limit says nothing of them.
      if (
        [403, 404].includes(statusOf(error) ?? 0) &&
        githubRetryAt(error, new Date()) === null
      ) {
        return [];
      }
      throw error;
    }
  }

  const behindBy = async (base: string, headSha: string) =>
    await once
      .request("GET /repos/{owner}/{repo}/compare/{basehead}", {
        ...target,
        basehead: `${base}...${headSha}`,
        per_page: 1,
        headers,
      })
      .then(({ data }) => data.behind_by)
      .catch(() => null);

  return {
    async getMergeConditions(number, base, headSha) {
      try {
        const [{ read, whole }, rules, behind] = await Promise.all([
          pullRequestOf(number),
          rulesOf(base),
          behindBy(base, headSha),
        ]);
        const protection = read.baseRef?.refUpdateRule ?? null;
        const parameters = rules.map((rule) => rule.parameters ?? {});
        const asks = (
          key:
            | "require_code_owner_review"
            | "required_review_thread_resolution"
            | "strict_required_status_checks_policy",
        ) => parameters.some((rule) => rule[key] === true);
        const checks = [
          ...parameters.flatMap((rule) =>
            (rule.required_status_checks ?? []).map(({ context }) => context),
          ),
          ...(protection?.requiredStatusCheckContexts ?? []),
        ];
        return {
          reviewDecision: read.reviewDecision,
          reviews: reviewsOf(read.latestOpinionatedReviews),
          conversations: conversationsOf(read.reviewThreads),
          behindBy: behind,
          required: {
            approvals: Math.max(
              0,
              protection?.requiredApprovingReviewCount ?? 0,
              ...parameters.map(
                (rule) => rule.required_approving_review_count ?? 0,
              ),
            ),
            codeOwner:
              protection?.requiresCodeOwnerReviews === true ||
              asks("require_code_owner_review"),
            conversations:
              protection?.requiresConversationResolution === true ||
              asks("required_review_thread_resolution"),
            checks: [
              ...new Set(checks.filter((name): name is string => !!name)),
            ],
            upToDate: asks("strict_required_status_checks_policy")
              ? true
              : protection === null && whole
                ? false
                : null,
            others: [
              ...new Set(
                rules
                  .map(({ type }) => type)
                  .filter((type) => OTHER_RULES.has(type)),
              ),
            ],
          },
        };
      } catch (error) {
        throw failed("merge conditions read", error);
      }
    },
  };
}
