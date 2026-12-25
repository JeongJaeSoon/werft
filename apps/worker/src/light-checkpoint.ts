import type {
  BootstrapClaimResponse,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import type { SessionHistory } from "./capture-history.ts";
import { localGit } from "./checkpoint-restore.ts";
import type { RepositoryAccess } from "./remote-base.ts";
import type {
  captureWorkspace,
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

/**
 * The commits the next light bundle may leave out once a session goes on from
 * a checkpoint: those the checkpoint named. What was pushed or merged past
 * them stays in the bundle, so it is not lost with the remote's commit. The
 * branch's tip can be such a push, so `unnamed` only stands in where the
 * checkpoint is whole and names none.
 */
export const leftToTheRemote = (
  named: readonly string[],
  unnamed: string | undefined,
): string[] =>
  named.length > 0 || unnamed === undefined ? [...named] : [unnamed];

/**
 * `leftToTheRemote` after a restore, where a whole checkpoint's commit is the
 * one the branch's tip, fetched just now, meets what was restored at.
 */
export async function restoredRemote(input: {
  root: string;
  named: readonly string[];
  tip: { commit: string; objects?: string } | undefined;
  head: string;
  signal: AbortSignal;
}): Promise<string[]> {
  const { named, tip } = input;
  if (named.length > 0 || tip === undefined) {
    return leftToTheRemote(named, undefined);
  }
  const git = localGit(
    input.root,
    input.signal,
    tip.objects === undefined
      ? {}
      : { GIT_ALTERNATE_OBJECT_DIRECTORIES: tip.objects },
  );
  const met = await git(["merge-base", tip.commit, input.head]);
  return leftToTheRemote(named, met.code === 0 ? met.stdout.trim() : undefined);
}

type CaptureInput = Parameters<typeof captureWorkspace>[0];

/**
 * A capture that leaves out what the remote has, when `commits` are given,
 * onto a chain of its own kind: a light bundle builds only on light ones and a
 * whole one only on whole ones, so anything else starts a new chain.
 */
export async function captureOntoChain(
  capture: (
    extra: Pick<CaptureInput, "base" | "remoteBase">,
  ) => Promise<WorkspaceCaptureResult>,
  {
    commits,
    history,
    previous,
    maxBundleBytes,
  }: {
    commits: readonly string[] | undefined;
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
  if (commits === undefined || commits.length === 0) return whole();
  const light = await capture({
    remoteBase: {
      commits,
      ...(carried === undefined ? {} : { carried }),
      ...(history === undefined ? {} : { history }),
    },
    ...(carried === undefined ? {} : chain),
  });
  if (light.status === "refused") return light.overLimit ? whole() : light;
  // The workspace no longer holds any of the commits, so the bundle came out
  // whole, which cannot build on a light chain.
  const { bundle, remoteBase } = light.capture;
  return remoteBase === undefined && bundle.incremental ? capture({}) : light;
}
