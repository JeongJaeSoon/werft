import {
  type LookAroundSource,
  type LookAroundUnread,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import type { RepoRef } from "../action/ports/forge.ts";
import { FIND_WORK_TOOL } from "../extensions/index.ts";
import type {
  LookAroundPlaceRead,
  LookAroundReadEvidence,
} from "./ports/look-around-read-store.ts";

const FIND_WORK_CALL = `mcp__${WERFT_MCP_SERVER}__${FIND_WORK_TOOL}`;

// Whether a look-around run read each of its places, from what the server
// has on record and never from what the agent says, and what its channel is
// told of it. Pure.

type Request = LookAroundReadEvidence["requests"][number];
/**
 * Undefined where nothing on record tells, or not all of it is in. `untraced`:
 * no read of the place is on record, but one that went wrong was of a place
 * the record does not name, which this may be, or was of something in it that
 * GitHub did not find, gone or the whole place hidden from the App.
 */
type Judged = LookAroundUnread | "untraced" | null | undefined;

const PATH = /^(?:\/api\/v3)?\/repos\/([^/]+)\/([^/]+)\/([^?]+)/;
// These name their repository only in a query, which is not kept, or by a
// number.
const UNPLACED =
  /^(?:\/api\/v3)?\/(?:search\/(code|commits|issues)|repositories\/\d+\/([^?]+)|(?:orgs\/[^/]+\/|user\/)?(issues))(?:\?|$)/;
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

function unplaced(kind: keyof typeof PARTS, { path }: Request): boolean {
  const [, searched, rest, listed] = UNPLACED.exec(path) ?? [];
  if (rest !== undefined) return PARTS[kind].some((is) => is(rest));
  const found = searched ?? listed;
  return (
    found !== undefined && kind === (found === "issues" ? "issues" : "code")
  );
}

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
  // One of them has no end on record yet.
  if (requests.some((one) => one.status === null && one.endReason === null)) {
    return undefined;
  }
  if (requests.some((one) => refused(one, one.rest))) return "refused";
  if (requests.some(failed)) return "failed";
  return requests.some(({ status }) => status === 404) ? "untraced" : undefined;
}

function repositoryRead(
  kind: keyof typeof PARTS,
  repo: RepoRef,
  { requests, readRefusedHere }: LookAroundReadEvidence,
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
  const anywhere = requests.filter((one) => unplaced(kind, one));
  if (anywhere.some(succeeded)) return undefined;
  return parts.includes("untraced") || readRefusedHere || anywhere.length > 0
    ? "untraced"
    : "not_read";
}

/** By the calls whose tool name starts so. */
function toolRead(
  prefix: string,
  { tools, toolRecords }: LookAroundReadEvidence,
): Judged {
  const calls = tools.filter(({ name }) => name.startsWith(prefix));
  if (calls.some(({ outcome }) => outcome === "ok")) return null;
  if (toolRecords !== "in") return undefined;
  if (calls.length === 0) return "not_read";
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
      return toolRead(FIND_WORK_CALL, evidence);
    case "channel":
      return evidence.channels.find(({ sourceId }) => sourceId === source.id)
        ?.unread;
    case "connector":
      return named.server === null
        ? undefined
        : toolRead(`mcp__${named.server}__`, evidence);
    default: {
      // The session's files are the code, whatever else it asked GitHub for.
      if (
        source.kind === "code" &&
        evidence.repositories.includes(source.repositoryId)
      ) {
        return null;
      }
      return named.repo === null
        ? undefined
        : repositoryRead(source.kind, named.repo, evidence);
    }
  }
}

/** Runs in a row with no read of a place on record before its channel is told. */
const NOT_READ_TOLD_AFTER = 2;
/** Runs in a row that did not read a place before being able to is news. */
const READABLE_TOLD_AFTER = 3;

/**
 * The place after a run that found it `unread`, from how the run before left
 * it. A reason is told once, as it starts or as it changes; that nothing was
 * asked for there may only mean there was no need, so it is told on its
 * second run in a row, and never of a place already told of. `untraced` counts
 * the same, and leaves the run's own record without a reason. That the place
 * can be read again is told only after more than two runs without it.
 */
export function nextPlaceRead(
  runId: string,
  place: Pick<LookAroundPlaceRead, "sourceId" | "kind" | "name">,
  unread: Judged,
  before: Pick<
    LookAroundPlaceRead,
    "unreadRuns" | "notReadRuns" | "told" | "toldIn"
  >,
): LookAroundPlaceRead {
  const { unreadRuns, notReadRuns, told } = before;
  const asBefore = {
    told,
    ...(before.toldIn !== undefined && { toldIn: before.toldIn }),
  };
  if (unread === undefined) {
    return { ...place, unreadRuns, notReadRuns, ...asBefore };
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
  const reason = unread === "untraced" ? "not_read" : unread;
  const silent = reason === "not_read" ? notReadRuns + 1 : 0;
  const tells =
    reason === "not_read"
      ? told === null && silent >= NOT_READ_TOLD_AFTER
      : told !== reason;
  return {
    ...place,
    ...(unread !== "untraced" && { unread }),
    unreadRuns: unreadRuns + 1,
    notReadRuns: silent,
    ...(tells
      ? { told: reason, toldIn: runId, news: "unread" as const }
      : asBefore),
  };
}
