import type { BootstrapClaimResponse } from "@werft-ai/contracts";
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
   * the checkpoint. Undefined where no worker that records them wrote it.
   */
  given: CommitsById | undefined;
  /** What the claim named when the restore began. */
  claimed: CommitsById;
  /** Every branch, stash entry and HEAD, as restored. */
  work: readonly string[];
};

const NOTHING_RESTORED: AttachedKnown = {
  named: [],
  given: undefined,
  claimed: {},
  work: [],
};

export const claimedCommits = ({ workspace }: Claimed): CommitsById =>
  Object.fromEntries(
    (workspace.additional_repositories ?? []).flatMap(({ id, commit }) =>
      commit === undefined ? [] : [[id, commit]],
    ),
  );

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
  input: Pick<AttachedKnown, "given" | "claimed"> & {
    light?: CheckpointRemoteBase | undefined;
    gone?: readonly string[];
    onto?: ReadonlyMap<string, string>;
  },
  signal: AbortSignal,
): Promise<AttachedKnown> {
  const { light, gone = [], onto, given, claimed } = input;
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
    claimed,
    work: await workOf(root, signal),
  };
}

/** A tip that may hold what the session pushed to `branch`. */
export type DoubtedTip = {
  repositoryId: string;
  commit: string;
  branch: string;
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
          ? (known.given === undefined &&
              Object.hasOwn(known.claimed, repositoryId) &&
              known.claimed[repositoryId] === commit) ||
            (await meets(commit, known.work)) === 1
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
          doubted.push({ repositoryId, commit, branch });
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

/** `attachedCommits` for `bound`, which keeps its `given` for the next one. */
export async function leftToAttached(
  root: string,
  bound: { claim: Claimed; attached?: AttachedKnown },
) {
  const { claim, attached: known } = bound;
  const signal = new AbortController().signal;
  const { given, ...left } = await attachedCommits({
    root,
    claim,
    known,
    signal,
  });
  bound.attached = { ...(known ?? NOTHING_RESTORED), given };
  return left;
}

/**
 * `captureOntoChain`, which stores what the `doubted` tips hold for as long as
 * that fits. Past that they are left out too, and named as `merged`, so a
 * restore that finds them gone says so; and stay left out from then on.
 */
export async function captureLeavingAttached(
  capture: Parameters<typeof captureOntoChain>[0],
  {
    doubted,
    ...input
  }: Parameters<typeof captureOntoChain>[1] & {
    doubted: readonly DoubtedTip[];
  },
): ReturnType<typeof captureOntoChain> {
  const { attached = [], history, previous, fits } = input;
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
        ...doubted.map(({ commit, branch }) => ({ commit, branch })),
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
  { access, commits }: RemoteBase,
): RemoteBase {
  const commit = workspace.additional_repositories?.find(
    ({ id }) => id === access.attachedId,
  )?.commit;
  return {
    access,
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
