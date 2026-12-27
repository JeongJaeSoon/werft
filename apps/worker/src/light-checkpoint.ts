import type {
  BootstrapClaimResponse,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  type CheckpointManifest,
  type CheckpointObjectStore,
  type ObjectRef,
  readGitBundleHeaderFrom,
} from "@werft-ai/runtime-core";
import type { SessionHistory } from "./capture-history.ts";
import { localGit } from "./checkpoint-restore.ts";
import type { RepositoryAccess } from "./remote-base.ts";
import type {
  captureWorkspace,
  WorkspaceCapture,
  WorkspaceCaptureResult,
} from "./workspace-capture.ts";

/** What a restore of a light checkpoint needs beyond the object store. */
export type RemoteBaseOptions = {
  repositoryTransport: ((token: string) => string) | null;
  egressTraceId?: () => string | undefined;
  /** Clones the claim's repository into the empty workspace. */
  clone: (
    descriptor: WorkspaceDescriptor,
    signal: AbortSignal,
  ) => Promise<unknown>;
};

export function repositoryAccess(
  options: RemoteBaseOptions,
  claim: Pick<BootstrapClaimResponse, "workspace">,
): RepositoryAccess {
  return {
    descriptor: claim.workspace,
    repositoryTransport: options.repositoryTransport,
    egressTraceId: options.egressTraceId?.(),
  };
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
 * remote's commits it needs. */
export type LeftToRemote = {
  carried?: readonly string[] | undefined;
  needs?: readonly string[] | undefined;
};

/**
 * A capture that leaves out what the `remote` has, when it is given, onto a
 * chain of its own kind: a light bundle builds only on light ones and a whole
 * one only on whole ones, so anything else starts a new chain.
 *
 * Where the commits are not sure to be others', a whole bundle is taken for as
 * long as one `fits`. Past that the light one names them as `merged` too, so a
 * restore that finds them gone says so. `pushed` goes the same way where the
 * light one is too large, and stays left out from then on.
 */
export async function captureOntoChain(
  capture: (
    extra: Pick<CaptureInput, "base" | "remoteBase">,
  ) => Promise<WorkspaceCaptureResult>,
  {
    remote: { commits, unsure, pushed } = { commits: [] },
    history,
    previous,
    maxBundleBytes,
    fits = () => true,
  }: {
    remote: RemoteCommits | undefined;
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
  if (commits.length === 0) return whole();
  // Not on a light chain, which is there because a whole bundle did not fit.
  if (unsure !== undefined && carried === undefined) {
    let kept = await whole();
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
  light ??= await leaving(commits, named);
  if (light.status === "refused") return light.overLimit ? whole() : light;
  // The workspace no longer holds any of the commits, so the bundle came out
  // whole, which cannot build on a light chain.
  const { bundle, remoteBase } = light.capture;
  return remoteBase === undefined && bundle.incremental ? capture({}) : light;
}
