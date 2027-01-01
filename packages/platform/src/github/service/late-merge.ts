import type { GitHubSessionContext, GitHubWork } from "../ports/github-gate.ts";
import type { GitHubMentionApi } from "../ports/github-mention-api.ts";

// A merge a comment on GitHub asked for: whenever that was, only into the
// branch the pull request was to be merged into as the comment was read. Over
// an hour later, what it was asked for on is the commit the pull request was
// on then; what was pushed there since is merged only where the same call had
// it pushed.

export type Mention = NonNullable<GitHubSessionContext["mention"]>;
type LateCall = NonNullable<Mention["late"]>;
type Push = LateCall["pushes"][number];

/** The branch the merge was asked for into; null where not known. */
export const baseAsked = (
  { into }: Pick<Mention, "into">,
  { merges }: Pick<GitHubWork, "merges">,
  repositoryId: string | null,
): string | null =>
  into !== null &&
  into.number === merges?.number &&
  into.repositoryId === repositoryId
    ? into.base
    : null;

/** More commits than this are not looked through, and not merged. */
const COMMITS_LOOKED_THROUGH = 500;

/** The commits the pushes lead to from this one, each push from the last. */
function ledTo(pushes: readonly Push[], from: string): Set<string> {
  const reached = new Set([from]);
  // A Set's walk takes in what is added to it on the way.
  for (const at of reached) {
    for (const push of pushes) if (push.from === at) reached.add(push.to);
  }
  return reached;
}

/**
 * From `to` back to `from`, where it is that and what was built on it, the
 * second side of every merge being the base branch's; else null. `parents`:
 * of each commit up to `to` that the base branch has not.
 */
function lineBack(
  parents: ReadonlyMap<string, readonly string[]>,
  from: string,
  to: string,
): string[] | null {
  const line = [to];
  for (let at = to; at !== from; line.push(at)) {
    const [first, ...merged] = parents.get(at) ?? [];
    if (first === undefined || merged.some((side) => parents.has(side))) {
      return null;
    }
    at = first;
  }
  return line;
}

/**
 * How a merge stands for the comment that asks for it: to be refused, to be
 * done, or to be done only where `onlyItsOwn` finds nothing else on GitHub.
 */
export function mergeAsked(
  late: LateCall | undefined,
  { merges }: Pick<GitHubWork, "merges">,
  repositoryId: string | null,
): "done" | "refused" | "if_its_own" {
  if (late === undefined) return "done";
  const { read, pushes } = late;
  if (
    read === null ||
    merges === undefined ||
    read.number !== merges.number ||
    read.repositoryId !== repositoryId
  ) {
    return "refused";
  }
  if (read.headSha === merges.sha) return "done";
  return ledTo(pushes, read.headSha).has(merges.sha) ? "if_its_own" : "refused";
}

/** Whether all that came to the pull request since is what its call pushed. */
export async function onlyItsOwn(
  { read, pushes }: LateCall,
  sha: string,
  api: Pick<
    GitHubMentionApi,
    "getPullRequest" | "getBranchHead" | "parentsSince"
  >,
): Promise<boolean> {
  if (read === null) return false;
  const { head, base } = (await api.getPullRequest(read.number)).pullRequest;
  const there = pushes.filter(({ ref }) => ref === `refs/heads/${head}`);
  const reached = ledTo(there, read.headSha);
  if (!reached.has(sha)) return false;
  const { commitSha } = await api.getBranchHead(base);
  const parents = await api.parentsSince(
    commitSha,
    sha,
    COMMITS_LOOKED_THROUGH,
  );
  const line = parents && lineBack(parents, read.headSha, sha);
  if (!line) return false;
  // A push that took something back is a forced one, whatever came after it.
  return there.every(({ from, to }) => {
    const at = line.indexOf(to);
    return !reached.has(from) || (at !== -1 && at <= line.indexOf(from));
  });
}
