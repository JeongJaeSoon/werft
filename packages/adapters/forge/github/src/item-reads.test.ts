import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { GitHubCallError } from "@werft-ai/platform";
import { createGitHubConnection } from "./forge-github.ts";

const repo = { owner: "acme", name: "app" };
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

/** The API over a GitHub that answers each request with `answer`. */
function apiWith(answer: (url: URL) => Response) {
  const asked: string[] = [];
  const api = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: 101, installationId: 1, privateKey },
    paced: false,
    fetch: (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      asked.push(`${init.method} ${url.pathname}?${url.searchParams}`);
      return answer(url);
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

  test("the finished runs are one request, with each run's attempt and result", async () => {
    const { api, asked } = apiWith(() =>
      json({
        total_count: 2,
        workflow_runs: [
          { id: 5, run_attempt: 2, conclusion: "failure" },
          { id: 4, conclusion: "success" },
        ],
      }),
    );
    expect(await api.listFinishedWorkflowRuns()).toEqual([
      { id: 5, attempt: 2, conclusion: "failure" },
      { id: 4, attempt: 1, conclusion: "success" },
    ]);
    expect(asked).toEqual([
      "GET /repos/acme/app/actions/runs?status=completed&per_page=30",
    ]);
  });

  test("an answer that is not one is a failed read, asked once", async () => {
    for (const read of [
      (api: ReturnType<typeof apiWith>["api"]) => api.lastChangedItem("issues"),
      (api: ReturnType<typeof apiWith>["api"]) =>
        api.listFinishedWorkflowRuns(),
      (api: ReturnType<typeof apiWith>["api"]) => api.listItemTimeline(7, 1),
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
          author: { email: "1+octocat@users.noreply.github.com" },
          committer: { date: at(5) },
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
      ["commented", new Date(at(6)), by("octocat")],
      ["cross-referenced", new Date(at(2)), by("acme-werft[bot]", true)],
      ["reviewed", new Date(at(3)), by("acme-werft[bot]", true)],
      ["assigned", new Date(at(4)), by("octocat")],
      ["review_requested", new Date(at(4)), by("acme-werft[bot]", true)],
      ["committed", new Date(at(5)), null],
      ["closed", new Date(at(5)), null],
    ]);
    expect(entries.map(({ appId }) => appId)).toEqual([
      11,
      ...Array(6).fill(null),
    ]);
    expect(entries.flatMap(({ authorEmail }) => authorEmail ?? [])).toEqual([
      "1+octocat@users.noreply.github.com",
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
