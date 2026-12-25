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
 * `leftToTheRemote` after a restore, where a whole checkpoint's commit is the
 * one the branch's tip, fetched just now, meets what was restored at.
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
  if (named.length > 0 || tip === undefined) return { commits: named };
  const git = localGit(
    input.root,
    input.signal,
    tip.objects === undefined
      ? {}
      : { GIT_ALTERNATE_OBJECT_DIRECTORIES: tip.objects },
  );
  const met = await git(["merge-base", tip.commit, input.head]);
  return leftToTheRemote(
    named,
    met.code === 0 ? met.stdout.trim() : undefined,
    branch,
  );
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

/**
 * A capture that leaves out what the `remote` has, when it is given, onto a
 * chain of its own kind: a light bundle builds only on light ones and a whole
 * one only on whole ones, so anything else starts a new chain.
 *
 * Where the commits are not sure to be others', a whole bundle is taken for as
 * long as one `fits`. Past that the light one names them as `merged` too, so a
 * restore that finds them gone says so.
 */
export async function captureOntoChain(
  capture: (
    extra: Pick<CaptureInput, "base" | "remoteBase">,
  ) => Promise<WorkspaceCaptureResult>,
  {
    remote: { commits, unsure } = { commits: [] },
    history,
    previous,
    maxBundleBytes,
    fits = () => true,
  }: {
    remote: RemoteCommits | undefined;
    history?: SessionHistory;
    previous:
      | {
          links: ReadonlyArray<{ bytes: number }>;
          tips: readonly string[];
          /** Set for a light chain: what it holds of the remote's objects. */
          carried?: readonly string[];
        }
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
  const told =
    unsure === undefined
      ? history
      : {
          ...history,
          merged: [
            ...(history?.merged ?? []).filter(
              ({ commit }) => !commits.includes(commit),
            ),
            ...commits.map((commit) => ({ commit, branch: unsure })),
          ],
        };
  const light = await capture({
    remoteBase: {
      commits,
      ...(carried === undefined ? {} : { carried }),
      ...(told === undefined ? {} : { history: told }),
    },
    ...(carried === undefined ? {} : chain),
  });
  if (light.status === "refused") return light.overLimit ? whole() : light;
  // The workspace no longer holds any of the commits, so the bundle came out
  // whole, which cannot build on a light chain.
  const { bundle, remoteBase } = light.capture;
  return remoteBase === undefined && bundle.incremental ? capture({}) : light;
}
