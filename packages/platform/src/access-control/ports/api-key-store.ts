import type {
  PaginationQuery,
  SessionScope,
  WorkspaceRole,
} from "@werft-ai/contracts";
import type { Principal } from "../index.ts";
import { refusals, type UnrecordedAllow } from "./decision-log.ts";

export type WorkspaceKey = {
  id: string;
  workspaceId: string;
  kind: "personal" | "agent";
  name: string | null;
  /** Set exactly on an agent key: the agent whose sessions it reaches. */
  agentId: string | null;
  /** Who issued it; null on keys from before the API issued them. */
  createdByUserId: string | null;
  /** The issuer's display name now, set whenever createdByUserId is. */
  createdByDisplayName: string | null;
  scopes: SessionScope[];
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  /** When an admin's apply gave this key, which had none, its expiry. */
  lifetimeAppliedAt: Date | null;
  /** On a listed key that a workspace admin revoked for its owner. */
  adminRevocation?: { reason: string };
};

export type IssueKeyInput = {
  /**
   * Kept in the issue's transaction as `keyIssueRefusal` reads the outcome.
   * Its effective scopes cap the key along with the role's ceiling.
   */
  decision: UnrecordedAllow;
  principal: Principal;
  id: string;
  workspaceId: string;
  keyHash: Uint8Array;
  kind: WorkspaceKey["kind"];
  name: string | null;
  agentId: string | null;
  createdByUserId: string;
  scopes: readonly SessionScope[];
  /**
   * The expiry asked for; null is a blank one. The store puts the key's
   * expiry inside its kind's lifetime as it stands in the issue's
   * transaction (contracts' apiKeyExpiry).
   */
  expiresAt: Date | null;
  receiptId: string;
  /**
   * The roles that may issue this key, re-read under the issuer's
   * membership lock along with the scope ceiling of the role they hold
   * then; a key bound to an agent may also come from its admins.
   */
  issuerRoles: readonly WorkspaceRole[];
};

export type IssueKeyResult =
  | { outcome: "issued"; key: WorkspaceKey }
  | { outcome: "actor_inactive" | "agent_not_found" | "outranked" }
  | { outcome: "scope_not_grantable"; beyond: SessionScope[] }
  /** The expiry asked for is past the kind's `maxDays` from now. */
  | { outcome: "expiry_beyond_lifetime"; maxDays: number };

export type RevokeKeyResult =
  | { outcome: "revoked" | "already_revoked"; key: WorkspaceKey }
  | { outcome: "not_found" | "actor_inactive" | "outranked" };

export const keyIssueRefusal = refusals<IssueKeyResult["outcome"]>({
  actor_inactive: "role",
  outranked: "role",
  scope_not_grantable: "scope_not_grantable",
});

export const keyRevokeRefusal = refusals<RevokeKeyResult["outcome"]>({
  actor_inactive: "role",
  outranked: "role",
});

/**
 * Which keys a list shows: the caller's own personal keys, plus every
 * agent key while their current role is one of `allAgentKeysFor`, or else
 * the keys of the agents they administer.
 */
export type KeyListFilter = {
  personalOf: string;
  allAgentKeysFor: readonly WorkspaceRole[];
};

export interface WorkspaceKeyStore {
  issue(input: IssueKeyInput): Promise<IssueKeyResult>;
  find(workspaceId: string, keyId: string): Promise<WorkspaceKey | null>;
  /** One page, newest first; a malformed cursor throws InvalidCursorError. */
  list(
    workspaceId: string,
    filter: KeyListFilter,
    query: PaginationQuery,
  ): Promise<{ items: WorkspaceKey[]; nextCursor: string | null }>;
  /**
   * The member's personal keys that still work, newest first; null when the
   * workspace has no such member.
   */
  listOfMember(
    workspaceId: string,
    userId: string,
    query: PaginationQuery,
  ): Promise<{
    displayName: string;
    items: WorkspaceKey[];
    nextCursor: string | null;
  } | null>;
  revoke(input: {
    /** Kept in the revoke's transaction as `keyRevokeRefusal` reads it. */
    decision: UnrecordedAllow;
    principal: Principal;
    workspaceId: string;
    keyId: string;
    receiptId: string;
    /**
     * The roles that may revoke this key, re-read as on issue; a key bound
     * to an agent may also go by its admins.
     */
    revokerRoles: readonly WorkspaceRole[];
    /**
     * An admin revoking a member's personal key: any other key is not found,
     * and the receipt keeps the reason.
     */
    byAdmin?: { ownerUserId: string; reason: string };
  }): Promise<RevokeKeyResult>;
}
