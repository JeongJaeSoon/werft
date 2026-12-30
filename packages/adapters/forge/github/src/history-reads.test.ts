import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { GitHubCallError } from "@werft-ai/platform";
import { createGitHubConnection } from "./forge-github.ts";

const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

/** The history reads over a GitHub that answers each request with `answer`. */
function historyWith(answer: (url: URL) => unknown) {
  const asked: string[] = [];
  const { history } = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
    paced: false,
    fetch: (async (input: string) => {
      const url = new URL(input);
      asked.push(
        `${url.pathname.slice("/repos/acme/app/".length)}${url.search}`,
      );
      const body = answer(url);
      return body instanceof Response ? body : Response.json(body);
    }) as unknown as typeof fetch,
  }).api(
    { owner: "acme", name: "app" },
    { username: "x-access-token", password: "none" },
  );
  return { history, asked };
}

describe("where a branch was days ago", () => {
  const before = "a".repeat(40);

  test("is what its first move in the shortest period that covers them left, by GitHub's own record", async () => {
    const { history, asked } = historyWith(() => [{ before }]);
    for (const days of [1, 7, 8, 90, 365]) {
      expect(await history.headBefore("main", days)).toEqual({
        commitSha: before,
      });
    }
    expect(asked).toEqual(
      ["day", "week", "month", "quarter", "year"].map(
        (period) =>
          `activity?ref=refs%2Fheads%2Fmain&time_period=${period}&direction=asc&per_page=1`,
      ),
    );
  });

  test("is where it is when it has not moved, and unsaid when it was made since or a year is not enough", async () => {
    expect(await historyWith(() => []).history.headBefore("main", 7)).toBe(
      "unmoved",
    );
    const made = historyWith(() => [{ before: "0".repeat(40) }]);
    expect(await made.history.headBefore("main", 7)).toBeNull();
    const { history, asked } = historyWith(() => []);
    expect(await history.headBefore("main", 366)).toBeNull();
    expect(asked).toEqual([]);
  });
});

test.each([
  [false, true],
  [true, false],
])(
  "the files under a commit are its blobs, links and submodules left out; cut short %s, they are whole: %s",
  async (truncated, whole) => {
    const { history, asked } = historyWith(() => ({
      truncated,
      tree: [
        { path: "go.mod", mode: "100644", type: "blob", sha: "s1", size: 3 },
        { path: "run.sh", mode: "100755", type: "blob", sha: "s2", size: 4 },
        { path: "apps", mode: "040000", type: "tree", sha: "s3" },
        { path: "yarn.lock", mode: "120000", type: "blob", sha: "s4", size: 5 },
        { path: "sub", mode: "160000", type: "commit", sha: "s5" },
      ],
    }));
    expect(await history.files("head")).toEqual({
      files: [
        { path: "go.mod", sha: "s1", size: 3 },
        { path: "run.sh", sha: "s2", size: 4 },
      ],
      whole,
    });
    expect(asked).toEqual(["git/trees/head?recursive=1"]);
  },
);

test("the commits between two are every page of them, and none when there are too many", async () => {
  const { history, asked } = historyWith((url) => {
    const page = Number(url.searchParams.get("page"));
    return {
      total_commits: 130,
      commits: Array.from({ length: page === 1 ? 100 : 30 }, (_, i) => ({
        sha: `${page}-${i}`,
      })),
    };
  });
  expect((await history.commitsBetween("a", "b", 130))?.size).toBe(130);
  expect(asked).toEqual([
    "compare/a...b?per_page=100&page=1",
    "compare/a...b?per_page=100&page=2",
  ]);
  expect(await history.commitsBetween("a", "b", 129)).toBeNull();
});

test("the commits that changed a file say whether people made them", async () => {
  const person = { type: "User" };
  const bot = { type: "Bot" };
  const { history, asked } = historyWith(() =>
    [
      { author: person, committer: person },
      { author: bot, committer: person },
      { author: person, committer: bot },
      { author: null, committer: person },
    ].map((who, i) => ({ sha: `c${i}`, commit: { message: "m" }, ...who })),
  );
  const commits = await history.commitsTouching("head", "a/go.mod");
  expect(commits.map(({ byPeople }) => byPeople)).toEqual([
    true,
    false,
    false,
    false,
  ]);
  expect(asked).toEqual(["commits?sha=head&path=a%2Fgo.mod&per_page=100"]);
});

test("a pull request's commits are every page of them, and none when GitHub may have left some out", async () => {
  const listing = (total: number) =>
    historyWith((url) => {
      const from = (Number(url.searchParams.get("page")) - 1) * 100;
      return Array.from({ length: Math.min(100, total - from) }, (_, i) => ({
        sha: `c${from + i}`,
        commit: { message: "m" },
        author: { type: "User" },
        committer: { type: "User" },
      }));
    });
  const { history, asked } = listing(130);
  const commits = await history.commitsOfPullRequest(3);
  expect(commits).toHaveLength(130);
  expect(commits?.at(-1)).toEqual({
    sha: "c129",
    message: "m",
    byPeople: true,
  });
  expect(asked).toEqual([
    "pulls/3/commits?per_page=100&page=1",
    "pulls/3/commits?per_page=100&page=2",
  ]);
  expect(await listing(250).history.commitsOfPullRequest(3)).toBeNull();
});

test("a commit's pull requests say where they came from and whether they merged", async () => {
  const { history } = historyWith(() => [
    {
      number: 1,
      merged_at: "2026-12-24T09:05:00Z",
      base: { ref: "main" },
      head: { ref: "topic", repo: { id: 7 } },
    },
    {
      number: 2,
      merged_at: null,
      base: { ref: "main" },
      head: { ref: "gone", repo: null },
    },
  ]);
  expect(await history.pullRequestsOfCommit("c")).toEqual([
    {
      number: 1,
      merged: true,
      base: "main",
      head: "topic",
      headRepositoryId: 7,
    },
    {
      number: 2,
      merged: false,
      base: "main",
      head: "gone",
      headRepositoryId: null,
    },
  ]);
});

test.each([
  [true, { merged: true, merged_by: { type: "User" }, auto_merge: null }],
  [false, { merged: true, merged_by: { type: "Bot" }, auto_merge: null }],
  [false, { merged: true, merged_by: null, auto_merge: null }],
  [false, { merged: true, merged_by: { type: "User" }, auto_merge: {} }],
  [false, { merged: false, merged_by: null, auto_merge: null }],
])("a person merged it themselves: %p for %j", async (byPerson, pull) => {
  const { history } = historyWith(() => pull);
  expect(await history.mergedByPerson(3)).toBe(byPerson);
});

test("an answer that is not one is a failed read", async () => {
  const { history } = historyWith(() => new Response("{}", { status: 404 }));
  await expect(history.files("head")).rejects.toBeInstanceOf(GitHubCallError);
});
