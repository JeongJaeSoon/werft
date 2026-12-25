import type { AttributionMismatchDetail } from "@werft-ai/contracts";
import type { AttributionExpectation } from "@werft-ai/runtime-core";

/**
 * What the pusher holds the new commits to. The server issued the values;
 * nothing the worker reported is in here.
 */
export type GitPushAttribution = {
  /** Every bundle issued to the session; a commit passes on any one. */
  expectations: readonly AttributionExpectation[];
  /** Emails whose Co-authored-by lines no session commit may carry. */
  stripEmails: readonly string[];
  /**
   * The branch the pull request goes to (the catalog entry's), as
   * `refs/heads/<name>`. Its commits, like the default branch's and the
   * target's own, are not the session's to vouch for.
   */
  baseRef: string;
};

export type GitPushInput = {
  /** Owned by the caller, empty but for `bundles`, removed by the caller. */
  directory: string;
  /** The checkpoint's bundle chain, oldest first; the last lands `commit`. */
  bundles: readonly string[];
  commit: string;
  remoteUrl: string;
  /** `refs/heads/<branch>`, the only ref the push may write. */
  ref: string;
  /**
   * Request headers that authenticate to `remoteUrl`, sent to that URL only.
   * They never reach an argument list, a URL, a config file or the disk.
   */
  headers: ReadonlyArray<readonly [string, string]>;
  /**
   * Epoch milliseconds by which every git command has ended, ahead of the
   * claim's lease, so no second pusher takes the row while this one writes.
   */
  deadline: number;
  /**
   * Asked once everything is checked, right ahead of the send, and told what
   * `ref` holds: false, or a failure to tell, leaves the push unsent.
   */
  stillAllowed: (previousCommit: string | null) => Promise<boolean>;
  /** Absent, or with no bundle, no commit is checked (a host without a ledger). */
  attribution?: GitPushAttribution;
  /**
   * Set when the bundles leave out the history the remote has (a light
   * checkpoint). `commits` are that history's tips and `needs` the
   * prerequisites the bundle headers name. With `fetch`, `remoteUrl` is the
   * repository the checkpoint was cloned from and `commits` are fetched from
   * it before the bundles open. Without, it is another repository, which
   * does not have them, and the bundles are opened as they are.
   */
  remoteBase?: {
    commits: readonly string[];
    fetch: boolean;
    needs: readonly string[];
  };
};

export type GitPushResult =
  | {
      status: "pushed";
      /** What `ref` held before, or null when the push created it. */
      previousCommit: string | null;
    }
  | {
      status: "refused";
      refusal:
        | "default_branch"
        | "non_fast_forward"
        | "push_failed"
        | "remote_rejected"
        | "unrelated_history"
        | "attribution_mismatch"
        | "internal_registry_address"
        | "secret_found"
        | "secret_check_unfinished";
      /** Safe to log: no header, no remote output. */
      detail: string;
      /** `attribution_mismatch` only: the commits, oldest first. */
      mismatches?: AttributionMismatchDetail[];
      /**
       * `internal_registry_address`: the files adding one, as git names them.
       * `secret_found`: where each is, never the value.
       */
      files?: string[];
      /**
       * GitHub refused a change under `.github/workflows/` (no `workflows`).
       * Whether the token asked for it is the caller's to say.
       */
      reasonCode?: "workflows_refused";
    };

export interface Pushable {
  push(input: GitPushInput): Promise<GitPushResult>;
}

/** What taking a client's own `git push` needs before {@link Pushable} sends it. */
export interface PushReceivable {
  /** The remote's branches, `refs/heads/<name>` → commit; null unread. */
  branches(
    input: Pick<
      GitPushInput,
      "directory" | "remoteUrl" | "headers" | "deadline"
    >,
  ): Promise<ReadonlyArray<readonly [string, string]> | null>;
  /**
   * The pack a client sent with its new commits, as a bundle `push` takes,
   * and the commits it builds on and leaves out. Null for one that cannot be
   * read. The bundle's objects are the client's: `push` checks them.
   */
  open(
    input: Pick<GitPushInput, "directory" | "deadline"> & {
      pack: Uint8Array;
      commits: readonly string[];
    },
  ): Promise<{ bundle: string; needs: readonly string[] } | null>;
}
