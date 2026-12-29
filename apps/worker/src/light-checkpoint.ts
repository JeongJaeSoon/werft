import type {
  AdditionalWorkspaceRepository,
  BootstrapClaimResponse,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  type CheckpointAttachedBase,
  type CheckpointManifest,
  type CheckpointObjectStore,
  type CheckpointRemoteBase,
  type ObjectRef,
  readGitBundleHeaderFrom,
} from "@werft-ai/runtime-core";
import type { SessionHistory } from "./capture-history.ts";
import { localGit } from "./checkpoint-restore.ts";
import { messageOf } from "./message-of.ts";
import {
  goneFromRemote,
  type RemoteBase,
  RemoteBaseRefused,
  type RepositoryAccess,
  remoteFailure,
} from "./remote-base.ts";
import { RestoreRefused } from "./restore-plan-parts.ts";
import { AttachLimitError } from "./workspace.ts";
import type {
  captureWorkspace,
  WorkspaceCapture,
  WorkspaceCaptureResult,
} from "./workspace-capture.ts";
import { isDiskFull } from "./workspace-tree.ts";

/** What a restore of a light checkpoint needs beyond the object store. */
export type RemoteBaseOptions = {
  repositoryTransport: ((token: string) => string) | null;
  egressTraceId?: () => string | undefined;
  /** Clones the claim's repository into the empty workspace, or starts an
   * empty one for a session without. */
  clone: (
    descriptor: WorkspaceDescriptor,
    signal: AbortSignal,
  ) => Promise<unknown>;
  /** Fetches an attached repository's branch, and answers the commit it is at. */
  attach: (
    repository: AdditionalWorkspaceRepository,
    signal: AbortSignal,
  ) => Promise<string>;
};

export function repositoryAccess(
  options: Pick<RemoteBaseOptions, "repositoryTransport" | "egressTraceId">,
  repository: RepositoryAccess["repository"],
  attachedId?: string,
): RepositoryAccess {
  return {
    repository,
    attachedId,
    repositoryTransport: options.repositoryTransport,
    egressTraceId: options.egressTraceId?.(),
  };
}

/** The commits a light checkpoint left to the session's own repository. */
export const ownCommits = ({
  commits,
  attached = [],
}: CheckpointRemoteBase): string[] =>
  commits.filter(
    (commit) => !attached.some((one) => one.commits.includes(commit)),
  );

/**
 * What a light checkpoint left to each repository, with the way there. An
 * attached one the claim no longer has is refused as one the remote refuses.
 */
export function remoteBases(
  options: RemoteBaseOptions | undefined,
  { workspace }: Pick<BootstrapClaimResponse, "workspace">,
  light: CheckpointRemoteBase,
): RemoteBase[] {
  const own = ownCommits(light);
  if (options === undefined || (own.length > 0 && !workspace.repository)) {
    throw new RestoreRefused(
      "CHECKPOINT_UNAVAILABLE",
      "the checkpoint needs the session's repository, which this claim has not",
    );
  }
  const bases = (light.attached ?? []).map(({ repositoryId, commits }) => {
    const repository = workspace.additional_repositories?.find(
      ({ id }) => id === repositoryId,
    );
    if (repository === undefined) {
      throw new RemoteBaseRefused("the session has it no more", repositoryId);
    }
    return {
      access: repositoryAccess(options, repository, repositoryId),
      commits,
    };
  });
  return own.length > 0 && workspace.repository
    ? [
        {
          access: repositoryAccess(options, workspace.repository),
          commits: own,
        },
        ...bases,
      ]
    : bases;
}

/**
 * The commits of `bases` their repositories no longer have. The claim names an
 * attached repository by the commit the session was first given, for good. Where
 * that one is gone and the session was moved off it before, the claim is set to
 * one it builds on now, or the attach after the restore would drop the
 * repository.
 */
export async function goneBases(
  { workspace }: Pick<BootstrapClaimResponse, "workspace">,
  bases: readonly RemoteBase[],
  signal: AbortSignal,
): Promise<string[]> {
  const repositoryOf = ({ access }: RemoteBase) =>
    workspace.additional_repositories?.find(
      ({ id }) => id === access.attachedId,
    );
  const gone = await goneFromRemote(
    bases.map((base) => {
      const first = repositoryOf(base)?.commit;
      const commits = new Set([...base.commits, ...(first ? [first] : [])]);
      return { access: base.access, commits: [...commits] };
    }),
    signal,
  );
  for (const base of bases) {
    const repository = repositoryOf(base);
    const kept = base.commits.find((commit) => !gone.includes(commit));
    if (repository?.commit && gone.includes(repository.commit) && kept) {
      repository.commit = kept;
    }
  }
  return gone.filter((commit) =>
    bases.some(({ commits }) => commits.includes(commit)),
  );
}

/**
 * Fetches what the attached repositories have now where they lost a commit of
 * the checkpoint's, and answers it by the commit it stands in for. The claim
 * is set to it as well, so the attach after the restore takes the same one. A
 * repository without its branch, or one too large to take, has none.
 */
export async function attachMoved(
  { attach }: RemoteBaseOptions,
  { workspace }: Pick<BootstrapClaimResponse, "workspace">,
  light: CheckpointRemoteBase,
  gone: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const onto = new Map<string, string>();
  for (const { repositoryId, commits } of light.attached ?? []) {
    const lost = commits.filter((commit) => gone.includes(commit));
    const repository = workspace.additional_repositories?.find(
      ({ id }) => id === repositoryId,
    );
    if (lost.length === 0 || repository === undefined) continue;
    const { commit: _gone, ...unpinned } = repository;
    let tip: string;
    try {
      tip = await attach(unpinned, signal);
    } catch (error) {
      if (signal.aborted || isDiskFull(error)) throw error;
      const said = messageOf(error);
      if (
        error instanceof AttachLimitError ||
        /Remote branch .* not found/.test(said)
      ) {
        continue;
      }
      throw remoteFailure(said, repositoryId);
    }
    repository.commit = tip;
    for (const commit of lost) onto.set(commit, tip);
  }
  return onto;
}

/** The commits this worker fetched, which a bundle may leave to the remote. */
export type RemoteCommits = {
  commits: readonly string[];
  /**
   * Set where no checkpoint named them: the branch they are of. The session
   * may have pushed what they hold, so leaving it out can lose it.
   */
  unsure?: string;
  /**
   * Past `commits`, the newest one on `branch` as just fetched that the
   * session builds on. It may be the session's own push, so it is left out,
   * and named, only where nothing that holds it fits.
   */
  pushed?: { commit: string; branch: string };
};

/**
 * What the next light bundle may leave out once a session goes on from a
 * checkpoint: the commits the checkpoint named. What was pushed or merged past
 * them stays in the bundle, so it is not lost with the remote's commit. The
 * branch's tip can be such a push, so `unnamed` only stands in where the
 * checkpoint is whole and names none, and then as one it is not sure of.
 */
export const leftToTheRemote = (
  named: readonly string[],
  unnamed: string | undefined,
  branch: string,
): RemoteCommits =>
  named.length > 0 || unnamed === undefined
    ? { commits: named }
    : { commits: [unnamed], unsure: branch };

/**
 * `leftToTheRemote` once a session goes on, where the unnamed commit, or the
 * `pushed` one, is where the branch's tip, fetched just now, meets `head`.
 */
export async function restoredRemote(input: {
  root: string;
  named: readonly string[];
  tip: { commit: string; objects?: string } | undefined;
  branch: string;
  head: string;
  signal: AbortSignal;
}): Promise<RemoteCommits> {
  const { named, tip, branch } = input;
  if (tip === undefined) return { commits: named };
  const git = localGit(
    input.root,
    input.signal,
    tip.objects === undefined
      ? {}
      : { GIT_ALTERNATE_OBJECT_DIRECTORIES: tip.objects },
  );
  const met = await git(["merge-base", tip.commit, input.head]);
  const commit = met.code === 0 ? met.stdout.trim() : undefined;
  const left = leftToTheRemote(named, commit, branch);
  if (named.length === 0 || commit === undefined) return left;
  const past = await git(["rev-list", "-n", "1", commit, "--not", ...named]);
  return past.code === 0 && past.stdout.trim() !== ""
    ? { ...left, pushed: { commit, branch } }
    : left;
}

/**
 * The bundles of a whole checkpoint a volume was sealed for, for the next one
 * to build on. What they offer is read from the store and not from the volume.
 * Undefined, so the next bundle stands alone, where one cannot be read.
 */
export async function storedChain(
  objects: Pick<CheckpointObjectStore, "stream">,
  { baseBundles = [], bundle }: CheckpointManifest["workspace"],
): Promise<{ links: ObjectRef[]; tips: string[] } | undefined> {
  const links = [...baseBundles, bundle];
  try {
    const headers = await Promise.all(
      links.map(async ({ key, version }) => {
        const chunks = await objects.stream(key, version);
        return chunks && (await readGitBundleHeaderFrom(chunks));
      }),
    );
    const refs = headers.flatMap((header) => header?.refs ?? []);
    return headers.includes(undefined)
      ? undefined
      : { links, tips: refs.map(({ oid }) => oid) };
  } catch {
    return undefined;
  }
}

type CaptureInput = Parameters<typeof captureWorkspace>[0];

/** Set for a light chain: what it holds of the remote's objects, and the
 * remote's commits it needs, with those of attached repositories. */
export type LeftToRemote = {
  carried?: readonly string[] | undefined;
  needs?: readonly string[] | undefined;
  attached?: readonly CheckpointAttachedBase[] | undefined;
};

/** What a restore learned of the repositories the session attached. */
export type AttachedKnown = {
  /** The commits the restored checkpoint left to each. */
  named?: readonly CheckpointAttachedBase[] | undefined;
  /**
   * Those neither it nor the claim named a commit of, as in a fork of a whole
   * checkpoint. The branch's tip is taken then, which may hold what the session
   * pushed, so work restored at `head` that builds on it is stored whole.
   */
  unpinned?: readonly string[];
  head?: string | undefined;
};

/**
 * `AttachedKnown` once the checkpoint of `light` is restored at `head`: `gone`
 * are its commits the remotes lost, and `unpinned` the repositories the claim
 * named no commit of.
 */
export function attachedKnown(
  light: CheckpointRemoteBase | undefined,
  gone: readonly string[],
  unpinned: readonly string[],
  head: string | undefined,
): AttachedKnown {
  const named = (light?.attached ?? []).map(({ repositoryId, commits }) => ({
    repositoryId,
    commits: commits.filter((commit) => !gone.includes(commit)),
  }));
  return {
    named,
    unpinned: unpinned.filter(
      (id) => !named.some(({ repositoryId }) => repositoryId === id),
    ),
    head,
  };
}

/**
 * What the next bundle may leave to the repositories the session attached: the
 * commits the checkpoint it went on from named, and the one the claim says the
 * session was first given. A repository the claim no longer has is not here,
 * so its history is stored. Neither is one the work shares no history with,
 * which would start a light chain for nothing.
 */
export async function attachedCommits(input: {
  root: string;
  claim: Pick<BootstrapClaimResponse, "workspace">;
  known: AttachedKnown | undefined;
  signal: AbortSignal;
}): Promise<CheckpointAttachedBase[]> {
  const git = localGit(input.root, input.signal, {});
  const attached = input.claim.workspace.additional_repositories ?? [];
  const found: CheckpointAttachedBase[] = [];
  if (attached.length === 0) return found;
  const stashes = await git(["reflog", "show", "--format=%H", "refs/stash"]);
  const branches = await git([
    "for-each-ref",
    "--format=%(objectname)",
    "refs/heads/",
  ]);
  const work = `${branches.stdout}\n${stashes.code === 0 ? stashes.stdout : ""}`
    .split("\n")
    .filter((oid) => oid !== "");
  const { named = [], head, unpinned = [] } = input.known ?? {};
  for (const { id: repositoryId, commit } of attached) {
    if (commit && head && unpinned.includes(repositoryId)) {
      const pushed = await git(["merge-base", commit, head]);
      if (pushed.code === 0) continue;
    }
    const commits = [
      ...(named.find((one) => one.repositoryId === repositoryId)?.commits ??
        []),
      ...(commit ? [commit] : []),
    ];
    for (const oid of commits) {
      // Against a merge of all the work, which is what several mean here.
      const met = await git(["merge-base", oid, "HEAD", ...new Set(work)]);
      if (met.code !== 0) continue;
      found.push({ repositoryId, commits });
      break;
    }
  }
  return found;
}

/**
 * A capture that leaves out what the `remote` has, when it is given, onto a
 * chain of its own kind: a light bundle builds only on light ones and a whole
 * one only on whole ones, so anything else starts a new chain.
 *
 * Where the commits are not sure to be others', a whole bundle is taken for as
 * long as one `fits`. Past that the light one names them as `merged` too, so a
 * restore that finds them gone says so. `pushed` goes the same way where the
 * light one is too large, and stays left out from then on.
 *
 * What the `attached` repositories have is left out of either.
 */
export async function captureOntoChain(
  capture: (
    extra: Pick<CaptureInput, "base" | "remoteBase">,
  ) => Promise<WorkspaceCaptureResult>,
  {
    remote: { commits, unsure, pushed } = { commits: [] },
    attached = [],
    history,
    previous: before,
    maxBundleBytes,
    fits = () => true,
  }: {
    remote: RemoteCommits | undefined;
    attached?: readonly CheckpointAttachedBase[];
    history?: SessionHistory;
    previous:
      | (LeftToRemote & {
          links: ReadonlyArray<{ bytes: number }>;
          tips: readonly string[];
        })
      | undefined;
    maxBundleBytes: number;
    /** Whether the checkpoint stays within what one may keep of a workspace. */
    fits?: (capture: WorkspaceCapture) => boolean;
  },
): Promise<WorkspaceCaptureResult> {
  // A chain that needs a repository the session no longer has ends here, so
  // that what it left there is stored again.
  const previous = before?.attached?.some(
    ({ repositoryId }) =>
      !attached.some((one) => one.repositoryId === repositoryId),
  )
    ? undefined
    : before;
  const chain = previous && {
    base: {
      maxBytes:
        maxBundleBytes -
        previous.links.reduce((total, link) => total + link.bytes, 0),
      tips: previous.tips,
    },
  };
  const carried = previous?.carried;
  const whole = () => capture((carried === undefined && chain) || {});
  if (commits.length === 0 && attached.length === 0) return whole();
  const tooLarge = (result: WorkspaceCaptureResult) =>
    result.status === "captured"
      ? !fits(result.capture)
      : result.overLimit === true;
  const leaving = async (
    left: readonly string[],
    named: ReadonlyArray<{ commit: string; branch: string }>,
  ) => {
    const told =
      named.length === 0
        ? history
        : {
            ...history,
            merged: [
              ...(history?.merged ?? []).filter(
                (one) => !named.some(({ commit }) => commit === one.commit),
              ),
              ...named,
            ],
          };
    const remoteBase = {
      commits: left,
      ...(attached.length > 0 && { attached }),
      ...(told === undefined ? {} : { history: told }),
    };
    if (carried === undefined) return capture({ remoteBase });
    const needs = previous?.needs;
    const chained = await capture({
      remoteBase: { ...remoteBase, carried, ...(needs && { needs }) },
      ...chain,
    });
    // As above: one that stands alone drops what the chain holds.
    return chained.status === "captured" &&
      chained.capture.bundle.incremental &&
      tooLarge(chained)
      ? capture({ remoteBase })
      : chained;
  };
  const settle = async (light: WorkspaceCaptureResult) => {
    if (light.status === "refused") return light.overLimit ? whole() : light;
    // The workspace no longer holds any of the commits, so the bundle came out
    // whole, which cannot build on a light chain.
    const { bundle, remoteBase } = light.capture;
    return remoteBase === undefined && bundle.incremental ? capture({}) : light;
  };
  // Not where the chain already left one of `commits` out, which is there
  // because a bundle that kept them did not fit.
  const ofAttached = previous?.attached?.flatMap((one) => one.commits) ?? [];
  if (
    unsure !== undefined &&
    (previous?.needs ?? []).every((need) => ofAttached.includes(need))
  ) {
    let kept =
      attached.length > 0 ? await settle(await leaving([], [])) : await whole();
    // What the chain holds of files since deleted, one that stands alone drops.
    if (
      kept.status === "captured" &&
      kept.capture.bundle.incremental &&
      !fits(kept.capture)
    ) {
      kept = await capture({});
    }
    if (kept.status === "captured" ? fits(kept.capture) : !kept.overLimit) {
      return kept;
    }
  }
  const named =
    unsure === undefined
      ? []
      : commits.map((commit) => ({ commit, branch: unsure }));
  // Once left out it stays so: what a chain needs keeps its name.
  const already =
    pushed !== undefined && previous?.needs?.includes(pushed.commit);
  let light = already ? undefined : await leaving(commits, named);
  if (pushed !== undefined && (light === undefined || tooLarge(light))) {
    light = await leaving([...commits, pushed.commit], [...named, pushed]);
  }
  return settle(light ?? (await leaving(commits, named)));
}
