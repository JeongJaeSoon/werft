import type { ReceiptActor } from "@werft-ai/contracts";
import type { OpenedPullRequest } from "./github-api.ts";

type LookAt = { pushId: string; sessionId: string; repositoryId: string };

/** What GitHub is asked of a write whose answer never came. */
export type PushLook = LookAt &
  (
    | {
        of: "push";
        ref: string;
        previous: string | null;
        commit: string | null;
      }
    | {
        of: "pull_request";
        /** The branch it was to be opened from. */
        branch: string;
        /** Nothing opened before then is it. */
        sentAt: Date;
      }
  );

/** The pushes, and the pull requests opened of them, that nobody learned the end of. */
export interface PushLookStore {
  /**
   * Those due, each marked asked now, so no other replica takes it: a push
   * once nothing may still be sending it, and then ever more rarely.
   */
  claim(limit: number): Promise<PushLook[]>;
  /**
   * Writes how the push ended, unless its end is known by now. For one whose
   * end was written before its answer said GitHub took it, `pushed` confirms
   * that answer and false drops it.
   */
  endPush(pushId: string, pushed: boolean): Promise<void>;
  /**
   * Records the pull request GitHub has and tells the session of it, or for
   * null that none was opened. Nothing when that is known by now.
   */
  endPullRequest(
    pushId: string,
    found: OpenedPullRequest | null,
  ): Promise<void>;
  /**
   * A person who looked says how a push ended. `settled` for one that is not
   * unconfirmed, null for one the owner's session does not have.
   */
  endByPerson(input: {
    ownerId: string;
    sessionId: string;
    pushId: string;
    pushed: boolean;
    actor: ReceiptActor;
  }): Promise<"ended" | "settled" | null>;
}
