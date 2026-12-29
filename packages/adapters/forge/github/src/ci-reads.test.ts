import { describe, expect, test } from "bun:test";
import type { Octokit } from "@octokit/core";
import { GitHubCallError } from "@werft-ai/platform";
import { ciReadsOf, logAddressRefusal } from "./ci-reads.ts";

const API = "https://api.github.com";
const authorization = `token ${crypto.randomUUID()}`;
const LOG_AT = "https://results-receiver.example.net/logs/4?sig=abc";

type Sent = { url: string; init: RequestInit };

/** The reads over a `send` the test answers, and octokits it answers too. */
function readsWith(
  answer: (url: string, init: RequestInit) => Response | Promise<Response>,
  routes: Record<string, unknown> = {},
) {
  const sent: Sent[] = [];
  const asked: { route: string; parameters: Record<string, unknown> }[] = [];
  const octokit = {
    async request(route: string, parameters: Record<string, unknown>) {
      asked.push({ route, parameters });
      if (!(route in routes)) throw new Error(`no answer for ${route}`);
      const data = routes[route];
      if (data instanceof Error) throw data;
      return { data };
    },
  } as unknown as Octokit;
  const reads = ciReadsOf({
    client: octokit,
    once: octokit,
    quiet: (_what, send) => send(),
    failed: (what, error) =>
      new GitHubCallError(
        what,
        (error as { status?: number | null }).status ?? null,
        null,
      ),
    send: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return answer(url, init);
    }) as typeof fetch,
    apiBase: API,
    target: { owner: "acme", repo: "web" },
    headers: { authorization },
    timeoutMs: 15_000,
  });
  return { reads, sent, asked };
}

const handedOn = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });
const text = async (stream: ReadableStream<Uint8Array>) =>
  new Response(stream).text();

describe("logAddressRefusal", () => {
  test("https to a host by name on its own port is fetched", () => {
    for (const location of [
      LOG_AT,
      "https://productionresultssa1.blob.core.windows.net/a/b?sv=1",
      "https://pipelines.actions.githubusercontent.com:443/x",
    ]) {
      expect(logAddressRefusal(location)).toBeNull();
    }
  });

  test("http, an IP literal, a user in the address, another port, and no address are refused", () => {
    expect(
      [
        "http://results-receiver.example.net/logs/4",
        "https://127.0.0.1/logs/4",
        "https://10.0.0.7/logs/4",
        "https://2130706433/logs/4",
        "https://0x7f.1/logs/4",
        "https://[::1]/logs/4",
        "https://[fd00::7]/logs/4",
        "https://user@results-receiver.example.net/logs/4",
        "https://user:pass@results-receiver.example.net/logs/4",
        "https://results-receiver.example.net:8443/logs/4",
        "https://results-receiver.example.net:80/logs/4",
        "file:///etc/hosts",
        "/relative/logs/4",
        "",
      ].map(logAddressRefusal),
    ).toEqual([
      "not_https",
      "ip_literal",
      "ip_literal",
      "ip_literal",
      "ip_literal",
      "ip_literal",
      "ip_literal",
      "userinfo",
      "userinfo",
      "port",
      "port",
      "not_https",
      "not_a_url",
      "not_a_url",
    ]);
  });
});

describe("readJobLog", () => {
  test("asks GitHub with the token, follows its one hand-on with no credential, and returns the log as it streams", async () => {
    const { reads, sent } = readsWith((url) =>
      url.startsWith(API) ? handedOn(LOG_AT) : new Response("one\ntwo\n"),
    );
    const log = await reads.readJobLog(4, new AbortController().signal);
    expect(await text(log)).toBe("one\ntwo\n");
    expect(sent.map(({ url }) => url)).toEqual([
      `${API}/repos/acme/web/actions/jobs/4/logs`,
      LOG_AT,
    ]);
    const [first, second] = sent;
    expect(new Headers(first?.init.headers).get("authorization")).toBe(
      authorization,
    );
    expect(first?.init.redirect).toBe("manual");
    // The address carries its own grant: the token never goes there.
    expect(new Headers(second?.init.headers).get("authorization")).toBeNull();
    expect(JSON.stringify(second?.init.headers)).not.toContain(authorization);
    // A second hand-on is not followed.
    expect(second?.init.redirect).toBe("error");
  });

  test("an address that is refused is not fetched: http, an IP literal, a user in it, another port", async () => {
    for (const location of [
      "http://results-receiver.example.net/logs/4",
      "https://169.254.169.254/latest",
      "https://user@results-receiver.example.net/logs/4",
      "https://results-receiver.example.net:8443/logs/4",
    ]) {
      const { reads, sent } = readsWith(() => handedOn(location));
      const error = await reads
        .readJobLog(4, new AbortController().signal)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitHubCallError);
      expect(sent).toHaveLength(1);
    }
  });

  test("a second hand-on fails the read, as fetch refuses to follow it", async () => {
    const { reads, sent } = readsWith((url, init) => {
      if (url.startsWith(API)) return handedOn(LOG_AT);
      // What fetch does with redirect "error" when the host hands on again.
      if (init.redirect === "error") throw new TypeError("redirect");
      return handedOn("https://elsewhere.example.net/x");
    });
    const error = await reads
      .readJobLog(4, new AbortController().signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubCallError);
    expect(sent).toHaveLength(2);
  });

  test("GitHub's refusal keeps its status: a 404, and a 429 GitHub names a wait for", async () => {
    for (const status of [404, 410, 429]) {
      const { reads } = readsWith(
        () => new Response("{}", { status, headers: { "retry-after": "30" } }),
      );
      const error = (await reads
        .readJobLog(4, new AbortController().signal)
        .catch((caught: unknown) => caught)) as GitHubCallError;
      expect(error).toBeInstanceOf(GitHubCallError);
      expect(error.status).toBe(status);
    }
  });

  test("the log host's refusal fails the read", async () => {
    const { reads } = readsWith((url) =>
      url.startsWith(API)
        ? handedOn(LOG_AT)
        : new Response("gone", { status: 403 }),
    );
    const error = (await reads
      .readJobLog(4, new AbortController().signal)
      .catch((caught: unknown) => caught)) as GitHubCallError;
    expect(error.status).toBe(403);
  });

  test("the caller's signal goes with both requests", async () => {
    const stop = new AbortController();
    const { reads, sent } = readsWith((url) =>
      url.startsWith(API) ? handedOn(LOG_AT) : new Response("x"),
    );
    await reads.readJobLog(4, stop.signal);
    stop.abort();
    for (const { init } of sent) expect(init.signal?.aborted).toBe(true);
  });
});

describe("a pull request's files and a run's jobs", () => {
  test("files are read a page at a time, with their old name and patch, or null where GitHub gives none", async () => {
    const { reads, asked } = readsWith(() => new Response(null), {
      "GET /repos/{owner}/{repo}/pulls/{pull_number}/files": [
        {
          filename: "src/b.ts",
          previous_filename: "src/a.ts",
          status: "renamed",
          additions: 2,
          deletions: 1,
          patch: "@@ -1 +1 @@",
        },
        { filename: "logo.png", status: "added", additions: 0, deletions: 0 },
      ],
    });
    expect(await reads.listPullRequestFiles(7, 2)).toEqual({
      files: [
        {
          filename: "src/b.ts",
          previousFilename: "src/a.ts",
          status: "renamed",
          additions: 2,
          deletions: 1,
          patch: "@@ -1 +1 @@",
        },
        {
          filename: "logo.png",
          previousFilename: null,
          status: "added",
          additions: 0,
          deletions: 0,
          patch: null,
        },
      ],
    });
    expect(asked[0]?.parameters).toMatchObject({
      owner: "acme",
      repo: "web",
      pull_number: 7,
      per_page: 100,
      page: 2,
    });
  });

  test("a run's jobs are its latest attempt's, with how many it has", async () => {
    const { reads, asked } = readsWith(() => new Response(null), {
      "GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs": {
        total_count: 1,
        jobs: [
          {
            id: 4,
            run_id: 9,
            name: "unit",
            status: "completed",
            conclusion: "failure",
          },
        ],
      },
    });
    expect(await reads.listWorkflowRunJobs(9, 1)).toEqual({
      jobs: [
        {
          id: 4,
          runId: 9,
          name: "unit",
          status: "completed",
          conclusion: "failure",
        },
      ],
      total: 1,
    });
    expect(asked[0]?.parameters).toMatchObject({
      run_id: 9,
      filter: "latest",
      per_page: 100,
      page: 1,
    });
  });

  test("a failure of either is the read's GitHubCallError", async () => {
    const { reads } = readsWith(() => new Response(null), {
      "GET /repos/{owner}/{repo}/pulls/{pull_number}/files": Object.assign(
        new Error("rate"),
        { status: 429 },
      ),
      "GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs": Object.assign(
        new Error("missing"),
        { status: 404 },
      ),
    });
    const files = (await reads
      .listPullRequestFiles(7, 1)
      .catch((caught: unknown) => caught)) as GitHubCallError;
    expect(files.status).toBe(429);
    const jobs = (await reads
      .listWorkflowRunJobs(9, 1)
      .catch((caught: unknown) => caught)) as GitHubCallError;
    expect(jobs.status).toBe(404);
  });
});

describe("a pull request's reviews and their authors' permission", () => {
  const REVIEWS = "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews";
  const PERMISSION =
    "GET /repos/{owner}/{repo}/collaborators/{username}/permission";
  const review = (id: number, rest: object = {}) => ({
    id,
    user: { login: "mina", type: "User" },
    state: "APPROVED",
    body: "Ship it.",
    submitted_at: "2026-12-20T10:00:00Z",
    ...rest,
  });

  test("a review comes without its text, one still being written is left out, and a bot or a gone account is told apart", async () => {
    const { reads, asked } = readsWith(() => new Response(null), {
      [REVIEWS]: [
        review(1),
        review(2, { submitted_at: undefined, state: "PENDING" }),
        review(3, { user: { login: "acme[bot]", type: "Bot" } }),
        review(4, { user: null, body: " \n" }),
      ],
    });
    const submittedAt = new Date("2026-12-20T10:00:00Z");
    const state = "APPROVED";
    expect(await reads.listPullRequestReviews(7, 2)).toEqual({
      reviews: [
        {
          id: 1,
          author: { login: "mina", isBot: false },
          state,
          submittedAt,
          hasBody: true,
        },
        {
          id: 3,
          author: { login: "acme[bot]", isBot: true },
          state,
          submittedAt,
          hasBody: true,
        },
        { id: 4, author: null, state, submittedAt, hasBody: false },
      ],
      more: false,
    });
    expect(asked[0]?.parameters).toMatchObject({
      owner: "acme",
      repo: "web",
      pull_number: 7,
      per_page: 100,
      page: 2,
    });
  });

  test("whether a review comments on any line is one small read of that review", async () => {
    const COMMENTS =
      "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/comments";
    for (const found of [[], [{ id: 31 }]]) {
      const { reads, asked } = readsWith(() => new Response(null), {
        [COMMENTS]: found,
      });
      expect(await reads.reviewHasComments(7, 5)).toBe(found.length > 0);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.parameters).toMatchObject({
        pull_number: 7,
        review_id: 5,
        per_page: 1,
      });
    }
  });

  test("a full page says there may be more, whatever was left out of it", async () => {
    const { reads } = readsWith(() => new Response(null), {
      [REVIEWS]: Array.from({ length: 100 }, (_, id) =>
        review(id, { submitted_at: undefined }),
      ),
    });
    expect(await reads.listPullRequestReviews(7, 1)).toEqual({
      reviews: [],
      more: true,
    });
  });

  test("a permission is GitHub's word for it, and none for a word not known", async () => {
    for (const [permission, expected] of [
      ["admin", "admin"],
      ["write", "write"],
      ["read", "read"],
      ["none", "none"],
      ["owner", "none"],
    ] as const) {
      const { reads, asked } = readsWith(() => new Response(null), {
        [PERMISSION]: { permission },
      });
      expect(await reads.getRepositoryPermission("mina")).toBe(expected);
      expect(asked[0]?.parameters).toMatchObject({
        owner: "acme",
        repo: "web",
        username: "mina",
      });
    }
  });

  test("an account GitHub does not know has none; any other failure is the read's", async () => {
    const failing = (status: number) =>
      readsWith(() => new Response(null), {
        [PERMISSION]: Object.assign(new Error("no"), { status }),
      }).reads;
    expect(await failing(404).getRepositoryPermission("gone")).toBe("none");
    const refused = (await failing(403)
      .getRepositoryPermission("mina")
      .catch((caught: unknown) => caught)) as GitHubCallError;
    expect(refused.status).toBe(403);
  });
});
