import { describe, expect, test } from "bun:test";
import type { Octokit } from "@octokit/core";
import { GitHubCallError } from "@werft-ai/platform";
import { mergeReadsOf } from "./merge-reads.ts";

const SHA = "a".repeat(40);
const RULES = "GET /repos/{owner}/{repo}/rules/branches/{branch}";
const COMPARE = "GET /repos/{owner}/{repo}/compare/{basehead}";

const status = (code: number) =>
  Object.assign(new Error("no"), { status: code });

/** The reads over a GitHub that answers each route with `routes`. */
function readsWith(routes: {
  pullRequest?: Record<string, unknown> | null;
  errors?: unknown;
  rules?: unknown;
  behind?: unknown;
}) {
  const asked: { route: string; parameters: Record<string, unknown> }[] = [];
  const answers: Record<string, unknown> = {
    "POST /graphql": {
      data: { repository: { pullRequest: routes.pullRequest ?? null } },
      ...(routes.errors === undefined ? {} : { errors: routes.errors }),
    },
    [RULES]: routes.rules ?? [],
    [COMPARE]: routes.behind ?? { behind_by: 0 },
  };
  const once = {
    async request(route: string, parameters: Record<string, unknown>) {
      asked.push({ route, parameters });
      const data = answers[route];
      if (data instanceof Error) throw data;
      return { data };
    },
  } as unknown as Octokit;
  const { getMergeConditions } = mergeReadsOf({
    once,
    failed: (what, error) =>
      new GitHubCallError(
        what,
        (error as { status?: number }).status ?? null,
        null,
      ),
    apiBase: "https://api.github.com",
    target: { owner: "acme", repo: "web" },
    headers: { authorization: `token ${crypto.randomUUID()}` },
  });
  return { read: () => getMergeConditions(7, "main", SHA), asked };
}

const plain = {
  reviewDecision: null,
  latestOpinionatedReviews: { totalCount: 0, nodes: [] },
  reviewThreads: { totalCount: 0, nodes: [] },
  baseRef: { refUpdateRule: null },
};

describe("getMergeConditions", () => {
  test("a branch that asks for nothing asks for nothing", async () => {
    const { read, asked } = readsWith({ pullRequest: plain });
    expect(await read()).toEqual({
      reviewDecision: null,
      reviews: { approvals: 0, changesRequestedBy: [] },
      conversations: { unresolved: 0, more: false },
      behindBy: 0,
      required: {
        approvals: 0,
        codeOwner: false,
        conversations: false,
        checks: [],
        upToDate: false,
        others: [],
      },
    });
    expect(asked.map(({ route }) => route).sort()).toEqual([
      COMPARE,
      RULES,
      "POST /graphql",
    ]);
    expect(
      asked.find(({ route }) => route === COMPARE)?.parameters.basehead,
    ).toBe(`main...${SHA}`);
  });

  test("a branch protection and rulesets are taken together, the stricter of each", async () => {
    const { read } = readsWith({
      pullRequest: {
        reviewDecision: "REVIEW_REQUIRED",
        latestOpinionatedReviews: {
          totalCount: 3,
          nodes: [
            { state: "APPROVED", author: { login: "octocat" } },
            { state: "CHANGES_REQUESTED", author: { login: "hubot" } },
            { state: "DISMISSED", author: null },
          ],
        },
        reviewThreads: {
          totalCount: 101,
          nodes: [{ isResolved: false }, { isResolved: true }],
        },
        baseRef: {
          refUpdateRule: {
            requiredApprovingReviewCount: 1,
            requiredStatusCheckContexts: ["test", null],
            requiresConversationResolution: true,
            requiresCodeOwnerReviews: false,
          },
        },
      },
      rules: [
        { type: "deletion" },
        {
          type: "pull_request",
          parameters: {
            required_approving_review_count: 2,
            require_code_owner_review: true,
            required_review_thread_resolution: false,
          },
        },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "lint" }, { context: "test" }],
            strict_required_status_checks_policy: true,
          },
        },
        { type: "code_scanning" },
      ],
      behind: { behind_by: 3 },
    });
    expect(await read()).toEqual({
      reviewDecision: "REVIEW_REQUIRED",
      reviews: { approvals: 1, changesRequestedBy: ["hubot"] },
      conversations: { unresolved: 1, more: true },
      behindBy: 3,
      required: {
        approvals: 2,
        codeOwner: true,
        conversations: true,
        checks: ["lint", "test"],
        upToDate: true,
        others: ["code_scanning"],
      },
    });
  });

  test("what GitHub does not show is null: more reviews than a page, a hidden field, the strictness of a protection", async () => {
    const hidden = readsWith({
      pullRequest: {
        ...plain,
        latestOpinionatedReviews: { totalCount: 101, nodes: [] },
        reviewThreads: null,
        baseRef: null,
      },
      errors: [{ type: "FORBIDDEN" }],
      behind: status(404),
    });
    expect(await hidden.read()).toMatchObject({
      reviews: null,
      conversations: null,
      behindBy: null,
      required: { upToDate: null },
    });
  });

  test("a repository without rulesets has none; any other failure is the read's own", async () => {
    for (const code of [403, 404]) {
      const { read } = readsWith({ pullRequest: plain, rules: status(code) });
      expect((await read()).required.approvals).toBe(0);
    }
    const limited = (headers: Record<string, string>) =>
      Object.assign(status(403), { response: { headers } });
    for (const routes of [
      { pullRequest: plain, rules: limited({ "retry-after": "30" }) },
      { pullRequest: plain, rules: limited({ "x-ratelimit-remaining": "0" }) },
      { pullRequest: plain, rules: status(502) },
      { pullRequest: null, errors: [{ type: "NOT_FOUND" }] },
    ]) {
      expect(
        await readsWith(routes)
          .read()
          .catch((error) => error),
      ).toBeInstanceOf(GitHubCallError);
    }
  });
});
