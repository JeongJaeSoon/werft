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
  /** Enabling: a sign-in provider says their account with it is off. */
  | { outcome: "company_account_off" }
  /** Enabling: `newCompanyAccount` is not so, or no longer. */
  | { outcome: "company_account_changed" }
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

export type UnblockResult =
  | { outcome: "changed"; member: MemberRecord; receiptId: string }
  /** They are not blocked, or are disabled. */
  | { outcome: "unchanged"; member: MemberRecord }
  | { outcome: "not_found" }
  | { outcome: "self_protected" }
  /** A sign-in provider says their account with it is off. */
  | { outcome: "company_account_off" }
  | { outcome: "actor_inactive" };

export const unblockRefusal = refusals<UnblockResult["outcome"]>({
  actor_inactive: "role",
  self_protected: "self_protected",
});

/** A Slack account as `users.list` or a `user_change` event says it is. */
export type SeenAccount = { slackUserId: string; deactivated: boolean };

/** What the owners are told Slack or a provider did to someone's access. */
export type MemberAccessNotice =
  /** `agents`: the names of those left with no active manager. */
  | { how: "disabled"; invites: number; agents: string[] }
  /** Only their sign-ins ended: the workspace cannot do without them. */
  | { how: "blocked" }
  /** Nothing ended: another Slack account of theirs is not deactivated. */
  | { how: "still_in" };

export interface AccessEnds {
  /**
   * Disables, by what a manager's button calls, who `accounts` are linked to
   * where Slack says one is deactivated and had not said so before; blocks
   * the sign-ins of whom the workspace cannot do without; and lifts such a
   * block where Slack says the account is back. Only for accounts Slack named:
   * one missing from an answer says nothing. `at` is when the answer was asked
   * for: one older than the last word on the account, or than its link to the
   * person, changes nothing.
   */
  slackAccountsSeen(input: {
    workspaceId: string;
    teamId: string;
    at: Date;
    accounts: SeenAccount[];
  }): Promise<void>;
  /** Disables those blocked whom the workspace can do without now; how many. */
  disableBlocked(): Promise<number>;
  /** Ends what is left of the access of people disabled before; of how many. */
  endLeftovers(): Promise<number>;
}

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
   * the turns, waits and requests they asked for ended, their own MCP
   * connections cut, and their open private sessions frozen
   * (with a freeze mark). Enabling restores none of what ended; it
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
    /**
     * Enabling: whether the manager was told that a new company account is
     * taken for theirs, with which they come back as a member. Not checked
     * when left out.
     */
    newCompanyAccount?: boolean;
    receiptId: string;
  }): Promise<SetAccessResult>;
  /** What a disable would leave the team to see to; null for no member. */
  departureOf(
    workspaceId: string,
    userId: string,
  ): Promise<{
    agentsWithoutManager: { id: string; name: string }[];
    pendingInvites: number;
  } | null>;
  /** Lets a blocked person sign in again. No key or web session comes back. */
  unblock(input: {
    decision: UnrecordedAllow;
    actor: ActingManager;
    userId: string;
    receiptId: string;
  }): Promise<UnblockResult>;
  /** A manager's word that they cut off by hand what could not be revoked. */
  confirmTokenRevoked(input: {
    decision: UnrecordedAllow;
    actor: ActingManager;
    userId: string;
    revocationId: string;
    receiptId: string;
  }): Promise<{ outcome: "confirmed" | "not_found" | "actor_inactive" }>;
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
