import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { GitHubCallError } from "@werft-ai/platform";
import { createGitHubConnection } from "./forge-github.ts";

const repo = { owner: "acme", name: "app" };
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

/** The API over a GitHub that answers each request with `answer`. */
function apiWith(answer: (url: URL, body: string) => Response) {
  const asked: string[] = [];
  const api = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
    paced: false,
    fetch: (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      asked.push(`${init.method} ${url.pathname}?${url.searchParams}`);
      return answer(url, String(init.body ?? ""));
    }) as unknown as typeof fetch,
  }).api(repo, { username: "x-access-token", password: "none" });
  return { api, asked };
}
const json = (body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { headers });

describe("a repository's cheap signs of change", () => {
  test("the item changed last is one request for one item of either list, in any state", async () => {
    const { api, asked } = apiWith((url) =>
      json(
        url.pathname.endsWith("/issues")
          ? [{ number: 7, updated_at: "2026-12-24T09:05:00Z" }]
          : [],
      ),
    );
    expect(await api.lastChangedItem("issues")).toEqual({
      number: 7,
      updatedAt: new Date("2026-12-24T09:05:00Z"),
    });
    expect(await api.lastChangedItem("pulls")).toBeNull();
    const query = "state=all&sort=updated&direction=desc&per_page=1";
    expect(asked).toEqual([
      `GET /repos/acme/app/issues?${query}`,
      `GET /repos/acme/app/pulls?${query}`,
    ]);
  });

  test("the latest runs are one request, with each run's state and how many there are", async () => {
    const created_at = "2026-12-24T09:05:00Z";
    const { api, asked } = apiWith(() =>
      json({
        total_count: 200,
        workflow_runs: [
          { id: 5, run_attempt: 2, status: "in_progress", created_at },
          { id: 4, status: "completed", conclusion: "success", created_at },
        ],
      }),
    );
    const createdAt = new Date(created_at);
    expect(await api.listWorkflowRuns()).toEqual({
      total: 200,
      runs: [
        {
          id: 5,
          attempt: 2,
          status: "in_progress",
          conclusion: null,
          createdAt,
        },
        {
          id: 4,
          attempt: 1,
          status: "completed",
          conclusion: "success",
          createdAt,
        },
      ],
    });
    expect(asked).toEqual(["GET /repos/acme/app/actions/runs?per_page=100"]);
  });

  test("a commit is checked by GitHub Actions alone when it made every check, and the answer holds them all", async () => {
    const check = (slug: string | null) => ({ app: slug && { slug } });
    const own = check("github-actions");
    for (const [total_count, check_runs, alone] of [
      [0, [], true],
      [2, [own, own], true],
      [2, [own, check("circleci")], false],
      [1, [check(null)], false],
      [3, [own, own], false],
    ] as const) {
      const { api, asked } = apiWith(() => json({ total_count, check_runs }));
      expect(await api.checkedByActionsAlone("heads/main")).toBe(alone);
      expect(asked).toEqual([
        "GET /repos/acme/app/commits/heads%2Fmain/check-runs?per_page=100",
      ]);
    }
  });

  test("the open pull requests' head commits are one request", async () => {
    const { api, asked } = apiWith(() =>
      json([{ head: { sha: "aaaa" } }, { head: { sha: "bbbb" } }]),
    );
    expect(await api.listOpenPullRequestHeads(11)).toEqual(["aaaa", "bbbb"]);
    expect(asked).toEqual(["GET /repos/acme/app/pulls?state=open&per_page=11"]);
    await api.listOpenPullRequestHeads(100, { base: "release/x", page: 2 });
    expect(asked[1]).toBe(
      "GET /repos/acme/app/pulls?state=open&per_page=100&base=release%2Fx&page=2",
    );
  });

  test("an answer that is not one is a failed read, asked once", async () => {
    type Api = ReturnType<typeof apiWith>["api"];
    for (const read of [
      (api: Api) => api.lastChangedItem("issues"),
      (api: Api) => api.listWorkflowRuns(),
      (api: Api) => api.checkedByActionsAlone("heads/main"),
      (api: Api) => api.listOpenPullRequestHeads(11),
      (api: Api) => api.listItemTimeline(7, 1),
      (api: Api) => api.listItemEdits(7, []),
    ]) {
      const { api, asked } = apiWith(() => new Response("{}", { status: 502 }));
      await expect(read(api)).rejects.toBeInstanceOf(GitHubCallError);
      expect(asked).toHaveLength(1);
    }
  });
});

describe("an issue's or pull request's timeline", () => {
  const at = (minute: number) => `2026-12-24T09:0${minute}:00Z`;
  const person = { login: "octocat", type: "User" };
  const bot = { login: "acme-werft[bot]", type: "Bot" };
  const named = { login: "hubot", type: "User" };

  test("says who made each entry, when, and through which App", async () => {
    const { api } = apiWith(() =>
      json([
        {
          event: "commented",
          node_id: "IC_1",
          body: "edited since",
          created_at: at(1),
          updated_at: at(6),
          user: person,
          actor: person,
          performed_via_github_app: { id: 11 },
        },
        {
          event: "cross-referenced",
          created_at: at(2),
          updated_at: at(8),
          actor: bot,
        },
        { event: "reviewed", submitted_at: at(3), user: bot },
        // GitHub names the one assigned, or asked to review, as the actor.
        {
          event: "assigned",
          created_at: at(4),
          actor: named,
          assigner: person,
        },
        {
          event: "review_requested",
          created_at: at(4),
          actor: named,
          review_requester: bot,
        },
        {
          event: "committed",
          sha: "c0ffee",
          author: { email: "author@example.com", date: at(5) },
          committer: { email: "committer@example.com", date: at(5) },
        },
        { event: "closed", created_at: at(5), actor: null },
        { event: "of a kind with no time" },
      ]),
    );
    const { entries } = await api.listItemTimeline(7, 1);
    const by = (login: string, isBot = false) => ({ login, isBot });
    expect(
      entries.map((entry) => [entry.event, entry.at, entry.actor]),
    ).toEqual([
      ["commented", new Date(at(1)), by("octocat")],
      ["cross-referenced", new Date(at(2)), by("acme-werft[bot]", true)],
      ["reviewed", new Date(at(3)), by("acme-werft[bot]", true)],
      ["assigned", new Date(at(4)), by("octocat")],
      ["review_requested", new Date(at(4)), by("acme-werft[bot]", true)],
      // A commit's dates are its maker's; when it was pushed is not told.
      ["committed", null, null],
      ["closed", new Date(at(5)), null],
      ["of a kind with no time", null, null],
    ]);
    expect(entries.map(({ appId }) => appId)).toEqual([
      11,
      ...Array(7).fill(null),
    ]);
    expect(entries.find(({ event }) => event === "committed")).toMatchObject({
      key: "c0ffee",
      email: "committer@example.com",
    });
  });

  test("a commit GitHub made for someone is its author's", async () => {
    const { api } = apiWith(() =>
      json([
        {
          event: "committed",
          sha: "c0ffee",
          author: { email: "author@example.com" },
          committer: { email: "noreply@github.com" },
        },
      ]),
    );
    const { entries } = await api.listItemTimeline(7, 1);
    expect(entries.map(({ email }) => email)).toEqual(["author@example.com"]);
  });

  test("names the words that may have been edited since, and takes each comment on lines apart", async () => {
    const comment = (id: string, updated: number) => ({
      node_id: id,
      body: "words",
      created_at: at(1),
      updated_at: at(updated),
      user: person,
    });
    const { api } = apiWith(() =>
      json([
        { event: "commented", ...comment("same", 1) },
        { event: "commented", ...comment("edited", 2) },
        { event: "commented", ...comment("", 2), node_id: undefined },
        {
          event: "reviewed",
          node_id: "review",
          body: "words",
          submitted_at: at(3),
          user: person,
        },
        { event: "reviewed", node_id: "bare", body: "", submitted_at: at(3) },
        // It has no words of its own.
        {
          event: "cross-referenced",
          created_at: at(1),
          updated_at: at(4),
          actor: person,
        },
        {
          event: "line-commented",
          node_id: "thread",
          comments: [comment("line-1", 1), comment("line-2", 5)],
        },
      ]),
    );
    const { entries } = await api.listItemTimeline(7, 1);
    expect(entries.map(({ editable }) => editable)).toEqual([
      null,
      "edited",
      // One with no id is asked for all the same, and the read then fails.
      "commented",
      "review",
      null,
      null,
      null,
      "line-2",
    ]);
    expect(entries.slice(-2).map(({ event, key }) => [event, key])).toEqual([
      ["line-commented", "line-1"],
      ["line-commented", "line-2"],
    ]);
  });

  test("names its last page from GitHub's link, or itself when there is none", async () => {
    const page = (n: number) =>
      `<https://api.github.test/repositories/1/issues/7/timeline?per_page=100&page=${n}>`;
    let link = `${page(2)}; rel="next", ${page(4)}; rel="last"`;
    const { api, asked } = apiWith(() => json([], { link }));
    expect((await api.listItemTimeline(7, 1)).lastPage).toBe(4);
    link = `${page(3)}; rel="prev", ${page(1)}; rel="first"`;
    expect((await api.listItemTimeline(7, 4)).lastPage).toBe(4);
    expect(asked).toEqual([
      "GET /repos/acme/app/issues/7/timeline?per_page=100&page=1",
      "GET /repos/acme/app/issues/7/timeline?per_page=100&page=4",
    ]);
  });
});

describe("the edits of an issue or pull request", () => {
  const editedAt = "2026-12-24T09:05:00Z";
  const listed = (nodes: unknown[], totalCount = nodes.length) => ({
    totalCount,
    nodes,
  });
  const text = (id: string, nodes: unknown[] = [], totalCount?: number) => ({
    id,
    userContentEdits: listed(nodes, totalCount),
  });
  const by = (login: string, __typename: string) => ({
    editedAt,
    editor: { login, __typename },
  });
  /** GitHub's GraphQL over one item, and texts named by their ids. */
  const graphql =
    (item: object, asked: string[][] = []) =>
    (url: URL, body: string) => {
      expect(url.pathname).toBe("/graphql");
      const { variables } = JSON.parse(body);
      if (variables.ids === undefined) {
        expect(variables).toEqual({ owner: "acme", repo: "app", number: 7 });
        return json({ data: { repository: { issueOrPullRequest: item } } });
      }
      asked.push(variables.ids);
      const nodes = variables.ids.map((id: string) => text(id));
      return json({ data: { nodes } });
    };

  test("each text's edits are told with who made them, a bot by REST's name for it", async () => {
    const { api, asked } = apiWith(
      graphql({
        ...text("item", [by("acme-werft", "Bot"), by("octocat", "User")], 12),
        reviewThreads: listed([
          { comments: listed([text("line", [{ editedAt, editor: null }])]) },
        ]),
      }),
    );
    const at = new Date(editedAt);
    expect(await api.listItemEdits(7, [])).toEqual({
      texts: [
        {
          id: "item",
          latest: [
            { at, editor: { login: "acme-werft[bot]", isBot: true } },
            { at, editor: { login: "octocat", isBot: false } },
          ],
          total: 12,
        },
        { id: "line", latest: [{ at, editor: null }], total: 1 },
      ],
      whole: true,
    });
    expect(asked).toEqual(["POST /graphql?"]);
  });

  test("texts named past one page are asked for a page at a time, and all are told", async () => {
    const pages: string[][] = [];
    const { api } = apiWith(graphql(text("item"), pages));
    const ids = Array.from({ length: 101 }, (_, n) => `text-${n}`);
    const { texts, whole } = await api.listItemEdits(7, ids);
    expect(texts.map(({ id }) => id)).toEqual(["item", ...ids]);
    expect(whole).toBe(true);
    expect(pages.map((page) => page.length).sort()).toEqual([1, 100]);
  });

  test("more threads, or more comments of one, than were read are not the whole", async () => {
    const thread = (total?: number) => ({
      comments: listed([text("line")], total),
    });
    for (const [reviewThreads, whole] of [
      [listed([thread()]), true],
      [listed([thread()], 2), false],
      [listed([thread(2)]), false],
    ] as const) {
      const { api } = apiWith(graphql({ ...text("item"), reviewThreads }));
      expect((await api.listItemEdits(7, [])).whole).toBe(whole);
    }
  });

  test("an answer with errors, or of another shape, is a failed read; one the token may not see is a 404", async () => {
    const statusOf = (body: unknown) =>
      apiWith(() => json(body))
        .api.listItemEdits(7, [])
        .then(
          () => "read",
          (error: GitHubCallError) => error.status,
        );
    const data = { repository: { issueOrPullRequest: text("item") } };
    expect(await statusOf({ data })).toBe("read");
    for (const type of ["NOT_FOUND", "FORBIDDEN"]) {
      expect(await statusOf({ data, errors: [{ type }] })).toBe(404);
    }
    for (const body of [
      { data, errors: [{ type: "INTERNAL" }] },
      { data, errors: [{}] },
      { data: null },
      { data: { repository: null } },
      { data: { repository: { issueOrPullRequest: { id: "item" } } } },
    ]) {
      expect(await statusOf(body)).toBeNull();
    }
  });
});
