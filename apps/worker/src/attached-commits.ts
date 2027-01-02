import {
  type BootstrapClaimResponse,
  UNRESTORED_PATH_PATTERN,
} from "@werft-ai/contracts";
import type {
  CheckpointAttachedBase,
  CheckpointRemoteBase,
} from "@werft-ai/runtime-core";
import { localGit } from "./checkpoint-restore.ts";
import {
  captureOntoChain,
  goneBases,
  overLimit,
  ownCommits,
  type RemoteBaseOptions,
  type RemoteCommits,
  remoteBases,
} from "./light-checkpoint.ts";
import type { RemoteBase } from "./remote-base.ts";
import { check } from "./workspace.ts";

type Claimed = Pick<BootstrapClaimResponse, "workspace">;

/** The commit of each attached repository, by its id. */
export type CommitsById = Readonly<Record<string, string>>;

/**
 * What is known of the repositories the session attached, by which the commit
 * the claim names of one is told from a branch's tip taken once the session had
 * pushed to it. Such a tip holds the session's own commits.
 */
export type AttachedKnown = {
  /** The commits the restored checkpoint left to each. */
  named: readonly CheckpointAttachedBase[];
  /**
   * The commit each was at before the session worked on it, as recorded beside
   * the checkpoint. Without the record any commit may hold the session's work.
   */
  given: CommitsById | undefined;
  /** Every branch, stash entry and HEAD, as restored. */
  work: readonly string[];
};

const NOTHING_RESTORED: AttachedKnown = {
  named: [],
  given: undefined,
  work: [],
};

async function workOf(root: string, signal: AbortSignal): Promise<string[]> {
  const git = localGit(root, signal, {});
  const listed = await Promise.all([
    git(["rev-parse", "--quiet", "--verify", "HEAD^{commit}"]),
    git(["for-each-ref", "--format=%(objectname)", "refs/heads/"]),
    git(["reflog", "show", "--format=%H", "refs/stash"]),
  ]);
  const oids = listed.flatMap(({ code, stdout }) =>
    code === 0 ? stdout.split("\n").filter((oid) => oid !== "") : [],
  );
  return [...new Set(oids)];
}

/**
 * `AttachedKnown` once a workspace is back at `root`: `gone` are the commits of
 * `light` the remotes lost, and `onto` what stands in for them.
 */
export async function attachedKnown(
  root: string,
  input: Pick<AttachedKnown, "given"> & {
    light?: CheckpointRemoteBase | undefined;
    gone?: readonly string[];
    onto?: ReadonlyMap<string, string>;
  },
  signal: AbortSignal,
): Promise<AttachedKnown> {
  const { light, gone = [], onto, given } = input;
  return {
    named: (light?.attached ?? []).map(({ repositoryId, commits }) => ({
      repositoryId,
      commits: [
        ...new Set(
          commits.flatMap((commit) =>
            gone.includes(commit) ? (onto?.get(commit) ?? []) : commit,
          ),
        ),
      ],
    })),
    given,
    work: await workOf(root, signal),
  };
}

/** A tip that may hold what the session pushed to `branch`. */
export type DoubtedTip = {
  repositoryId: string;
  commit: string;
  branch: string;
  /** Whether no commit is known to be the repository's, so storing what the
   * tip holds is storing its whole history. */
  whole: boolean;
};

/** As `git branch -r` lists it, or the repository alone where that is longer
 * than a name that is shown may be. */
const nameOf = ({ repositoryId, branch }: DoubtedTip) => {
  const name = `${repositoryId}/${branch}`;
  return UNRESTORED_PATH_PATTERN.test(name) ? name : repositoryId;
};

/**
 * What the next bundle may leave to the repositories the session attached: the
 * commits the checkpoint it went on from named, and the one the session was
 * first given. A repository the claim no longer has is not here, so its history
 * is stored. Neither is one the work shares no history with, which would start
 * a light chain for nothing.
 *
 * `given` is for the next worker to know the same by.
 */
async function attachedCommits(input: {
  root: string;
  claim: Claimed;
  known: AttachedKnown | undefined;
  signal: AbortSignal;
}): Promise<{
  attached: CheckpointAttachedBase[];
  doubted: DoubtedTip[];
  given: CommitsById | undefined;
}> {
  const { root, signal, known = NOTHING_RESTORED } = input;
  const repositories = input.claim.workspace.additional_repositories ?? [];
  const attached: CheckpointAttachedBase[] = [];
  const doubted: DoubtedTip[] = [];
  if (repositories.length === 0) {
    return { attached, doubted, given: known.given };
  }
  const git = localGit(root, signal, {});
  // Against a merge of all of `work`, which is what several mean here.
  const meets = async (commit: string, work: readonly string[]) =>
    work.length === 0 ? 1 : (await git(["merge-base", commit, ...work])).code;
  const work = await workOf(root, signal);
  const given = new Map(Object.entries(known.given ?? {}));
  for (const { id: repositoryId, branch, commit } of repositories) {
    const named =
      known.named.find((one) => one.repositoryId === repositoryId)?.commits ??
      [];
    const first = given.get(repositoryId);
    const commits = [...named];
    if (commit !== undefined) {
      const before =
        first === undefined
          ? (await meets(commit, known.work)) === 1
          : first === commit;
      if (before) {
        given.set(repositoryId, commit);
        commits.push(commit);
      } else {
        // The remote still has it where the tip builds on it.
        const held =
          first !== undefined &&
          (await git(["merge-base", "--is-ancestor", first, commit])).code ===
            0;
        if (held) commits.push(first);
        if (!named.includes(commit) && (await meets(commit, work)) === 0) {
          const whole = commits.length === 0;
          doubted.push({ repositoryId, commit, branch, whole });
        }
      }
    }
    for (const one of commits) {
      if ((await meets(one, work)) !== 0) continue;
      attached.push({ repositoryId, commits: [...new Set(commits)] });
      break;
    }
  }
  return { attached, doubted, given: Object.fromEntries(given) };
}

/**
 * `attachedCommits` for `bound`, which keeps its `given` for the next one.
 * `stored` where a light bundle would hold the whole history of a repository,
 * the session's own or an attached one, as no commit is known to be its.
 */
export async function leftToAttached(
  root: string,
  bound: { claim: Claimed; attached?: AttachedKnown; remote?: RemoteCommits },
) {
  const { claim, attached: known, remote } = bound;
  const signal = new AbortController().signal;
  const { given, ...left } = await attachedCommits({
    root,
    claim,
    known,
    signal,
  });
  bound.attached = { ...(known ?? NOTHING_RESTORED), given };
  const ownIsKnown =
    claim.workspace.repository === null ||
    (remote !== undefined &&
      remote.commits.length > 0 &&
      remote.unsure === undefined);
  return {
    ...left,
    stored: !ownIsKnown || left.doubted.some(({ whole }) => whole),
  };
}

/**
 * `captureOntoChain`, which stores what the `doubted` tips hold for as long as
 * that fits. Past that they are left out too, and named as `merged`, so a
 * restore that finds them gone says so; and stay left out from then on.
 *
 * Where a whole history is `stored` and the chain already holds it, the whole
 * chain goes on for as long as it fits. A light one would store that history
 * again with each worker, since none goes on from another's.
 */
export async function captureLeavingAttached(
  capture: Parameters<typeof captureOntoChain>[0],
  {
    doubted,
    stored = false,
    ...input
  }: Parameters<typeof captureOntoChain>[1] & {
    doubted: readonly DoubtedTip[];
    stored?: boolean;
  },
): ReturnType<typeof captureOntoChain> {
  const { attached = [], history, previous, fits } = input;
  if (
    stored &&
    attached.length > 0 &&
    previous !== undefined &&
    previous.links.length > 0 &&
    previous.carried === undefined
  ) {
    const kept = await captureOntoChain(capture, {
      ...input,
      attached: [],
      remote: undefined,
    });
    if (!overLimit(kept, fits)) return kept;
  }
  if (!doubted.some(({ commit }) => previous?.needs?.includes(commit))) {
    const kept = await captureOntoChain(capture, input);
    if (doubted.length === 0 || !overLimit(kept, fits)) return kept;
  }
  const left = new Map(
    attached.map(({ repositoryId, commits }) => [repositoryId, commits]),
  );
  for (const { repositoryId, commit } of doubted) {
    left.set(repositoryId, [...(left.get(repositoryId) ?? []), commit]);
  }
  const merged = (history?.merged ?? []).filter(
    (one) => !doubted.some(({ commit }) => commit === one.commit),
  );
  return captureOntoChain(capture, {
    ...input,
    attached: [...left].map(([repositoryId, commits]) => ({
      repositoryId,
      commits,
    })),
    history: {
      ...history,
      merged: [
        ...merged,
        ...doubted.map((tip) => ({ commit: tip.commit, branch: nameOf(tip) })),
      ],
    },
  });
}

/**
 * What a restore of `light` takes from the repositories: `remotes` where they
 * have all of it. Otherwise `gone` is what they have no more, `left` answers
 * what they still have, and `own` is what is left of the session's own one.
 */
export async function basesToFetch(
  options: RemoteBaseOptions | undefined,
  claim: Claimed,
  light: CheckpointRemoteBase | undefined,
  signal: AbortSignal,
) {
  const bases = light ? remoteBases(options, claim, light) : [];
  const gone = await goneBases(claim, bases, signal);
  const still = (commits: readonly string[]) =>
    commits.filter((commit) => !gone.includes(commit));
  const [first, ...more] = bases.map((base) => withClaimed(claim, base));
  return {
    gone,
    own: still(light ? ownCommits(light) : []),
    remotes: first && ([first, ...more] as const),
    // Not before `attachMoved`, which has the claim name what it attached.
    // Whole, as the clone they are fetched into is.
    left: () =>
      bases
        .map(({ access, commits }) => ({ access, commits: still(commits) }))
        .filter(({ commits }) => commits.length > 0)
        .map((base) => withClaimed(claim, base)),
  };
}

/**
 * What the restore fetches of one repository: `commits`, and the one the claim
 * names of an attached one, which `placeAttached` puts in place.
 */
function withClaimed(
  { workspace }: Claimed,
  { access, commits, contentsOnDemand }: RemoteBase,
): RemoteBase {
  const commit = workspace.additional_repositories?.find(
    ({ id }) => id === access.attachedId,
  )?.commit;
  return {
    access,
    contentsOnDemand,
    commits: [...new Set([...commits, ...(commit ? [commit] : [])])],
  };
}

/**
 * Puts the attached repositories the restored checkpoint leaves commits to at
 * the commit the claim names, which the restore has just fetched, and answers
 * their ids. Fetched once more after it, one the remote or the disk did not
 * give that time would be lost to a session that cannot be restored without.
 */
export async function placeAttached(
  root: string,
  { workspace }: Claimed,
  light: CheckpointRemoteBase | undefined,
  signal: AbortSignal,
): Promise<string[]> {
  const git = localGit(root, signal, {});
  const placed: string[] = [];
  for (const { repositoryId } of light?.attached ?? []) {
    const repository = workspace.additional_repositories?.find(
      ({ id }) => id === repositoryId,
    );
    if (repository?.commit === undefined) continue;
    const { branch, commit } = repository;
    const held = await git(["cat-file", "-e", `${commit}^{commit}`]);
    if (held.code !== 0) continue;
    await check(
      git(["update-ref", `refs/remotes/${repositoryId}/${branch}`, commit]),
      "update-ref",
    );
    placed.push(repositoryId);
  }
  return placed;
}
