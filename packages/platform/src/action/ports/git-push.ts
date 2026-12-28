/** The repository a push goes to, and what authenticates there. */
export type PushRemote = {
  remoteUrl: string;
  /**
   * Sent to `remoteUrl` only. They never reach an argument list, a URL, a
   * config file or the disk.
   */
  headers: ReadonlyArray<readonly [string, string]>;
};

export type GitPushInput = PushRemote & {
  /** Whose push it is: its workspace's rules are looked by. */
  sessionId: string;
  /** The one {@link PushReceivable.open} took the pack into. */
  directory: string;
  /** `refs/heads/<name>` or `refs/tags/<name>`, the only ref it may write. */
  ref: string;
  /** What `ref` is to hold: a commit, or a tag of one. Null deletes it. */
  object: string | null;
  /**
   * What the client saw `ref` hold when it decided to push, null for nothing.
   * The push goes only while the remote still holds exactly that.
   */
  expected: string | null;
  /** The repository's default branch, by its short name. */
  defaultBranch: string;
  /**
   * Commits of the remote that the push may not bring to `ref`, nor any
   * commit under them that neither `ref` nor the default branch has. Asked
   * once the rest is checked; null, there are none.
   */
  heldBack: (() => Promise<readonly string[]>) | null;
  /**
   * Asked once everything is checked, right ahead of the send: false, or a
   * failure to tell, leaves the push unsent.
   */
  stillAllowed: () => Promise<boolean>;
};

export type GitPushResult =
  | { status: "pushed" }
  | {
      status: "refused";
      refusal:
        | "non_fast_forward"
        | "not_a_commit"
        | "push_failed"
        | "remote_rejected"
        | "unrelated_history"
        | "internal_registry_address"
        | "scan_settings_changed"
        | "secret_found"
        | "secret_check_unfinished"
        | "held_back";
      /** Safe to log: no header, no remote output. */
      detail: string;
      /**
       * `internal_registry_address` and `scan_settings_changed`: the files, as
       * git names them. `secret_found`: where each is, never the value.
       */
      files?: string[];
      /**
       * `remote_rejected` only: why, as the remote said it of this one ref.
       * Its words, not the platform's.
       */
      said?: string;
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
  /** The remote's branches and tags, full name → object; null unread. */
  refs(
    input: PushRemote & { directory: string },
  ): Promise<ReadonlyArray<readonly [string, string]> | null>;
  /**
   * Takes the pack a client sent into a repository of its own under
   * `directory`, every object checked, with the history it builds on fetched
   * from the remote. False for one that cannot be read or is not whole.
   */
  open(
    input: PushRemote & {
      /** Holds `pack` and nothing else; the caller removes it. */
      directory: string;
      /** The file it is in, moved from there. */
      pack: string;
      /** What the client's refs are to hold. */
      objects: readonly string[];
    },
  ): Promise<boolean>;
}
