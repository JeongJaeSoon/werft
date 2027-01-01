import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { GitHubGateError, type GitHubMentionApi } from "@werft-ai/platform";
import { Glob } from "bun";
import { createGitHubConnection } from "./forge-github.ts";

/**
 * Every request of this package that is not a GET. A session's writes go
 * through `write`, which asks again just before the request is sent; the rest
 * are not a session's. A request missing here fails the test below: put a
 * session's write behind `write`, then add it.
 */
const REQUESTS = {
  "POST /repos/{owner}/{repo}/pulls": "createPullRequest",
  "PATCH /repos/{owner}/{repo}/pulls/{pull_number}": "updatePullRequest",
  "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async":
    "mergePullRequest",
  "POST /repos/{owner}/{repo}/issues/{issue_number}/comments": "upsertComment",
  "PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}": "upsertComment",
  "POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies":
    "replyToReviewComment",
  "POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches":
    "dispatchWorkflow",
  "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun": "rerunWorkflow",
  "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs":
    "rerunWorkflow",
  "POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews": "submitReview",
  "POST /repos/{owner}/{repo}/issues/{number}/reactions": "markSeen",
  "POST /repos/{owner}/{repo}/issues/comments/{id}/reactions": "markSeen",
  "POST /repos/{owner}/{repo}/pulls/comments/{id}/reactions": "markSeen",
  "POST /graphql": "a query: it changes nothing",
  "PATCH /app/hook/config": "the App's own setting, by an owner",
  "POST /app-manifests/{code}/conversions": "the App's making, by an owner",
} as const;

type Method = Exclude<keyof GitHubMentionApi, "maxBodyLength">;

/** Every method of a grant's API. One that writes says how it is called. */
const METHODS: Record<
  Method,
  "read" | ((api: GitHubMentionApi) => Promise<unknown>)[]
> = {
  getRepository: "read",
  getBranchHead: "read",
  getTagTarget: "read",
  hasBranch: "read",
  hasCommit: "read",
  history: "read",
  readTree: "read",
  readBlob: "read",
  findPullRequestForBranch: "read",
  pullRequestsOpenedFrom: "read",
  isAncestor: "read",
  getPullRequest: "read",
  getMergeConditions: "read",
  getDependabotAlerts: "read",
  itemState: "read",
  lastChangedItem: "read",
  listItemTimeline: "read",
  listItemEdits: "read",
  listPullRequestFileStatuses: "read",
  listPullRequestFiles: "read",
  listPullRequestReviews: "read",
  reviewHasComments: "read",
  listPullRequestComments: "read",
  unchangedReads: "read",
  getRepositoryPermission: "read",
  getWorkflowRun: "read",
  listWorkflowRunJobs: "read",
  readJobLog: "read",
  getCommitCi: "read",
  hasActiveWorkflow: "read",
  listWorkflowRuns: "read",
  checkedByActionsAlone: "read",
  listOpenPullRequestHeads: "read",
  listChangedWords: "read",
  readWords: "read",
  listNewestWords: "read",
  listReviewWords: "read",
  listCommitTitles: "read",
  parentsSince: "read",
  permissionOfAccount: "read",
  markSeen: [
    (api) => api.markSeen("item", { number: 7, id: 0 }),
    (api) => api.markSeen("comment", { number: 7, id: 5 }),
    (api) => api.markSeen("line", { number: 7, id: 5 }),
  ],
  createPullRequest: [
    (api) =>
      api.createPullRequest({
        head: "work",
        base: "main",
        title: "t",
        body: "b",
      }),
  ],
  updatePullRequest: [
    (api) => api.updatePullRequest(7, { title: "new" }),
    (api) => api.updatePullRequest(7, { state: "closed" }),
    (api) => api.updatePullRequest(7, {}, () => "new"),
  ],
  mergePullRequest: [
    (api) =>
      api.mergePullRequest({
        number: 7,
        sha: "a".repeat(40),
        method: "squash",
      }),
  ],
  upsertComment: [
    (api) => api.upsertComment(7, null, "text"),
    (api) => api.upsertComment(7, "<!-- first -->", "text"),
    (api) => api.upsertComment(7, "<!-- marked -->", "text"),
  ],
  replyToReviewComment: [(api) => api.replyToReviewComment(7, 5, "text")],
  dispatchWorkflow: [
    (api) =>
      api.dispatchWorkflow({
        workflow: "ci.yml",
        ref: "main",
        inputs: {},
        sendBefore: Number.MAX_SAFE_INTEGER,
      }),
  ],
  rerunWorkflow: [
    (api) => api.rerunWorkflow(5, false, Number.MAX_SAFE_INTEGER),
    (api) => api.rerunWorkflow(5, true, Number.MAX_SAFE_INTEGER),
  ],
  submitReview: [
    (api) =>
      api.submitReview({
        number: 7,
        commitId: "a".repeat(40),
        event: "COMMENT",
      }),
  ],
};

const WRITES = Object.entries(METHODS).flatMap(([method, calls]) =>
  calls === "read"
    ? []
    : calls.map((call, index) => [`${method} ${index + 1}`, call] as const),
);

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const APP_ID = 101;
const refused = new GitHubGateError("session_stopped", null);

const pull = {
  number: 7,
  html_url: "https://github.com/acme/app/pull/7",
  state: "open",
  title: "old",
  body: "old",
  head: { ref: "work", sha: "a".repeat(40) },
  base: { ref: "main" },
  merged_at: null,
  closed_at: null,
};

/** A grant's API over a GitHub that answers every request. */
function world(
  beforeWrite: () => Promise<void>,
  paced = false,
  /** What a write gets in place of its answer. */
  answerWrite?: () => Response,
) {
  const sent: string[] = [];
  const connection = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: APP_ID, installationId: 1, privateKey },
    retryAfterBaseMs: 1,
    paced,
    fetch: (async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      if (init.method !== "GET") {
        sent.push(`${init.method} ${pathname}`);
        if (answerWrite !== undefined) return answerWrite();
      }
      if (pathname.endsWith("/dispatches")) {
        return new Response(null, { status: 204 });
      }
      if (init.method === "GET" && pathname.endsWith("/comments")) {
        return Response.json([
          {
            id: 3,
            body: "text <!-- marked -->",
            performed_via_github_app: { id: APP_ID },
          },
        ]);
      }
      return Response.json(
        pathname.endsWith("/merge-async")
          ? { status: "merged", details: { sha: "b".repeat(40) } }
          : { id: 3, ...pull },
      );
    }) as unknown as typeof fetch,
  });
  const api = connection.mentionApi?.(
    beforeWrite,
    { owner: "acme", name: "app" },
    { username: "x-access-token", password: crypto.randomUUID() },
  );
  if (api === undefined) throw new Error("no such API");
  return { api, sent };
}

test("every request that is not a GET is one the table names, and the table names no other", async () => {
  const found = new Set<string>();
  for await (const file of new Glob("*.ts").scan(import.meta.dir)) {
    if (file.endsWith(".test.ts")) continue;
    const source = await Bun.file(join(import.meta.dir, file)).text();
    for (const [, request] of source.matchAll(
      /["'`]((?:POST|PUT|PATCH|DELETE) \/[^"'`]*)["'`]/g,
    )) {
      if (request !== undefined) found.add(request);
    }
    // Nor is one sent with a method of its own beside those.
    expect([file, source.match(/\bmethod: ["'`](?!GET)[A-Z]+["'`]/g)]).toEqual([
      file,
      null,
    ]);
  }
  expect([...found].sort()).toEqual(Object.keys(REQUESTS).sort());
});

test("the methods of a grant's API are those the table sorts into reads and writes", () => {
  const { api } = world(async () => {});
  const { maxBodyLength: _, ...methods } = api;
  expect(Object.keys(methods).sort()).toEqual(Object.keys(METHODS).sort());
  const writing = new Set<string>(Object.values(REQUESTS));
  expect(
    Object.entries(METHODS).flatMap(([method, how]) =>
      how === "read" ? [] : [method],
    ),
  ).toEqual(Object.keys(METHODS).filter((method) => writing.has(method)));
});

describe("just before a write is sent", () => {
  test.each(WRITES)("%s is asked about, then sent once", async (_, call) => {
    const at: number[] = [];
    const { api, sent } = world(async () => {
      at.push(sent.length);
    });
    await call(api);
    expect(at).toEqual([0]);
    expect(sent).toHaveLength(1);
  });

  test.each(WRITES)(
    "%s that is refused then is not sent, and its refusal is what the caller gets",
    async (_, call) => {
      let asked = 0;
      const { api, sent } = world(async () => {
        asked += 1;
        throw refused;
      });
      await expect(call(api)).rejects.toBe(refused);
      expect([asked, sent]).toEqual([1, []]);
    },
  );

  test.each([
    ["a 502", () => new Response(null, { status: 502 }), true],
    [
      "no answer",
      () => {
        throw new TypeError("connection reset");
      },
      true,
    ],
    [
      "a rate limit",
      () =>
        Response.json(
          { message: "You have exceeded a secondary rate limit" },
          { status: 429, headers: { "retry-after": "1" } },
        ),
      false,
    ],
  ])(
    "one refused at the retry after %s may have been done unless GitHub had answered",
    async (_, answerWrite, unanswered) => {
      let asked = 0;
      const { api, sent } = world(
        async () => {
          asked += 1;
          if (asked > 1) throw refused;
        },
        false,
        answerWrite,
      );
      const failed = await api
        .createPullRequest({ head: "work", base: "main", title: "t", body: "" })
        .catch((error: unknown) => error);
      expect([asked, sent.length]).toEqual([2, 1]);
      if (unanswered) expect(failed).toMatchObject({ unanswered: true });
      else expect(failed).toBe(refused);
    },
  );

  const badGateway = () => new Response(null, { status: 502 });
  const rateLimit = () =>
    Response.json(
      { message: "You have exceeded a secondary rate limit" },
      { status: 429, headers: { "retry-after": "1" } },
    );
  const invalid = () =>
    Response.json({ message: "Validation Failed" }, { status: 422 });

  test.each([
    ["refused at its next retry", [badGateway, rateLimit], 2],
    ["given no more tries", [badGateway, rateLimit, rateLimit, rateLimit], 9],
    ["then found invalid", [badGateway, invalid], 9],
  ] as const)(
    "one GitHub left without an answer may have been done, %s",
    async (_, answers, allowed) => {
      let asked = 0;
      let next = 0;
      const { api, sent } = world(
        async () => {
          asked += 1;
          if (asked > allowed) throw refused;
        },
        false,
        () => (answers[next++] ?? badGateway)(),
      );
      const failed = await api
        .updatePullRequest(7, { title: "new" })
        .catch((error: unknown) => error);
      expect(sent).toHaveLength(answers.length);
      expect(failed).toMatchObject({ unanswered: true });
    },
    20_000,
  );

  test("a write that waited behind another is asked about once its turn comes", async () => {
    let stopped = false;
    // Paced as in production: one write a second.
    const { api, sent } = world(async () => {
      if (stopped) throw refused;
    }, true);
    await api.upsertComment(7, null, "ahead");
    const waiting = api
      .upsertComment(7, null, "waiting")
      .catch((error: unknown) => error);
    stopped = true;
    expect(await waiting).toBe(refused);
    expect(sent).toHaveLength(1);
    // Lifted, a new write goes; the refused one is not sent after all.
    stopped = false;
    await api.upsertComment(7, null, "later");
    expect(sent).toHaveLength(2);
  }, 20_000);
});
