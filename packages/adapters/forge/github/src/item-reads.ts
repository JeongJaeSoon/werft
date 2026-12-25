import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubCallError,
  type GitHubTimelineEntry,
} from "@werft-ai/platform";

type Account = { login?: string; type?: string } | null;
/** What of a timeline entry is read; each kind of entry has some of it. */
type RawEntry = {
  event?: string;
  created_at?: string;
  updated_at?: string;
  submitted_at?: string;
  actor?: Account;
  user?: Account;
  assigner?: Account;
  review_requester?: Account;
  performed_via_github_app?: { id?: number } | null;
  author?: { email?: string } | null;
  committer?: { date?: string } | null;
};

function entryOf(raw: RawEntry): GitHubTimelineEntry[] {
  const at =
    (raw.event === "commented" ? raw.updated_at : null) ??
    raw.created_at ??
    raw.submitted_at ??
    raw.committer?.date;
  if (raw.event === undefined || at === undefined) return [];
  // `actor` of an assignment or a review request may be the one it names.
  const by =
    raw.assigner ?? raw.review_requester ?? raw.actor ?? raw.user ?? null;
  return [
    {
      event: raw.event,
      at: new Date(at),
      actor:
        by?.login === undefined
          ? null
          : { login: by.login, isBot: by.type === "Bot" },
      appId: raw.performed_via_github_app?.id ?? null,
      authorEmail:
        raw.event === "committed" ? (raw.author?.email ?? null) : null,
    },
  ];
}

/** The page GitHub's `link` header names last; `page` itself without one. */
function lastPageOf(link: string | undefined, page: number): number {
  const last = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link ?? "")?.[1];
  return last === undefined ? page : Number(last);
}

/** What changed in a repository's issues and pull requests, as one grant reads it. */
export function itemReadsOf(deps: {
  /** One request each, never retried or held back. */
  once: Octokit;
  failed: (what: string, error: unknown) => GitHubCallError;
  target: { owner: string; repo: string };
  headers: { authorization: string };
}): Pick<GitHubApi, "lastChangedItem" | "listItemTimeline"> {
  const { once, failed, target, headers } = deps;
  return {
    async lastChangedItem(list) {
      try {
        const { data } = await once.request(
          `GET /repos/{owner}/{repo}/${list}`,
          {
            ...target,
            state: "all",
            sort: "updated",
            direction: "desc",
            per_page: 1,
            headers,
          },
        );
        const [item] = data as { number: number; updated_at: string }[];
        return item === undefined
          ? null
          : { number: item.number, updatedAt: new Date(item.updated_at) };
      } catch (error) {
        throw failed(`${list} list read`, error);
      }
    },
    async listItemTimeline(number, page) {
      try {
        const { data, headers: answered } = await once.request(
          "GET /repos/{owner}/{repo}/issues/{issue_number}/timeline",
          {
            ...target,
            issue_number: number,
            per_page: GITHUB_PAGE_ITEMS,
            page,
            headers,
          },
        );
        return {
          entries: (data as RawEntry[]).flatMap(entryOf),
          lastPage: lastPageOf(answered.link, page),
        };
      } catch (error) {
        throw failed("timeline read", error);
      }
    },
  };
}
