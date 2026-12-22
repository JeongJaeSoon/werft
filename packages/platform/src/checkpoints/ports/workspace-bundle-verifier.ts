export type WorkspaceBundleVerdict =
  | {
      /**
       * Only when `diffFrom` was asked: what the commit changed, or null
       * when git could not say (a base none of the bundles hold, a failure,
       * the time ran out). Never a reason to refuse the bundle.
       */
      readonly diff?: WorkspaceDiff | null;
      readonly status: "restorable";
    }
  | { readonly reason: string; readonly status: "unusable" };

/**
 * What to count the commit's changes against: a commit the bundles carry,
 * or the commit the branch's upstream ref shares with it (for a version 3
 * manifest, the one of its `needs` the commit builds on).
 */
export type WorkspaceDiffBase =
  | {
      /**
       * The chain that holds `commit` when it is not the one being verified,
       * oldest first, each link checked against its digest like the rest.
       * Opened only to count, after the verdict is settled, and left out when
       * it could not be read: then nothing is counted.
       */
      readonly bundles?: readonly WorkspaceBundleFile[];
      readonly commit: string;
      /** The `needs` of those bundles, when they are a version 3 chain. */
      readonly needs?: readonly string[];
    }
  | { readonly upstream: true };

/** One path of `git diff --numstat -M`; counts null for a binary file. */
export type WorkspaceDiffFile = {
  readonly additions: number | null;
  readonly binary: boolean;
  readonly deletions: number | null;
  readonly path: string;
  readonly previousPath: string | null;
};

/**
 * The totals count every path; `files` may hold fewer when git's listing
 * ran past what a verifier keeps of its output.
 */
export type WorkspaceDiff = {
  readonly additions: number;
  readonly deletions: number;
  readonly files: readonly WorkspaceDiffFile[];
  readonly filesChanged: number;
};

/**
 * Decides whether a stored git bundle can put a workspace back on a commit.
 *
 * It is a port because the only answer worth trusting comes from git itself.
 * `git index-pack --strict` reconstructs every packed object through its delta
 * chain, which is what proves the commit is in there; nothing short of that
 * distinguishes a real pack from bytes shaped like one. The control plane does
 * not run git, so the implementation is injected.
 *
 * The service supplies a local file rather than the key so that the size
 * policy stays in one place: whatever a deployment plugs in, it never decides
 * on its own how much of the object store to pull in. A file rather than the
 * bytes because a bundle is sized by the workspace, not by what fits in
 * memory, and a git-backed verifier needs one on disk anyway. The file holds
 * exactly the bytes the manifest's digest names — the service checks that
 * before asking — and it exists only for the duration of the call: read it,
 * never move, modify or keep it.
 */
export interface WorkspaceBundleVerifier {
  /**
   * Names the limits verification runs under. A bundle whose verification
   * threw is not verified again for a while (`bundleRetryCooldownMs`) unless
   * this changes: a throw says as much about the limits as about the bundle.
   */
  readonly policy?: string;
  /**
   * Names everything a pass depends on besides the bundles and the commit:
   * the checks made, the rules that refuse, the limits and the git that ran
   * them. A pass is remembered between calls only under the version that
   * made it (`CheckpointStore.recordBundleVerdict`), so it must change
   * whenever any of those does. A verifier without one has nothing
   * remembered: every call verifies again.
   */
  version?(): Promise<string>;
  verify(input: {
    /**
     * The bundles this one builds on, oldest first, each spooled
     * and checked like it. `commit` must then be restorable from all of
     * them fetched in order: the first on its own, each later one needing
     * only commits an earlier one offers as a ref tip.
     */
    readonly bases?: readonly WorkspaceBundleFile[];
    /** The file's size, already checked against the manifest and the store. */
    readonly bytes: number;
    readonly commit: string;
    /** Finalize only: count what `commit` changed against this base. */
    readonly diffFrom?: WorkspaceDiffBase;
    readonly key: string;
    /**
     * A version 3 manifest's `remoteBase.needs`: the bundles leave out the
     * history these commits have at the remote, so a prerequisite may be one
     * of them, and `commit` must be restorable from the bundles and whatever
     * these commits reach, without asking the remote.
     */
    readonly needs?: readonly string[];
    readonly path: string;
    /**
     * The local branches the manifest names as push sources. A verifier that
     * reads the pack must find exactly these among the bundle's source refs,
     * each restorable.
     */
    readonly sources?: ReadonlyArray<{
      readonly name: string;
      readonly commit: string;
    }>;
  }): Promise<WorkspaceBundleVerdict>;
}

export type WorkspaceBundleFile = {
  readonly bytes: number;
  readonly key: string;
  readonly path: string;
};

/**
 * The default, and the only safe one: a checkpoint is refused until a
 * deployment says what verifies its workspace bundles.
 *
 * The alternative default would be to promote pointers on a check that git
 * does not have to agree with, and the damage only surfaces at the next
 * restore — when the execution that wrote the checkpoint is gone and the last
 * healthy revision has already been superseded. A composition root wires the
 * git-backed implementation here.
 */
export const rejectUnverifiedWorkspaceBundles: WorkspaceBundleVerifier = {
  async verify() {
    return {
      status: "unusable",
      reason: "no workspace bundle verifier configured",
    };
  },
};
