import type {
  RearmBlock,
  RearmType,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { PullRequestWaitKind } from "../wait-github-read.ts";

/** What a restart ended, and what keeps a person from arming it again. */
export type RestartedItem = {
  id: string;
  /** The end date of a wait, the time of a follow-up. */
  until: Date;
  /** Null while it may be armed again. */
  block: RearmBlock | null;
} & (
  | {
      type: "wait";
      target: {
        kind: PullRequestWaitKind;
        repository: string;
        pullRequestNumber: number | null;
        branch: string | null;
      };
    }
  | { type: "follow_up" }
);

export type SessionRestart = {
  at: Date;
  /** Null for a key's. */
  by: { userId: string; name: string | null } | null;
  /** The last turn before it; 0 when the session had none. */
  throughTurn: number;
  /** Whether it stopped a turn that was running. */
  stoppedTurn: boolean;
  requestsCancelled: number;
  items: RestartedItem[];
};

export type RearmOutcome =
  | { outcome: "armed"; id: WaitId | string; receiptId: string }
  | { outcome: "blocked"; block: RearmBlock }
  /** The session has closed, so nothing carries on in it. */
  | { outcome: "closed" }
  | { outcome: "actor_inactive" }
  /** No such item of a restart of the session, or none the person reaches. */
  | { outcome: "not_found" };

export interface SessionRestartStore {
  /** The session's restarts, newest first, with what each ended. */
  list(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
  ): Promise<SessionRestart[]>;
  /**
   * Arms again what a restart ended, as the person pressing: they are judged
   * as an input of theirs is, in the same transaction, and the work it wakes
   * is theirs from then on. Pressed twice, it is armed once.
   */
  rearm(input: {
    principal: Principal;
    sessionId: SessionId;
    type: RearmType;
    id: string;
    receiptId: string;
  }): Promise<RearmOutcome>;
}
