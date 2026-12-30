import type {
  LookAroundSource,
  LookAroundTargetKey,
} from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";

// Whether two proposals are about one thing, whichever routine or thread made
// them. A target key is of one routine's place, which another routine watches
// under an id of its own, and a thread's proposal has no key at all.

/** What a look-around proposal is about, as any routine would name it. */
export type TargetItem = {
  /** The repository, MCP server or channel watched; null for past tasks. */
  place: string | null;
  kind: string;
  value: string | number;
};

/**
 * What `target` is of, read with its routine's places; null for one whose
 * place the routine no longer watches.
 */
export function targetItemOf(
  target: LookAroundTargetKey,
  sources: readonly LookAroundSource[],
): TargetItem | null {
  const [sourceId, kind, value]: [string, string, string | number] =
    JSON.parse(target);
  const source = sources.find(({ id }) => id === sourceId);
  if (source === undefined) return null;
  switch (source.kind) {
    case "code":
    case "issues":
    case "ci":
      return { place: source.repositoryId, kind, value };
    case "connector":
      return { place: source.serverId, kind, value };
    case "channel":
      return { place: source.channelId, kind, value };
    case "past_tasks":
      return { place: null, kind, value };
  }
}

export const sameItem = (a: TargetItem, b: TargetItem): boolean =>
  a.place === b.place && a.kind === b.kind && a.value === b.value;

/** A thread's proposal, by what says what it is about. */
export type ThreadProposalWords = {
  goal: string;
  /** Its draft's repository, else its agent's own; null for neither. */
  repository: string | null;
  /** The places in repositories its turn read. */
  reads: readonly Pick<
    RepositoryReadLocation,
    "kind" | "repository" | "number"
  >[];
  /** The message it was made from, and the thread's first. */
  channelId: string;
  posts: readonly string[];
};

// `#7` or `owner/name#7`, or an issue or pull request's address.
const NUMBERED = /(?<!&)#(\d+)\b|\/(?:issues|pull)\/(\d+)\b/u;

/** The issue or pull request a thread's proposal names first, if any. */
function numbered({ goal, repository, reads }: ThreadProposalWords) {
  const named = NUMBERED.exec(goal);
  if (named === null) return null;
  const number = Number(named[1] ?? named[2]);
  const read = reads.filter((place) => place.number === number);
  const repositories =
    read.length > 0
      ? read.map((place) => place.repository)
      : repository === null
        ? []
        : [repository];
  return { number, repositories };
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Whether a thread's proposal is about the item. */
export function threadProposalIsOf(
  proposal: ThreadProposalWords,
  item: TargetItem,
): boolean {
  switch (item.kind) {
    case "number": {
      const named = numbered(proposal);
      return (
        named !== null &&
        named.number === item.value &&
        item.place !== null &&
        named.repositories.includes(item.place)
      );
    }
    // A workflow is a common word as often as not: only one whose
    // repository's checks the turn read.
    case "workflow":
      return (
        proposal.reads.some(
          ({ kind, repository }) =>
            (kind === "ci_status" || kind === "ci_log") &&
            repository === item.place,
        ) &&
        new RegExp(
          `(?<![\\p{L}\\p{N}_])${escaped(String(item.value))}(?![A-Za-z0-9_])`,
          "iu",
        ).test(proposal.goal)
      );
    case "message":
      return (
        proposal.channelId === item.place &&
        proposal.posts.includes(String(item.value))
      );
    default:
      return false;
  }
}

/** Whether two threads' proposals are about one issue or pull request. */
export function sameThreadItem(
  a: ThreadProposalWords,
  b: ThreadProposalWords,
): boolean {
  const [one, other] = [numbered(a), numbered(b)];
  return (
    one !== null &&
    other !== null &&
    one.number === other.number &&
    one.repositories.some((id) => other.repositories.includes(id))
  );
}
