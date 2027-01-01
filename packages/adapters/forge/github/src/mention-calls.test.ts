import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createGitHubConnection } from "./forge-github.ts";

const APP_ID = 101;
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

/** The API over a GitHub that answers each request with `answer`. */
function apiWith(answer: (url: URL) => Response) {
  const asked: string[] = [];
  const api = createGitHubConnection({
    apiBase: "https://api.github.test",
    credentials: { kind: "app", appId: APP_ID, installationId: 1, privateKey },
    paced: false,
    fetch: (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      asked.push(`${init.method} ${url.pathname}${url.search}`);
      return answer(url);
    }) as unknown as typeof fetch,
  }).mentionApi?.(
    async () => {},
    { owner: "acme", name: "app" },
    { username: "x-access-token", password: crypto.randomUUID() },
  );
  if (api === undefined) throw new Error("no such API");
  return { api, asked };
}

const AT = "2026-12-31T09:05:00Z";
const raw = (id: number, more: object = {}) => ({
  id,
  node_id: `node-${id}`,
  body: "text",
  user: { id: 41, login: "mina", type: "User" },
  issue_url: "https://api.github.test/repos/acme/app/issues/7",
  html_url: `https://github.com/acme/app/pull/7#issuecomment-${id}`,
  created_at: AT,
  updated_at: AT,
  ...more,
});

describe("what people wrote", () => {
  test("is read from the oldest change on, each with its place, its writer's number and whose it is", async () => {
    const { api, asked } = apiWith(({ pathname }) =>
      Response.json(
        pathname.endsWith("/issues")
          ? [raw(1, { number: 7, title: "Login", pull_request: {} })]
          : pathname.endsWith("/pulls/comments")
            ? [
                raw(2, {
                  pull_request_url:
                    "https://api.github.test/repos/acme/app/pulls/7",
                  in_reply_to_id: 1,
                  path: "a.ts",
                  line: null,
                  original_line: 4,
                }),
              ]
            : [
                raw(3),
                raw(4, { html_url: "https://github.com/acme/app/issues/7" }),
                raw(5, {
                  user: { id: 9, login: "werft[bot]", type: "Bot" },
                  performed_via_github_app: { id: APP_ID },
                }),
                raw(6, { user: null }),
                raw(8, {
                  performed_via_github_app: { id: 12, client_id: "Iv1.other" },
                }),
              ],
      ),
    );
    const since = new Date(AT);
    const read = async (source: "item" | "comment" | "line") =>
      (await api.listChangedWords(source, since, 1)).words;
    expect(await read("item")).toMatchObject([
      { id: 0, number: 7, onPullRequest: true, title: "Login" },
    ]);
    expect(await read("line")).toMatchObject([
      { id: 2, number: 7, replyTo: 1, at: { path: "a.ts", line: 4 } },
    ]);
    expect(await read("comment")).toMatchObject([
      {
        id: 3,
        number: 7,
        onPullRequest: true,
        author: { id: 41, login: "mina", isBot: false },
        byThisApp: false,
        viaApp: null,
      },
      { id: 4, onPullRequest: false },
      { id: 5, byThisApp: true, author: { isBot: true } },
      { id: 6, author: null },
      {
        id: 8,
        author: { isBot: false },
        byThisApp: false,
        viaApp: { id: 12, clientId: "Iv1.other" },
      },
    ]);
    for (const request of asked) {
      expect(request).toContain("sort=updated&direction=asc");
      expect(request).toContain(`since=${encodeURIComponent("2026-12-31T09")}`);
    }
  });

  test("that is gone is null, and a repository that keeps no issues has none", async () => {
    const gone = apiWith(() => new Response(null, { status: 404 }));
    expect(
      await gone.api.readWords("comment", { number: 7, id: 3 }),
    ).toBeNull();
    const off = apiWith(() => new Response(null, { status: 410 }));
    expect(await off.api.listChangedWords("item", new Date(), 1)).toEqual({
      words: [],
      more: false,
    });
  });

  test("on one item is its newest two pages, and says that there are older ones", async () => {
    const { api } = apiWith(({ searchParams }) => {
      const page = Number(searchParams.get("page"));
      return Response.json([raw(page)], {
        headers: {
          link: `<https://api.github.test/x?page=4>; rel="last"`,
        },
      });
    });
    const { words, older } = await api.listNewestWords("comment", 7);
    expect(words.map(({ id }) => id)).toEqual([3, 4]);
    expect(older).toBe(true);
  });
});

describe("what a commit has that another has not", () => {
  /** GitHub that has `listed` of `total` commits, each built on the last. */
  const world = (total: number, listed = total) =>
    apiWith(({ searchParams }) => {
      const from = (Number(searchParams.get("page")) - 1) * 100;
      const commits = Array.from(
        { length: Math.max(0, Math.min(100, listed - from)) },
        (_, i) => ({
          sha: `c${from + i}`,
          parents: [{ sha: `c${from + i - 1}` }, { sha: "side" }],
        }),
      );
      return Response.json({ total_commits: total, commits });
    });

  test("is read to the last page, each with what it was built on in git's order", async () => {
    const { api, asked } = world(101);
    const parents = await api.parentsSince("a", "b", 500);
    expect(parents?.size).toBe(101);
    expect(parents?.get("c100")).toEqual(["c99", "side"]);
    expect(asked).toEqual([
      "GET /repos/acme/app/compare/a...b?per_page=100&page=1",
      "GET /repos/acme/app/compare/a...b?per_page=100&page=2",
    ]);
  });

  test("is not known where it is too much, or some are missing", async () => {
    expect(await world(501).api.parentsSince("a", "b", 500)).toBeNull();
    expect(await world(101, 90).api.parentsSince("a", "b", 500)).toBeNull();
  });

  test("a read that failed is no answer", async () => {
    const down = apiWith(() => new Response(null, { status: 500 }));
    await expect(down.api.parentsSince("a", "b", 500)).rejects.toThrow();
  });
});

describe("what an account may do", () => {
  const world = (login: string, permission: object) =>
    apiWith(({ pathname }) =>
      Response.json(
        pathname.startsWith("/user/") ? { id: 41, login } : permission,
      ),
    );

  test("is asked by its number, under the login it has now", async () => {
    const { api, asked } = world("renamed", {
      permission: "write",
      user: { id: 41 },
    });
    expect(await api.permissionOfAccount(41)).toBe("write");
    expect(asked).toEqual([
      "GET /user/41",
      "GET /repos/acme/app/collaborators/renamed/permission",
    ]);
  });

  test("is nothing where the answer is of another account, or GitHub knows neither", async () => {
    const taken = world("mina", { permission: "admin", user: { id: 42 } });
    expect(await taken.api.permissionOfAccount(41)).toBe("none");
    const other = world("mina", { permission: "admin", user: { id: 41 } });
    expect(await other.api.permissionOfAccount(43)).toBe("none");
    const gone = apiWith(() => new Response(null, { status: 404 }));
    expect(await gone.api.permissionOfAccount(41)).toBe("none");
  });

  test("a read that failed is no answer", async () => {
    const down = apiWith(() => new Response(null, { status: 500 }));
    await expect(down.api.permissionOfAccount(41)).rejects.toThrow();
  });
});
