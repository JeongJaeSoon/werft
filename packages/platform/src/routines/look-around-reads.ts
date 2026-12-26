import type { LookAroundSource, LookAroundUnread } from "@werft-ai/contracts";
import type { RepoRef } from "../action/ports/forge.ts";
import type {
  LookAroundPlaceRead,
  LookAroundReadEvidence,
} from "./ports/look-around-read-store.ts";

// Whether a look-around run read each of its places, from what the server
// has on record and never from what the agent says, and what its channel is
// told of it. Pure.

type Request = LookAroundReadEvidence["requests"][number];
/** Undefined where nothing on record tells. */
type Judged = LookAroundUnread | null | undefined;

const PATH = /^(?:\/api\/v3)?\/repos\/([^/]+)\/([^/]+)\/([^?]+)/;
const CODE =
  /^(?:contents|git|commits|compare|branches|tarball|zipball|readme)(?:\/|$)/;
const CI =
  /^actions(?:\/|$)|^commits\/.+\/(?:check-runs|check-suites|status|statuses)$|^check-(?:runs|suites)\//;

/** The parts of a repository a place is, each to be read on its own. */
const PARTS = {
  code: [(rest: string) => CODE.test(rest) && !CI.test(rest)],
  issues: [
    (rest: string) => /^issues(?:\/|$)/.test(rest),
    (rest: string) => /^pulls(?:\/|$)/.test(rest),
  ],
  ci: [(rest: string) => CI.test(rest)],
} as const;

const succeeded = ({ status }: Request) =>
  status !== null && ((status >= 200 && status < 300) || status === 304);

// GitHub answers 404 to a list it does not let the App see; to one item, the
// item may only be gone.
function refused({ status }: Request, rest: string): boolean {
  if (status === 401 || status === 403) return true;
  const depth = rest.split("/").length;
  return status === 404 && depth <= (rest.startsWith("actions/") ? 2 : 1);
}

const failed = ({ status, endReason }: Request) =>
  status === null
    ? endReason === "upstream_failed"
    : status === 429 || status >= 500;

function partRead(requests: readonly (Request & { rest: string })[]): Judged {
  if (requests.length === 0) return "not_read";
  if (requests.some(succeeded)) return null;
  if (requests.some((one) => refused(one, one.rest))) return "refused";
  return requests.some(failed) ? "failed" : undefined;
}

function repositoryRead(
  kind: keyof typeof PARTS,
  repo: RepoRef,
  requests: readonly Request[],
): Judged {
  const wanted = `${repo.owner}/${repo.name}`.toLowerCase();
  const own = requests.flatMap((request) => {
    const [, owner, name, rest] = PATH.exec(request.path) ?? [];
    return rest !== undefined && `${owner}/${name}`.toLowerCase() === wanted
      ? [{ ...request, rest: rest.replace(/\/$/, "") }]
      : [];
  });
  const parts = PARTS[kind].map((is) =>
    partRead(own.filter(({ rest }) => is(rest))),
  );
  // Issues refused are not made up for by pull requests read.
  for (const reason of ["refused", "failed"] as const) {
    if (parts.includes(reason)) return reason;
  }
  if (parts.includes(null)) return null;
  if (parts.includes(undefined)) return undefined;
  // A search names its repository only in the query, which is not kept.
  return kind === "issues" &&
    requests.some(
      (one) => one.path.startsWith("/search/issues") && succeeded(one),
    )
    ? undefined
    : "not_read";
}

function connectorRead(
  server: string,
  tools: LookAroundReadEvidence["tools"],
): Judged {
  const calls = tools.filter(({ name }) => name.startsWith(`mcp__${server}__`));
  if (calls.length === 0) return "not_read";
  if (calls.some(({ outcome }) => outcome === "ok")) return null;
  return calls.some(({ outcome }) => outcome === "failed")
    ? "failed"
    : undefined;
}

/** `named`: the place's repository or server; null when it is not known now. */
export function lookAroundPlaceUnread(
  source: LookAroundSource,
  named: { repo: RepoRef | null; server: string | null },
  evidence: LookAroundReadEvidence,
): Judged {
  switch (source.kind) {
    case "past_tasks":
      return "not_yet";
    case "channel":
      return evidence.channels.find(({ sourceId }) => sourceId === source.id)
        ?.unread;
    case "connector":
      return named.server === null
        ? undefined
        : connectorRead(named.server, evidence.tools);
    default: {
      // The session's files are the code, whatever else it asked GitHub for.
      if (
        source.kind === "code" &&
        evidence.repositories.includes(source.repositoryId)
      ) {
        return null;
      }
      if (named.repo === null) return undefined;
      const unread = repositoryRead(source.kind, named.repo, evidence.requests);
      return unread === "not_read" && evidence.readRefusedHere
        ? "failed"
        : unread;
    }
  }
}

/** Runs in a row with no request for a place before its channel is told. */
const NOT_READ_TOLD_AFTER = 2;
/** Runs in a row that did not read a place before being able to is news. */
const READABLE_TOLD_AFTER = 3;

/**
 * The place after a run that found it `unread`, from how the run before left
 * it. A reason is told once, as it starts or as it changes; that nothing was
 * asked for there may only mean there was no need, so it is told on its
 * second run in a row, and never of a place already told of. That the place
 * can be read again is told only after more than two runs without it.
 */
export function nextPlaceRead(
  place: Pick<LookAroundPlaceRead, "sourceId" | "kind" | "name">,
  unread: Judged,
  before: Pick<LookAroundPlaceRead, "unreadRuns" | "notReadRuns" | "told">,
): LookAroundPlaceRead {
  const { unreadRuns, notReadRuns, told } = before;
  if (unread === undefined) {
    return { ...place, unreadRuns, notReadRuns, told };
  }
  if (unread === null) {
    return {
      ...place,
      unread,
      unreadRuns: 0,
      notReadRuns: 0,
      told: null,
      ...(told !== null &&
        unreadRuns >= READABLE_TOLD_AFTER && { news: "readable" as const }),
    };
  }
  const silent = unread === "not_read" ? notReadRuns + 1 : 0;
  const tells =
    unread === "not_read"
      ? told === null && silent >= NOT_READ_TOLD_AFTER
      : told !== unread;
  return {
    ...place,
    unread,
    unreadRuns: unreadRuns + 1,
    notReadRuns: silent,
    told: tells ? unread : told,
    ...(tells && { news: "unread" as const }),
  };
}
