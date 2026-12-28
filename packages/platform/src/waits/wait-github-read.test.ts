import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { SessionId } from "@werft-ai/contracts";
import type { SharedToolsRefusal } from "../access-control/index.ts";
import { ForgeCredentialError } from "../action/ports/forge.ts";
import type {
  GitHubCiRun,
  GitHubPullRequestReview,
  GitHubRepositoryPermission,
} from "../action/ports/github-api.ts";
import {
  GitHubCallError,
  type GitHubConversationRead,
  GitHubGateError,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import {
  createWaitGitHubReader,
  type PullRequestWaitKind,
} from "./wait-github-read.ts";
import { ciFailureShape } from "./wait-rules.ts";

const NOW = new Date("2026-12-20T12:00:00Z");
const MINUTE = 60_000;
const sha = () => randomBytes(20).toString("hex");

const run = (
  name: string,
  status = "completed",
  conclusion: string | null = "success",
): GitHubCiRun => ({ name, status, conclusion, html_url: null });

const review = (
  id: number,
  author: GitHubPullRequestReview["author"],
  submittedAt = NOW,
  hasBody = true,
): GitHubPullRequestReview => ({
  id,
  author,
  state: "APPROVED",
  submittedAt,
  hasBody,
});
const person = (login: string) => ({ login, isBot: false });

/** A pull request as GitHub holds it, a share, and what was asked of both. */
function world() {
  const state = {
    headSha: sha(),
    pull: {
      state: "open" as "open" | "closed",
      mergedAt: null as string | null,
    },
    /** By commit: a read of any other commit finds nothing. */
    ci: new Map<
      string,
      {
        checkRuns: GitHubCiRun[];
        workflowRuns?: GitHubCiRun[];
        truncated?: boolean;
      }
    >(),
    reviewPages: [[]] as GitHubPullRequestReview[][],
    /** The reviews that comment on a line. */
    commented: [] as number[],
    permissions: {} as Record<string, GitHubRepositoryPermission>,
    /** Whether some workflow of the repository is on. */
    activeWorkflow: true,
    share: 1000,
    fail: null as Error | null,
    refuse: null as Error | null,
    toolsRefused: null as SharedToolsRefusal | null,
  };
  const works: GitHubWork[] = [];
  const agentReads: GitHubConversationRead[] = [];
  const spent: [string, number][] = [];
  const noted: unknown[] = [];
  const asked: string[] = [];
  const called = (what: string) => {
    asked.push(what);
    if (state.fail !== null) throw state.fail;
  };
  const api = {
    getPullRequest: async () => {
      called("pull");
      return {
        pullRequest: { head: "fix", headSha: state.headSha, ...state.pull },
      };
    },
    getCommitCi: async (commit: string) => {
      called("ci");
      const ci = state.ci.get(commit);
      return {
        checkRuns: ci?.checkRuns ?? [],
        workflowRuns: (ci?.workflowRuns ?? []).map((one) => ({
          ...one,
          id: 1,
        })),
        truncated: ci?.truncated ?? false,
      };
    },
    listPullRequestReviews: async (_number: number, page: number) => {
      called(`reviews ${page}`);
      return {
        reviews: state.reviewPages[page - 1] ?? [],
        more: page < state.reviewPages.length,
      };
    },
    reviewHasComments: async (_number: number, reviewId: number) => {
      called(`comments ${reviewId}`);
      return state.commented.includes(reviewId);
    },
    getRepositoryPermission: async (login: string) => {
      called(`permission ${login}`);
      return state.permissions[login] ?? "none";
    },
    hasActiveWorkflow: async () => {
      called("workflows");
      return state.activeWorkflow;
    },
  };
  const reader = createWaitGitHubReader({
    gate: {
      grant: async (work: GitHubWork) => {
        works.push(work);
        if (state.refuse !== null) throw state.refuse;
        return {
          api,
          unit: async () => "unit-1",
          context: { repositoryId: work.repositoryName ? "api" : "web" },
        } as never;
      },
      conversationRead: async (read) => {
        agentReads.push(read);
        if (state.refuse !== null) throw state.refuse;
        return { api, unit: async () => "unit-1" } as never;
      },
    },
    quota: {
      spend: async (unit, requests) => {
        if (state.share < requests) return false;
        state.share -= requests;
        spent.push([unit, requests]);
        return true;
      },
      noteRateLimit: async (...note) => {
        noted.push(note);
      },
    },
    tools: async () =>
      state.toolsRefused === null
        ? { refused: null, shared: false }
        : { refused: state.toolsRefused },
    now: () => NOW,
  });
  const target = (kind: PullRequestWaitKind) => ({
    sessionId: randomUUID() as SessionId,
    repositoryId: "web",
    pullRequestNumber: 7,
    kind,
  });
  /** A wait on the checks of one commit, as they are armed now. */
  const onCommit = (commitSha = state.headSha) => ({
    sessionId: randomUUID() as SessionId,
    repositoryId: "web",
    commitSha,
    kind: "pr_checks" as const,
  });
  const seen = { works, agentReads, spent, noted, asked };
  return { state, reader, target, onCommit, ...seen };
}

describe("a wait on a commit's checks", () => {
  test("is over when that commit's are, never by those of the commit before it", async () => {
    const { state, reader, onCommit, asked, works } = world();
    const before = state.headSha;
    state.ci.set(before, { checkRuns: [run("lint")] });
    // Pushed just now: GitHub still answers the pull request's old head.
    const commit = sha();
    const waited = onCommit(commit);
    expect(await reader.read(waited, {})).toEqual({
      kind: "not_yet",
      againInMs: MINUTE,
      baseline: {},
      ignored: [],
      noneYet: true,
    });
    state.ci.set(commit, { checkRuns: [run("lint", "in_progress", null)] });
    expect(await reader.read(waited, {})).toEqual({
      kind: "not_yet",
      againInMs: MINUTE,
      baseline: {},
      ignored: [],
    });
    state.ci.set(commit, { checkRuns: [run("lint", "completed", "failure")] });
    expect(await reader.read(waited, {})).toMatchObject({
      kind: "happened",
      seen: { kind: "pr_checks", headSha: commit },
      facts: { head_sha: commit, failed: ["lint"] },
    });
    // No pull request is read for it: there may be none.
    expect(asked).toEqual(["ci", "ci", "ci"]);
    expect(works.map(({ purpose }) => purpose)).toEqual(
      Array(3).fill("actions_read"),
    );
  });
});

describe("a wait on a pull request's checks, armed before checks were waited for by commit", () => {
  test("no check yet, one still running, and a list GitHub cut are not the end", async () => {
    const { state, reader, target } = world();
    for (const ci of [
      { checkRuns: [] },
      { checkRuns: [run("lint"), run("unit", "in_progress", null)] },
      { checkRuns: [run("lint")], workflowRuns: [run("CI", "queued", null)] },
      { checkRuns: [run("lint")], truncated: true },
    ]) {
      state.ci.set(state.headSha, ci);
      expect(await reader.read(target("pr_checks"), {})).toEqual({
        kind: "not_yet",
        againInMs: MINUTE,
        baseline: {},
        ignored: [],
        ...(ci.checkRuns.length === 0 ? { noneYet: true } : {}),
      });
    }
  });

  test("every check passed, a skipped and a neutral one among them", async () => {
    const { state, reader, target } = world();
    state.ci.set(state.headSha, {
      checkRuns: [
        run("lint"),
        run("e2e", "completed", "skipped"),
        run("size", "completed", "neutral"),
      ],
      workflowRuns: [run("CI")],
    });
    expect(await reader.read(target("pr_checks"), {})).toEqual({
      kind: "happened",
      seen: { kind: "pr_checks", headSha: state.headSha },
      facts: {
        pull_request_number: 7,
        head_sha: state.headSha,
        failed_count: 0,
        failed: [],
      },
      baseline: {},
      ignored: [],
    });
  });

  test("the failed checks are named, and their shape is of the names alone", async () => {
    const { state, reader, target } = world();
    state.ci.set(state.headSha, {
      checkRuns: [
        run("unit", "completed", "failure"),
        run("lint", "completed", "timed_out"),
        run("build"),
      ],
      workflowRuns: [run("CI", "completed", "failure")],
    });
    expect(await reader.read(target("pr_checks"), {})).toMatchObject({
      kind: "happened",
      facts: {
        failed_count: 2,
        failed: ["unit", "lint"],
        failure_shape: ciFailureShape(["lint", "unit"]),
      },
    });
  });

  test("a workflow run that failed with no failed check is named itself", async () => {
    const { state, reader, target } = world();
    state.ci.set(state.headSha, {
      checkRuns: [run("lint")],
      workflowRuns: [run("CI", "completed", "startup_failure")],
    });
    expect(await reader.read(target("pr_checks"), {})).toMatchObject({
      facts: { failed: ["CI"] },
    });
  });

  test("a new commit's checks are read, not the ones that passed before it", async () => {
    const { state, reader, target } = world();
    state.ci.set(state.headSha, { checkRuns: [run("lint")] });
    state.headSha = sha();
    expect(await reader.read(target("pr_checks"), {})).toMatchObject({
      kind: "not_yet",
    });
  });

  test("many long names leave the facts well under what a row may take, and the count and shape whole", async () => {
    const { state, reader, target } = world();
    const names = Array.from(
      { length: 90 },
      (_, n) => `${n} ${"검".repeat(300)}`,
    );
    state.ci.set(state.headSha, {
      checkRuns: names.map((name) => run(name, "completed", "failure")),
    });
    const reading = await reader.read(target("pr_checks"), {});
    if (reading.kind !== "happened") throw new Error(reading.kind);
    expect(reading.facts).toMatchObject({
      failed_count: 90,
      failure_shape: ciFailureShape(names),
    });
    expect(Buffer.byteLength(JSON.stringify(reading.facts))).toBeLessThan(8192);
  });

  test.each([
    ["an emoji where the name is cut", `${"n".repeat(119)}🚀 e2e`],
    ["half an emoji", "e2e \ud83d"],
    ["a NUL", "e2e\0"],
    ["characters that escape long", "\u0001".repeat(300)],
    ["emoji alone", "🚀".repeat(300)],
  ])("names with %s are ones PostgreSQL takes", async (_, name) => {
    const { state, reader, target } = world();
    state.ci.set(state.headSha, {
      checkRuns: Array.from({ length: 30 }, () =>
        run(name, "completed", "failure"),
      ),
    });
    const reading = await reader.read(target("pr_checks"), {});
    if (reading.kind !== "happened") throw new Error(reading.kind);
    const failed = reading.facts.failed as string[];
    expect(failed.length).toBeGreaterThan(5);
    expect(failed.length).toBeLessThanOrEqual(20);
    for (const kept of failed) {
      expect(Buffer.from(kept).toString()).toBe(kept);
      expect(kept).not.toContain("\0");
      expect([...kept].length).toBeLessThanOrEqual(120);
    }
    expect(Buffer.byteLength(JSON.stringify(reading.facts))).toBeLessThan(7000);
  });

  test("a name cut at an emoji keeps it whole", async () => {
    const { state, reader, target } = world();
    const kept = `${"n".repeat(119)}🚀`;
    state.ci.set(state.headSha, {
      checkRuns: [run(`${kept} e2e`, "completed", "failure")],
    });
    expect(await reader.read(target("pr_checks"), {})).toMatchObject({
      facts: { failed: [kept] },
    });
  });
});

describe("a wait on a pull request's merge", () => {
  test("an open one is not the end; a merged one and one closed unmerged are, told apart", async () => {
    const { state, reader, target } = world();
    expect(await reader.read(target("pr_merged"), {})).toMatchObject({
      kind: "not_yet",
      againInMs: 5 * MINUTE,
    });
    state.pull = { state: "closed", mergedAt: NOW.toISOString() };
    expect(await reader.read(target("pr_merged"), {})).toMatchObject({
      kind: "happened",
      seen: { kind: "pr_merged", pullRequestNumber: 7 },
      facts: { merged: true },
    });
    state.pull = { state: "closed", mergedAt: null };
    expect(await reader.read(target("pr_merged"), {})).toMatchObject({
      kind: "happened",
      facts: { merged: false },
    });
  });
});

describe("a wait on a pull request's review", () => {
  test("only a person who may write to the repository is waited for", async () => {
    for (const permission of ["admin", "write"] as const) {
      const { state, reader, target } = world();
      state.permissions = { mina: permission };
      state.reviewPages = [[review(5, person("mina"))]];
      expect(await reader.read(target("pr_review"), {})).toEqual({
        kind: "happened",
        seen: { kind: "pr_review", reviewId: "5" },
        facts: {
          pull_request_number: 7,
          review_id: 5,
          review_state: "APPROVED",
          author: "mina",
          submitted_at: NOW.getTime(),
        },
        baseline: {},
        ignored: [],
      });
    }
  });

  test("a stranger's and a reader's review wake no one, are said why, and are not looked at again", async () => {
    const { state, reader, target, asked } = world();
    state.permissions = { reader: "read" };
    state.reviewPages = [
      [review(5, person("stranger")), review(6, person("reader"))],
    ];
    const reading = await reader.read(target("pr_review"), {});
    expect(reading).toMatchObject({
      kind: "not_yet",
      againInMs: 5 * MINUTE,
      baseline: { submitted_at: NOW.getTime(), review_id: 6 },
      ignored: [
        { reviewId: "5", reason: "not_repository_writer" },
        { reviewId: "6", reason: "not_repository_writer" },
      ],
    });
    if (reading.kind !== "not_yet") throw new Error(reading.kind);
    asked.length = 0;
    expect(await reader.read(target("pr_review"), reading.baseline)).toEqual({
      ...reading,
      ignored: [],
    });
    expect(asked).toEqual(["reviews 1"]);
  });

  test("a bot's review never counts, whatever it may write, nor a gone account's", async () => {
    const { state, reader, target, asked } = world();
    state.permissions = { "acme[bot]": "admin" };
    state.reviewPages = [
      [review(5, { login: "acme[bot]", isBot: true }), review(6, null)],
    ];
    expect(await reader.read(target("pr_review"), {})).toMatchObject({
      kind: "not_yet",
      ignored: [
        { reviewId: "5", reason: "not_a_person" },
        { reviewId: "6", reason: "not_a_person" },
      ],
    });
    expect(asked).toEqual(["reviews 1"]);
  });

  test("a review is new by when it was submitted, though it was started before the last one seen", async () => {
    const { state, reader, target } = world();
    state.permissions = { mina: "write" };
    const baseline = { submitted_at: NOW.getTime(), review_id: 6 };
    state.reviewPages = [
      [
        review(3, person("mina"), new Date(NOW.getTime() - 1000)),
        review(6, person("mina")),
      ],
    ];
    expect(await reader.read(target("pr_review"), baseline)).toMatchObject({
      kind: "not_yet",
      baseline,
      ignored: [],
    });
    state.reviewPages[0]?.unshift(
      review(4, person("mina"), new Date(NOW.getTime() + 1000)),
    );
    expect(await reader.read(target("pr_review"), baseline)).toMatchObject({
      kind: "happened",
      seen: { reviewId: "4" },
    });
  });

  test("the first review that counts is taken on whatever page it is, and the next one is left for the next read", async () => {
    const { state, reader, target } = world();
    state.permissions = { mina: "write" };
    state.reviewPages = [
      [review(5, person("stranger"))],
      [review(6, person("mina")), review(7, person("mina"))],
    ];
    const first = await reader.read(target("pr_review"), {});
    expect(first).toMatchObject({
      seen: { reviewId: "6" },
      ignored: [{ reviewId: "5" }],
    });
    if (first.kind !== "happened") throw new Error(first.kind);
    // Read again with no turn armed since: the same review, not lost.
    expect(
      await reader.read(target("pr_review"), first.baseline),
    ).toMatchObject({ seen: { reviewId: "6" }, ignored: [] });
  });
});

describe("the reviews gone on with though no person asked", () => {
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

  test("one with a word to it or a comment on a line counts; a bare approval, a bot's and a reader's are passed", async () => {
    const { state, reader, target, asked } = world();
    state.permissions = { mina: "write", reader: "read" };
    state.reviewPages = [
      [
        review(5, person("mina"), at(0), false),
        review(6, { login: "acme[bot]", isBot: true }, at(1)),
        review(7, person("reader"), at(2)),
      ],
    ];
    const passed = await reader.read(target("pr_review"), {}, true);
    expect(passed).toMatchObject({
      kind: "not_yet",
      baseline: { submitted_at: at(2).getTime(), review_id: 7 },
      ignored: [
        { reviewId: "6", reason: "not_a_person" },
        { reviewId: "7", reason: "not_repository_writer" },
      ],
    });
    if (passed.kind !== "not_yet") throw new Error(passed.kind);

    state.commented = [8];
    state.reviewPages[0]?.push(review(8, person("mina"), at(3), false));
    asked.length = 0;
    expect(
      await reader.read(target("pr_review"), passed.baseline, true),
    ).toMatchObject({ kind: "happened", seen: { reviewId: "8" } });
    expect(asked).toEqual([
      "pull",
      "reviews 1",
      "permission mina",
      "comments 8",
    ]);

    state.reviewPages[0]?.push(review(9, person("mina"), at(4)));
    const next = { submitted_at: at(3).getTime(), review_id: 8 };
    expect(await reader.read(target("pr_review"), next, true)).toMatchObject({
      kind: "happened",
      seen: { reviewId: "9" },
    });
  });

  test("a bare approval is what a person who asked waits for", async () => {
    const { state, reader, target } = world();
    state.permissions = { mina: "write" };
    state.reviewPages = [[review(5, person("mina"), NOW, false)]];
    expect(await reader.read(target("pr_review"), {})).toMatchObject({
      kind: "happened",
      seen: { reviewId: "5" },
    });
  });

  test("once the pull request is merged or closed it is over, whatever review is left", async () => {
    for (const mergedAt of [NOW.toISOString(), null]) {
      const { state, reader, target, asked } = world();
      state.permissions = { mina: "write" };
      state.reviewPages = [[review(5, person("mina"))]];
      state.pull = { state: "closed", mergedAt };
      expect(await reader.read(target("pr_review"), {}, true)).toEqual({
        kind: "over",
      });
      expect(asked).toEqual(["pull"]);
    }
  });
});

describe("what a read passes and spends", () => {
  test("each read asks the gate as the session's own, for its repository; CI by its own switch", async () => {
    const { reader, target, works } = world();
    const checks = target("pr_checks");
    await reader.read(checks, {});
    const asSession = {
      sessionId: checks.sessionId,
      repositoryId: "web",
      actor: null,
    };
    expect(works).toEqual([
      { ...asSession, purpose: "actions_read" },
      { ...asSession, purpose: "pull_request_read" },
    ]);
    works.length = 0;
    const merge = target("pr_merged");
    await reader.read(merge, {});
    expect(works).toEqual([
      {
        ...asSession,
        sessionId: merge.sessionId,
        purpose: "pull_request_read",
      },
    ]);
  });

  test("every request is spent before it is sent, and one the share has no room for is sent later, not refused", async () => {
    for (const [kind, needs, sent] of [
      ["pr_checks", 3, ["pull"]],
      ["pr_merged", 1, []],
      ["pr_review", 2, ["reviews 1"]],
    ] as const) {
      const { state, reader, target, spent, asked } = world();
      state.reviewPages = [[review(5, person("mina"))]];
      state.share = needs - 1;
      expect(await reader.read(target(kind), {})).toEqual({
        kind: "unread",
        againInMs: 5 * MINUTE,
      });
      expect(asked).toEqual([...sent]);
      spent.length = 0;
      state.share = needs;
      expect((await reader.read(target(kind), {})).kind).toBe("not_yet");
      expect(spent.reduce((sum, [, requests]) => sum + requests, 0)).toBe(
        needs,
      );
    }
  });

  test("a rate limit pauses the unit until GitHub's time, and the read comes back then", async () => {
    const { state, reader, target, noted } = world();
    const retryAt = new Date(NOW.getTime() + 20 * MINUTE);
    state.fail = new GitHubCallError(
      "pull request read",
      429,
      null,
      { limit: 5000, remaining: 0, reset: retryAt, retryAfterSeconds: null },
      retryAt,
    );
    expect(await reader.read(target("pr_merged"), {})).toEqual({
      kind: "unread",
      againInMs: 20 * MINUTE,
    });
    expect(noted).toEqual([["unit-1", { limit: 5000, pausedUntil: retryAt }]]);
  });

  test("GitHub failing or an App out of reach is read again in five minutes, a refusal by the agent's settings in an hour", async () => {
    const { state, reader, target, noted } = world();
    state.fail = new GitHubCallError("pull request read", 502, null);
    expect(await reader.read(target("pr_merged"), {})).toEqual({
      kind: "unread",
      againInMs: 5 * MINUTE,
    });
    expect(noted).toEqual([]);
    state.refuse = new ForgeCredentialError("no App");
    expect(await reader.read(target("pr_merged"), {})).toEqual({
      kind: "unread",
      againInMs: 5 * MINUTE,
    });
    state.refuse = new GitHubGateError("feature_off", null);
    expect(await reader.read(target("pr_merged"), {})).toEqual({
      kind: "unread",
      againInMs: 60 * MINUTE,
    });
  });
});

test("a session whose channel keeps connected tools off reads nothing from GitHub, and is read again once they are on", async () => {
  const { state, reader, target, works } = world();
  state.toolsRefused = "shared_tools_channel_off";
  expect(await reader.read(target("pr_merged"), {})).toEqual({
    kind: "unread",
    againInMs: 5 * MINUTE,
  });
  expect(works).toEqual([]);
  state.toolsRefused = null;
  expect((await reader.read(target("pr_merged"), {})).kind).toBe("not_yet");
});

describe("a wait armed in a conversation", () => {
  const agent = { workspaceId: randomUUID(), agentId: randomUUID() };
  const pull = { repositoryId: "web", pullRequestNumber: 7 };

  test("is read as the agent's own read-only access, never as a session's, with CI by its own switch", async () => {
    const { state, reader, works, agentReads, spent, asked } = world();
    state.ci.set(state.headSha, { checkRuns: [run("lint")] });
    expect(
      await reader.read({ ...agent, ...pull, kind: "pr_checks" }, {}),
    ).toMatchObject({ kind: "happened", facts: { failed_count: 0 } });
    expect(works).toEqual([]);
    expect(agentReads).toEqual([
      { ...agent, repositoryId: "web", kind: "ci_status" },
      { ...agent, repositoryId: "web", kind: "pull_request" },
    ]);
    // The check runs and the pull request, and nothing beside them.
    expect(asked).toEqual(["pull", "ci"]);
    expect(spent).toEqual([
      ["unit-1", 1],
      ["unit-1", 2],
    ]);
  });

  test("is read once to arm it, as the agent, and waits on where no check is seen", async () => {
    const { state, reader, works, agentReads, spent } = world();
    state.activeWorkflow = false;
    expect(
      await reader.readToArmAsAgent({ ...agent, ...pull, kind: "pr_checks" }),
    ).toMatchObject({ kind: "not_yet", noneYet: true });
    state.reviewPages = [[review(5, person("stranger"))]];
    expect(
      await reader.readToArmAsAgent({ ...agent, ...pull, kind: "pr_review" }),
    ).toMatchObject({
      kind: "not_yet",
      baseline: { submitted_at: NOW.getTime(), review_id: 5 },
    });
    expect(works).toEqual([]);
    expect(agentReads.map(({ kind }) => kind)).toEqual([
      "ci_status",
      "pull_request",
      "pull_request",
    ]);
    expect(spent).toEqual([]);
  });

  test("says of a review who and what verdict, and nothing they wrote", async () => {
    const { state, reader, asked } = world();
    const left = { ...review(5, person("mina")), body: "the secret plan" };
    state.reviewPages = [[left]];
    state.permissions.mina = "write";
    const read = await reader.read(
      { ...agent, ...pull, kind: "pr_review" },
      {},
    );
    expect(read).toMatchObject({
      kind: "happened",
      facts: { author: "mina", review_state: "APPROVED" },
    });
    expect(JSON.stringify(read)).not.toContain("the secret plan");
    expect(asked).toEqual(["reviews 1", "permission mina"]);
  });

  test("ends once the agent's own settings refuse the read, but not when GitHub gives no answer", async () => {
    const { state, reader } = world();
    const merge = { ...agent, ...pull, kind: "pr_merged" as const };
    state.refuse = new ForgeCredentialError("no App");
    expect(await reader.read(merge, {})).toMatchObject({ kind: "unread" });
    state.refuse = new GitHubGateError("feature_off", null);
    expect(await reader.read(merge, {})).toEqual({ kind: "refused" });
  });
});

describe("reading to arm a wait", () => {
  const COMMIT = sha();
  const arming = (kind: PullRequestWaitKind, repositoryName?: string) => ({
    sessionId: randomUUID() as SessionId,
    kind,
    repositoryName,
    ...(kind === "pr_checks"
      ? { commitSha: COMMIT }
      : { pullRequestNumber: 7 }),
  });

  test("a commit with no check is waited on only while some workflow could still make one", async () => {
    const { state, reader, asked } = world();
    expect(await reader.readToArm(arming("pr_checks"))).toMatchObject({
      answer: { kind: "not_yet", noneYet: true },
    });
    state.activeWorkflow = false;
    expect(await reader.readToArm(arming("pr_checks"))).toEqual({
      repositoryId: "web",
      answer: { kind: "no_ci" },
    });
    // A check of some other kind is CI, whatever the workflows are.
    state.ci.set(COMMIT, { checkRuns: [run("lint", "queued", null)] });
    asked.length = 0;
    expect(await reader.readToArm(arming("pr_checks"))).toMatchObject({
      answer: { kind: "not_yet" },
    });
    expect(asked).toEqual(["ci"]);
  });

  test("a review is waited for from the newest there is, whoever left it", async () => {
    const { state, reader, spent } = world();
    const earlier = new Date(NOW.getTime() - MINUTE);
    state.reviewPages = [
      // Two left at one time: the newer is the one numbered later.
      [review(6, person("stranger")), review(5, person("mina"))],
      [review(3, person("mina"), earlier)],
    ];
    expect(await reader.readToArm(arming("pr_review"))).toEqual({
      repositoryId: "web",
      answer: {
        kind: "not_yet",
        againInMs: 5 * MINUTE,
        baseline: { submitted_at: NOW.getTime(), review_id: 6 },
        ignored: [],
      },
    });
    expect(spent).toEqual([]);
  });

  test("a repository named goes to the gate by that name, and is read as the one the gate found", async () => {
    const { reader, works } = world();
    const asked = arming("pr_checks", "acme/api");
    expect(await reader.readToArm(asked)).toMatchObject({
      repositoryId: "api",
      answer: { kind: "not_yet" },
    });
    const { sessionId } = asked;
    expect(works).toEqual([
      {
        sessionId,
        repositoryName: "acme/api",
        purpose: "actions_read",
        actor: null,
      },
      { sessionId, repositoryId: "api", purpose: "actions_read", actor: null },
    ]);
  });

  test("a pull request with no review yet is waited for from nothing", async () => {
    const { reader } = world();
    expect(await reader.readToArm(arming("pr_review"))).toMatchObject({
      answer: { baseline: {} },
    });
  });

  test("checks already finished are answered as they are, and a refusal is the caller's to say", async () => {
    const { state, reader } = world();
    state.ci.set(COMMIT, { checkRuns: [run("lint")] });
    expect(await reader.readToArm(arming("pr_checks"))).toMatchObject({
      answer: { kind: "happened", facts: { failed_count: 0 } },
    });
    const refused = new GitHubGateError("feature_off", null);
    state.refuse = refused;
    await expect(reader.readToArm(arming("pr_checks"))).rejects.toBe(refused);
  });
});
