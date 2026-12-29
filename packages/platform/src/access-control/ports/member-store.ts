import type { AdmissionState, SessionStatus } from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import { refusals, type UnrecordedAllow } from "./decision-log.ts";
import type { ActingManager, MemberRecord } from "./identity-store.ts";

/** A workspace membership, or the account across every workspace. */
export type AccessScope = "membership" | "account";

export type AccessEffects =
  | {
      disabled: true;
      revokedWebSessions: number;
      revokedPersonalKeys: number;
      revokedLinkedAccounts: number;
      revokedInviteIds: string[];
      sessionsFrozen: number;
      turnsStopped: number;
      /**
       * Agents of the actor's workspace whose managing team the disable left
       * with no active member. Never a refusal: a departing person is always
       * cut off.
       */
      agentsLeftWithoutAdmin: { id: string; name: string }[];
    }
  | { disabled: false; sessionsReleased: number };

export type SetAccessResult =
  | {
      outcome: "changed";
      member: MemberRecord;
      receiptId: string;
      effects: AccessEffects;
    }
  | { outcome: "unchanged"; member: MemberRecord }
  | { outcome: "not_found" }
  | { outcome: "last_owner" }
  /** Whoever signs in with a password while that is closed is not turned off. */
  | { outcome: "emergency_login" }
  /** The primary owner stays a live owner; the role moves off them first. */
  | { outcome: "primary_owner" }
  /** The account also belongs to a workspace the actor does not manage. */
  | { outcome: "elsewhere" }
  // What `memberVerdict` refuses.
  | { outcome: "self_protected" | "account_disabled" }
  | { outcome: "actor_inactive" };

export const accessRefusal = refusals<SetAccessResult["outcome"]>({
  actor_inactive: "role",
  elsewhere: "role",
  self_protected: "self_protected",
  last_owner: "last_owner",
  emergency_login: "emergency_login",
  primary_owner: "primary_owner",
});

export type FrozenSessionRecord = {
  sessionId: string;
  agentId: string | null;
  departedUserId: string;
  status: SessionStatus;
  admissionState: AdmissionState;
  revision: number;
  createdAt: Date;
  frozenAt: Date;
  openPullRequests: { number: number; url: string }[];
};

export type DepartedRequesterSession = {
  sessionId: string;
  createdAt: Date;
  departedUserId: string;
  departedDisplayName: string;
};

export interface MemberStore {
  /**
   * Disabling, in one transaction with its receipt: the membership (or the
   * account) disabled, every web session of the user revoked, their personal
   * keys and linked accounts revoked, the pending invites they sent revoked,
   * the turns they asked for stopped, and their open private sessions frozen
   * (with a freeze mark). Enabling restores no key, invite or stopped turn; it
   * only releases the sessions still waiting for them. The actor is re-checked as
   * a member manager under the same locks. `decision` is kept in that
   * transaction as `accessRefusal` reads the outcome.
   */
  setAccess(input: {
    decision: UnrecordedAllow;
    actor: ActingManager;
    userId: string;
    scope: AccessScope;
    disabled: boolean;
    reason: string | null;
    receiptId: string;
  }): Promise<SetAccessResult>;
  /** Longest frozen first; `total` counts them all, past `limit`. */
  listFrozenSessions(
    workspaceId: string,
    limit: number,
  ): Promise<{ items: FrozenSessionRecord[]; total: number }>;
  /**
   * The agent's open sessions `viewer` may see whose requester is no longer a
   * live member, newest first; null when the workspace has no such agent.
   * `total` counts them all, past `limit`.
   */
  listDepartedRequesterSessions(input: {
    workspaceId: string;
    agentId: string;
    viewer: SessionViewer;
    limit: number;
  }): Promise<{ items: DepartedRequesterSession[]; total: number } | null>;
}
