import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubMentionReads,
  type GitHubRepositoryPermission,
  type GitHubWords,
  type GitHubWordsSource,
} from "@werft-ai/platform";
import { lastPageOf } from "./item-reads.ts";
import { statusOf } from "./once-failure.ts";

type RawUser = { id?: number; login?: string; type?: string } | null;
type RawWords = {
  id?: number;
  number?: number;
  node_id?: string;
  title?: string;
  body?: string | null;
  user?: RawUser;
  html_url?: string;
  issue_url?: string;
  pull_request_url?: string;
  pull_request?: unknown;
  in_reply_to_id?: number;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  performed_via_github_app?: { id?: number; client_id?: string } | null;
  created_at?: string;
  updated_at?: string;
};

/** The routes octokit's types name each with a shape of its own. */
type Asked = (
  route: string,
  parameters: Record<string, unknown>,
) => Promise<{ data: unknown; headers: { link?: string | undefined } }>;

const LISTED: Record<GitHubWordsSource, string> = {
  item: "GET /repos/{owner}/{repo}/issues",
  comment: "GET /repos/{owner}/{repo}/issues/comments",
  line: "GET /repos/{owner}/{repo}/pulls/comments",
};
const READ: Record<GitHubWordsSource, string> = {
  item: "GET /repos/{owner}/{repo}/issues/{number}",
  comment: "GET /repos/{owner}/{repo}/issues/comments/{id}",
  line: "GET /repos/{owner}/{repo}/pulls/comments/{id}",
};
const NEWEST = {
  comment: "GET /repos/{owner}/{repo}/issues/{number}/comments",
  line: "GET /repos/{owner}/{repo}/pulls/{number}/comments",
} as const;
const SEEN: Record<GitHubWordsSource, string> = {
  item: "POST /repos/{owner}/{repo}/issues/{number}/reactions",
  comment: "POST /repos/{owner}/{repo}/issues/comments/{id}/reactions",
  line: "POST /repos/{owner}/{repo}/pulls/comments/{id}/reactions",
};

/** The number an address of GitHub's API ends in. */
const numberIn = (address: string | undefined): number =>
  Number(/\/(\d+)$/.exec(address ?? "")?.[1]);

/** What writing an answer to a mention asks of GitHub, as one grant does. */
export function mentionCallsOf(deps: {
  /** One request each, answered from what is kept where nothing changed. */
  once: Octokit;
  /** `guardedWrites`' request. */
  write: Octokit["request"];
  failed: (what: string, error: unknown) => Error;
  target: { owner: string; repo: string };
  headers: { authorization: string };
  appId: number;
}): GitHubMentionReads {
  const { failed, target, headers, appId } = deps;
  const ask = deps.once.request as unknown as Asked;
  const change = deps.write as unknown as Asked;

  function wordsOf(
    source: GitHubWordsSource,
    raw: RawWords,
  ): GitHubWords | null {
    const number =
      source === "item"
        ? raw.number
        : numberIn(source === "line" ? raw.pull_request_url : raw.issue_url);
    const { user, created_at: created, updated_at: updated } = raw;
    const via = raw.performed_via_github_app;
    if (
      number === undefined ||
      !Number.isSafeInteger(number) ||
      raw.node_id === undefined ||
      created === undefined ||
      updated === undefined
    ) {
      return null;
    }
    return {
      source,
      id: source === "item" ? 0 : (raw.id ?? 0),
      number,
      onPullRequest:
        source === "line" ||
        raw.pull_request !== undefined ||
        (source === "comment" && raw.html_url?.includes("/pull/") === true),
      title: source === "item" ? (raw.title ?? "") : null,
      body: raw.body ?? "",
      author:
        user?.id === undefined || user.login === undefined
          ? null
          : { id: user.id, login: user.login, isBot: user.type === "Bot" },
      byThisApp: via?.id === appId,
      viaApp: via
        ? { id: via.id ?? null, clientId: via.client_id ?? null }
        : null,
      replyTo: raw.in_reply_to_id ?? null,
      at:
        source === "line" && raw.path !== undefined
          ? { path: raw.path, line: raw.line ?? raw.original_line ?? null }
          : null,
      nodeId: raw.node_id,
      createdAt: new Date(created),
      updatedAt: new Date(updated),
    };
  }
  const listOf = (source: GitHubWordsSource, data: unknown): GitHubWords[] =>
    (data as RawWords[]).flatMap((raw) => wordsOf(source, raw) ?? []);

  return {
    async listChangedWords(source, since, page) {
      try {
        const { data } = await ask(LISTED[source], {
          ...target,
          ...(source === "item" ? { state: "all" } : {}),
          since: since.toISOString(),
          sort: "updated",
          direction: "asc",
          per_page: GITHUB_PAGE_ITEMS,
          page,
          headers,
        });
        return {
          words: listOf(source, data),
          more: (data as unknown[]).length === GITHUB_PAGE_ITEMS,
        };
      } catch (error) {
        // The repository keeps no issues.
        if (statusOf(error) === 410) return { words: [], more: false };
        throw failed("changed words read", error);
      }
    },
    async readWords(source, { number, id }) {
      try {
        const { data } = await ask(READ[source], {
          ...target,
          number,
          id,
          headers,
        });
        return wordsOf(source, data as RawWords);
      } catch (error) {
        if ([404, 410].includes(statusOf(error) ?? 0)) return null;
        throw failed("words read", error);
      }
    },
    async listNewestWords(source, number) {
      const page = (at: number) =>
        ask(NEWEST[source], {
          ...target,
          number,
          per_page: GITHUB_PAGE_ITEMS,
          page: at,
          headers,
        });
      try {
        const first = await page(1);
        const last = lastPageOf(first.headers.link, 1);
        const { data } = last === 1 ? first : await page(last);
        // The last page alone may hold one comment: the one before it too.
        const before =
          last > 2 ? await page(last - 1) : last === 2 ? first : null;
        return {
          words: [
            ...(before === null ? [] : listOf(source, before.data)),
            ...listOf(source, data),
          ],
          older: last > 2,
        };
      } catch (error) {
        throw failed("comments read", error);
      }
    },
    async listReviewWords(number, reviewId) {
      try {
        const { data } = await ask(
          "GET /repos/{owner}/{repo}/pulls/{number}/reviews/{review_id}/comments",
          {
            ...target,
            number,
            review_id: reviewId,
            per_page: GITHUB_PAGE_ITEMS,
            headers,
          },
        );
        return {
          words: listOf("line", data),
          more: (data as unknown[]).length === GITHUB_PAGE_ITEMS,
        };
      } catch (error) {
        throw failed("review comments read", error);
      }
    },
    async listCommitTitles(number) {
      try {
        const { data } = await ask(
          "GET /repos/{owner}/{repo}/pulls/{number}/commits",
          { ...target, number, per_page: GITHUB_PAGE_ITEMS, page: 1, headers },
        );
        const commits = data as { sha: string; commit: { message: string } }[];
        return {
          commits: commits.map(({ sha, commit }) => ({
            sha,
            title: commit.message.split("\n", 1)[0] ?? "",
          })),
          more: commits.length === GITHUB_PAGE_ITEMS,
        };
      } catch (error) {
        throw failed("commits read", error);
      }
    },
    async parentsSince(base, head, atMost) {
      const found = new Map<string, string[]>();
      try {
        for (let page = 1; ; page += 1) {
          const { data } = await ask(
            "GET /repos/{owner}/{repo}/compare/{basehead}",
            {
              ...target,
              basehead: `${base}...${head}`,
              per_page: GITHUB_PAGE_ITEMS,
              page,
              headers,
            },
          );
          const { total_commits: total, commits } = data as {
            total_commits: number;
            commits: { sha: string; parents: { sha: string }[] }[];
          };
          if (total > atMost) return null;
          for (const { sha, parents } of commits) {
            found.set(
              sha,
              parents.map((parent) => parent.sha),
            );
          }
          if (found.size >= total) return found;
          if (page * GITHUB_PAGE_ITEMS >= total) return null;
        }
      } catch (error) {
        throw failed("commit comparison", error);
      }
    },
    async permissionOfAccount(accountId) {
      try {
        // By number: a login given up can be another person's by now.
        const { data: account } = await ask("GET /user/{account_id}", {
          account_id: accountId,
          headers,
        });
        const { id, login } = account as { id?: number; login?: string };
        if (id !== accountId || login === undefined) return "none";
        const { data } = await ask(
          "GET /repos/{owner}/{repo}/collaborators/{username}/permission",
          { ...target, username: login, headers },
        );
        const { permission, user } = data as {
          permission?: string;
          user?: RawUser;
        };
        if (user?.id !== accountId) return "none";
        return permission === "admin" ||
          permission === "write" ||
          permission === "read"
          ? (permission satisfies GitHubRepositoryPermission)
          : "none";
      } catch (error) {
        if (statusOf(error) === 404) return "none";
        throw failed("permission read", error);
      }
    },
    async markSeen(source, { number, id }) {
      try {
        await change(SEEN[source], {
          ...target,
          number,
          id,
          content: "eyes",
          headers,
        });
      } catch (error) {
        throw failed("reaction", error);
      }
    },
  };
}
