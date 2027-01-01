import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubTextEdits,
  type GitHubTimelineEntry,
} from "@werft-ai/platform";
import { dependabotAlertsOf } from "./dependabot-alerts.ts";
import { statusOf } from "./once-failure.ts";
import { graphqlBaseOf, unexpected } from "./skill-blobs.ts";

type Account = { login?: string; type?: string } | null;
/** What of a timeline entry is read; each kind of entry has some of it. */
type RawEntry = {
  event?: string;
  sha?: string;
  node_id?: string;
  body?: string | null;
  created_at?: string;
  updated_at?: string;
  submitted_at?: string;
  actor?: Account;
  user?: Account;
  assigner?: Account;
  review_requester?: Account;
  performed_via_github_app?: { id?: number } | null;
  author?: { email?: string } | null;
  committer?: { email?: string } | null;
  /** Comments on lines or on a commit come as one entry of several. */
  comments?: RawEntry[];
};

/** The committer of a commit GitHub made for someone, on its site or API. */
const GITHUB_COMMITTER = "noreply@github.com";

function entriesOf(raw: RawEntry): GitHubTimelineEntry[] {
  const { event = "unknown" } = raw;
  if (raw.comments !== undefined) {
    return raw.comments.flatMap((one) => entriesOf({ ...one, event }));
  }
  const at = raw.created_at ?? raw.submitted_at;
  // `actor` of an assignment or a review request may be the one it names.
  const by =
    raw.assigner ?? raw.review_requester ?? raw.actor ?? raw.user ?? null;
  const committer = raw.committer?.email;
  // A review has no time of its edit; one with no words has none to edit.
  const edited =
    raw.updated_at === undefined
      ? event === "reviewed" && Boolean(raw.body)
      : raw.body !== undefined && raw.updated_at !== raw.created_at;
  return [
    {
      event,
      at: at === undefined ? null : new Date(at),
      actor:
        by?.login === undefined
          ? null
          : { login: by.login, isBot: by.type === "Bot" },
      appId: raw.performed_via_github_app?.id ?? null,
      key: raw.sha ?? raw.node_id ?? event,
      email:
        event !== "committed"
          ? null
          : ((committer === GITHUB_COMMITTER ? raw.author?.email : committer) ??
            null),
      // Without an id the read of its edits fails, as it should.
      editable: edited ? (raw.node_id ?? event) : null,
    },
  ];
}

/** How many of a text's latest edits, and comments on lines, one read takes. */
const EDITS = 10;
const LINE_THREADS = 100;
const LINE_COMMENTS = 20;

const EDITS_OF = `fragment edits on Comment { id userContentEdits(first: ${EDITS}) {
  totalCount nodes { editedAt editor { login __typename } } } }`;
const ITEM_EDITS = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { issueOrPullRequest(number: $number) {
    ...edits
    ... on PullRequest { reviewThreads(first: ${LINE_THREADS}) { totalCount nodes {
      comments(first: ${LINE_COMMENTS}) { totalCount nodes { ...edits } } } } }
  } } } ${EDITS_OF}`;
const TEXT_EDITS = `query($ids: [ID!]!) { nodes(ids: $ids) { ...edits } } ${EDITS_OF}`;

type Listed<T> = { totalCount: number; nodes: T[] };
type RawEdits = {
  id: string;
  userContentEdits: Listed<{
    editedAt: string;
    editor: { login: string; __typename: string } | null;
  }>;
};
type RawItemEdits = RawEdits & {
  reviewThreads?: Listed<{ comments: Listed<RawEdits> }>;
};

const editsOf = ({ id, userContentEdits }: RawEdits): GitHubTextEdits => ({
  id,
  latest: userContentEdits.nodes.map(({ editedAt, editor }) => {
    const isBot = editor?.__typename === "Bot";
    return {
      at: new Date(editedAt),
      // REST names a bot so; GraphQL leaves the suffix out.
      editor: editor && {
        login: isBot ? `${editor.login}[bot]` : editor.login,
        isBot,
      },
    };
  }),
  total: userContentEdits.totalCount,
});

const allListed = ({ totalCount, nodes }: Listed<unknown>) =>
  totalCount === nodes.length;

/** The page GitHub's `link` header names last; `page` itself without one. */
export function lastPageOf(link: string | undefined, page: number): number {
  const last = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link ?? "")?.[1];
  return last === undefined ? page : Number(last);
}

/** How a repository's issues, pull requests and alerts stand, as one grant reads it. */
export function itemReadsOf(deps: {
  /** One request each, never retried or held back. */
  once: Octokit;
  failed: (what: string, error: unknown) => Error;
  apiBase: string;
  target: { owner: string; repo: string };
  headers: { authorization: string };
}): Pick<
  GitHubApi,
  | "itemState"
  | "lastChangedItem"
  | "listItemTimeline"
  | "listItemEdits"
  | "getDependabotAlerts"
> {
  const { once, failed, target, headers } = deps;
  return {
    ...dependabotAlertsOf(deps),
    async itemState(number) {
      try {
        const { status, data } = await once.request(
          "GET /repos/{owner}/{repo}/issues/{issue_number}",
          {
            ...target,
            issue_number: number,
            headers,
            request: { redirect: "manual" },
          },
        );
        if ((status as number) === 301) {
          // A renamed repository's issues answer so too.
          const repository = await once.request("GET /repos/{owner}/{repo}", {
            ...target,
            headers,
            request: { redirect: "manual" },
          });
          if (repository.status === 200) return "transferred";
          if ((repository.status as number) === 301) return "renamed";
        } else if (data.state === "open" || data.state === "closed") {
          return data.state;
        }
        throw new Error("no state in the issue");
      } catch (error) {
        // 410: deleted, or its repository keeps no issues.
        if ([404, 410].includes(statusOf(error) ?? 0)) return "not_found";
        throw failed("issue read", error);
      }
    },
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
          entries: (data as RawEntry[]).flatMap(entriesOf),
          lastPage: lastPageOf(answered.link, page),
        };
      } catch (error) {
        throw failed("timeline read", error);
      }
    },
    async listItemEdits(number, ids) {
      // Told by its status alone, as a REST answer is.
      const ask = async <T>(query: string, variables: object): Promise<T> => {
        const { data: answered } = (await once.request("POST /graphql", {
          baseUrl: graphqlBaseOf(deps.apiBase),
          query,
          variables,
          headers,
        })) as { data: { data?: T | null; errors?: { type?: string }[] } };
        if (answered.errors !== undefined || !answered.data) {
          const unseen = answered.errors?.some(({ type }) =>
            ["NOT_FOUND", "FORBIDDEN"].includes(type ?? ""),
          );
          throw Object.assign(unexpected("GitHub answered no edits"), {
            status: unseen ? 404 : undefined,
          });
        }
        return answered.data;
      };
      try {
        const pages = Array.from(
          { length: Math.ceil(ids.length / GITHUB_PAGE_ITEMS) },
          (_, n) =>
            ids.slice(n * GITHUB_PAGE_ITEMS, (n + 1) * GITHUB_PAGE_ITEMS),
        );
        const [{ repository }, ...named] = await Promise.all([
          ask<{ repository: { issueOrPullRequest: RawItemEdits } }>(
            ITEM_EDITS,
            { ...target, number },
          ),
          ...pages.map((page) =>
            ask<{ nodes: RawEdits[] }>(TEXT_EDITS, { ids: page }),
          ),
        ]);
        const item = repository.issueOrPullRequest;
        const threads = item.reviewThreads ?? { totalCount: 0, nodes: [] };
        const onLines = threads.nodes.map(({ comments }) => comments);
        return {
          texts: [
            item,
            ...onLines.flatMap(({ nodes }) => nodes),
            ...named.flatMap(({ nodes }) => nodes),
          ].map(editsOf),
          whole: [threads, ...onLines].every(allListed),
        };
      } catch (error) {
        throw failed("edits read", error);
      }
    },
  };
}
