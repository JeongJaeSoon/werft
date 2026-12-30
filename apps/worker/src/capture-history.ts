import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import {
  CHECKPOINT_UPSTREAM_PREFIX,
  type CheckpointAttachedBase,
  type CheckpointMergedCommit,
  MAX_CHECKPOINT_MERGED,
  MAX_CHECKPOINT_SOURCES,
} from "@werft-ai/runtime-core";
import { required } from "./capture-checks.ts";
import { IMAGE_GIT_AUTHOR } from "./git-trailers.ts";
import type { Git } from "./workspace.ts";

/** What tells the session's commits from those others pushed. */
export type SessionHistory = {
  /** The last capture's, whose refs a restore may not have brought back. */
  merged?: readonly CheckpointMergedCommit[] | undefined;
  /** HEAD as it was restored: all of it but `merged` is the session's. */
  restored?: string | undefined;
  /** The commit an earlier run's clone began on, none of it the session's. */
  began?: string | undefined;
  /** Submodules earlier checkpoints went without, told at every restore. */
  lost?: { count: number; paths: string[] } | undefined;
  /** The emails the session commits with. */
  authors?: readonly string[];
};

export const sessionAuthors = ({
  git_author,
}: Pick<BootstrapClaimResponse, "git_author">): string[] => [
  IMAGE_GIT_AUTHOR.email,
  ...(git_author ? [git_author.email] : []),
];

/** The reflog lines of a commit made here, or pushed from here. */
const MADE_HERE =
  /^(commit|cherry-pick|revert|am)\b|^update by push|^[^:]*: Merge made|^(rebase|pull)[^:]* \((pick|reword|edit|squash|fixup|continue|merge)\)/;

const MAX_SOURCE_NAME_LENGTH = 200;

/** The branch of origin that holds `commit`, one that is at it first. */
async function originBranchOf(
  workspace: Git,
  commit: string,
): Promise<string | undefined> {
  for (const how of ["--points-at", "--contains"]) {
    const listed = await workspace([
      "for-each-ref",
      `${how}=${commit}`,
      "--format=%(refname:lstrip=3)",
      "refs/remotes/origin/",
    ]);
    const name = listed.stdout
      .split("\n")
      .find((line) => line !== "" && line !== "HEAD");
    if (listed.code === 0 && name !== undefined) {
      return name.length > MAX_SOURCE_NAME_LENGTH ? undefined : name;
    }
  }
  return undefined;
}

/**
 * The newest commits of HEAD's history, past what `remote` covers, that
 * others pushed and the session merged. That origin has a commit does not
 * make it theirs, since a push of the session's moves origin's refs onto its
 * own: one the session may have made, or that builds on one, is not listed,
 * and a restore onto a replaced base then carries it. None when there are
 * too many to list. One of `remote` that is in `merged` stays there: the
 * session may have pushed what it holds, and a restore has to say it is gone.
 */
export async function mergedTips(
  workspace: Git,
  head: string,
  remote: readonly string[],
  { merged = [], restored, authors = [] }: SessionHistory,
): Promise<CheckpointMergedCommit[]> {
  const known = merged.map(({ commit }) => commit);
  const listed = async (...range: string[]) =>
    (
      await required(
        workspace(["rev-list", "--ignore-missing", ...range]),
        "rev-list",
      )
    ).split("\n");
  const own = new Set(
    await listed(head, "--not", "--remotes=origin", ...known),
  );
  if (restored !== undefined) {
    for (const commit of await listed(restored, "--not", ...remote, ...known)) {
      own.add(commit);
    }
  }
  const moves = await workspace([
    "reflog",
    "show",
    "--all",
    "--format=%H%x00%gs",
  ]);
  for (const line of moves.code === 0 ? moves.stdout.split("\n") : []) {
    const [commit = "", how = ""] = line.split("\0");
    if (MADE_HERE.test(how)) own.add(commit);
  }
  const history = await required(
    workspace([
      "log",
      "--ignore-missing",
      "--topo-order",
      "--reverse",
      "--format=%H%x00%P%x00%ae",
      head,
      "--not",
      ...remote,
    ]),
    "log",
  );
  const mine = new Set<string>();
  const tips = new Set<string>();
  for (const line of history.split("\n")) {
    if (line === "") continue;
    const [commit = "", listedParents = "", author = ""] = line.split("\0");
    const parents = listedParents.split(" ");
    if (
      own.has(commit) ||
      authors.includes(author) ||
      parents.some((parent) => mine.has(parent))
    ) {
      mine.add(commit);
      continue;
    }
    for (const parent of parents) tips.delete(parent);
    tips.add(commit);
  }
  const found = merged.filter(({ commit }) => remote.includes(commit));
  if (found.length + tips.size > MAX_CHECKPOINT_MERGED) return found;
  for (const commit of tips) {
    const branch =
      merged.find((one) => one.commit === commit)?.branch ??
      (await originBranchOf(workspace, commit));
    found.push({ commit, ...(branch !== undefined && { branch }) });
  }
  return found;
}

/**
 * What a restore is told of `needs`, the commits a light bundle leaves to the
 * repositories: which attached repository to ask for each, and the `merged`
 * commits by the needs they came with. `own` and `attached` are what the
 * bundle was let leave out, and `remote` those the workspace still has.
 */
export async function describeNeeds(
  workspace: Git,
  needs: readonly string[],
  {
    merged,
    remote,
    own,
    attached,
  }: {
    merged: readonly CheckpointMergedCommit[];
    remote: readonly string[];
    own: readonly string[];
    attached: readonly CheckpointAttachedBase[];
  },
): Promise<{
  merged?: CheckpointMergedCommit[];
  attached?: CheckpointAttachedBase[];
}> {
  const needsBelow = async (tip: string) => {
    const below: string[] = [];
    for (const need of needs) {
      const reached = await workspace([
        "merge-base",
        "--is-ancestor",
        need,
        tip,
      ]);
      if (reached.code === 0) below.push(need);
    }
    return below;
  };
  // One left to the remote is told by the commits a restore asks for: what
  // the session may have pushed is gone with any of those below it.
  const mergedNeeds = new Map<string, CheckpointMergedCommit>();
  for (const one of merged) {
    if (!remote.includes(one.commit)) {
      mergedNeeds.set(one.commit, one);
      continue;
    }
    for (const commit of await needsBelow(one.commit)) {
      mergedNeeds.set(commit, { ...one, commit });
    }
  }
  // A commit two repositories have is asked of one, the session's own first.
  const placed = new Set<string>();
  const place = async (tips: readonly string[]) => {
    const commits: string[] = [];
    for (const tip of tips) {
      if (!remote.includes(tip)) continue;
      for (const need of await needsBelow(tip)) {
        if (placed.has(need)) continue;
        placed.add(need);
        commits.push(need);
      }
    }
    return commits;
  };
  const attachedNeeds: CheckpointAttachedBase[] = [];
  if (attached.length > 0) {
    await place(own);
    for (const { repositoryId, commits } of attached) {
      const found = await place(commits);
      if (found.length > 0) {
        attachedNeeds.push({ repositoryId, commits: found });
      }
    }
  }
  return {
    ...(mergedNeeds.size > 0 && {
      merged: [...mergedNeeds.values()].slice(0, MAX_CHECKPOINT_MERGED),
    }),
    ...(attachedNeeds.length > 0 && { attached: attachedNeeds }),
  };
}

/** The local branches kept so a push can name them, newest commit first. */
export async function localSources(
  workspace: Git,
): Promise<Array<{ commit: string; name: string }>> {
  const listed = await workspace([
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(objectname)%00%(objecttype)",
    "refs/heads/",
  ]);
  if (listed.code !== 0) return [];
  const sources: Array<{ commit: string; name: string }> = [];
  for (const line of listed.stdout.split("\n")) {
    const [ref = "", commit = "", type = ""] = line.split("\0");
    const name = ref.slice("refs/heads/".length);
    if (
      type !== "commit" ||
      !/^[0-9a-f]{40}$/.test(commit) ||
      name === "" ||
      name.length > MAX_SOURCE_NAME_LENGTH
    ) {
      continue;
    }
    sources.push({ commit, name });
    if (sources.length === MAX_CHECKPOINT_SOURCES) break;
  }
  return sources;
}

/**
 * The `CHECKPOINT_UPSTREAM_PREFIX` ref for what `branch` tracks, when that
 * is a branch on origin the checkout has a commit for. Only origin's: it is
 * the one remote a restore adds back. Anything else is left out rather than
 * refused, the checkout restoring without an upstream as before.
 */
export async function originUpstream(
  workspace: Git,
  branch: string,
): Promise<[string, string] | undefined> {
  // One read, so the remote, origin's branch and the ref origin's fetch
  // refspec maps it to (not always `refs/remotes/origin/<name>`) come from
  // the same `branch.<name>.merge` entry when the config lists several.
  const upstream = await workspace([
    "for-each-ref",
    "--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
    `refs/heads/${branch}`,
  ]);
  const [remote, tracked = "", ref = ""] = upstream.stdout
    .replace(/\n$/, "")
    .split("\0");
  if (
    upstream.code !== 0 ||
    remote !== "origin" ||
    ref === "" ||
    !tracked.startsWith("refs/heads/") ||
    (await workspace(["check-ref-format", tracked])).code !== 0
  ) {
    return undefined;
  }
  const commit = await workspace([
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  if (commit.code !== 0) return undefined;
  return [
    `${CHECKPOINT_UPSTREAM_PREFIX}${tracked.slice("refs/".length)}`,
    commit.stdout.trim(),
  ];
}
