import type {
  AccessEndedBy,
  ListMembersQuery,
  MemberReplaced,
  MemberTokenRevocation,
  NewSessionShareScope,
  UserLocale,
  ViewMark,
  WayBackIn,
  WebSessionId,
  WorkspaceRole,
} from "@werft-ai/contracts";
import type { Principal } from "../index.ts";
import { refusals, type UnrecordedAllow } from "./decision-log.ts";
import type { ReauthProof, ReauthRefusal } from "./reauth-proof.ts";

export type IdentityUser = {
  id: string;
  email: string;
  /** Null for an account that only signs in externally. */
  passwordHash: string | null;
  displayName: string;
  createdAt: Date;
  disabledAt: Date | null;
};

export type WorkspaceRow = {
  id: string;
  slug: string;
  name: string;
  settings: unknown;
  createdAt: Date;
};

export type IdentityWorkspace = WorkspaceRow & {
  primaryOwnerUserId: string | null;
  /** Null exactly when nobody is named. */
  primaryOwnerName: string | null;
};

export type MembershipRole = WorkspaceRole;

export type BootstrapInput = {
  userId: string;
  email: string;
  passwordHash: string;
  displayName: string;
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  /** sha256 of the setup link's token; the link is deleted with the owner. */
  setupTokenHash: Uint8Array;
  /**
   * The receipt's id: `recover_owner` when an owner is recovered, else
   * `bootstrap_owner` when the first workspace is made.
   */
  receiptId: string;
  /** The HTTP request that spent the link; null for the demo accounts. */
  requestId: string | null;
  /** The owner's kind=password login method, unless it already has one. */
  loginMethodId: string;
};

/**
 * `recovered`: no live owner remained, so the owner was added to (or
 * restored in) the existing workspace instead of creating one.
 */
export type BootstrapResult = {
  user: IdentityUser;
  workspace: WorkspaceRow;
  recovered: boolean;
};

export type IssueSetupLinkInput = {
  id: string;
  /** sha256 of the link's token; the token itself is never stored. */
  tokenHash: Uint8Array;
  /** Normalized; bootstrap refuses any other address. */
  email: string;
  ttlMs: number;
};

export type IssueSetupLinkResult =
  | { outcome: "issued"; expiresAt: Date }
  | { outcome: "admin_exists" };

export type IssuePasswordResetInput = {
  id: string;
  workspaceId: string;
  userId: string;
  issuedBy: string;
  /** The issuer's hash their current password was just checked against. */
  issuerPasswordHash: string;
  tokenHash: Uint8Array;
  ttlMs: number;
  receiptId: string;
  requestId: string;
};

/**
 * `not_found`: the target is not a live member of the workspace, or has no
 * password to reset.
 * `issuer_changed`: the issuer stopped being a live owner, or their password
 * changed, after it was checked. `admin_elsewhere`: the target administers
 * another workspace, which this workspace's owners have no say over.
 */
export type IssuePasswordResetResult =
  | { outcome: "issued"; expiresAt: Date }
  | { outcome: "not_found" }
  | { outcome: "issuer_changed" }
  | { outcome: "admin_elsewhere" }
  /** Only the primary owner or the operator replaces their password. */
  | { outcome: "primary_owner" }
  /** Password sign-in is closed; only the operator CLI issues one. */
  | { outcome: "password_closed" };

export type TransferPrimaryOwnerInput = {
  workspaceId: string;
  fromUserId: string;
  toUserId: string;
  /** What showed that the sender is there now. */
  proof: ReauthProof;
  requestId: string;
};

/**
 * `not_primary_owner`: the sender no longer is one. `not_live_admin`: the
 * recipient is not a live owner of this workspace. `no_password`: passwords
 * are closed, so only an owner who has one can take the role on.
 */
export type TransferPrimaryOwnerResult = {
  outcome:
    | "transferred"
    | "not_primary_owner"
    | ReauthRefusal
    | "not_live_admin"
    | "no_password";
};

export type ConsumePasswordResetInput = {
  tokenHash: Uint8Array;
  passwordHash: string;
  receiptId: string;
  /** The HTTP request that spent the link. */
  requestId: string;
};

export type ConsumePasswordResetResult =
  | { outcome: "reset"; userId: string; workspaceId: string }
  /**
   * The issuer could no longer issue this link, or no longer for this user;
   * the link is revoked with this answer.
   */
  | { outcome: "withdrawn" }
  | null;

export type LiveMembership = {
  workspaceId: string;
  role: MembershipRole;
};

export type ResolvedWebSession = {
  sessionId: string;
  userId: string;
  email: string;
  displayName: string;
  locale: UserLocale | null;
  workspaceId: string;
  role: MembershipRole;
  expiresAt: Date;
  /** Who sees a new session they open here; absent until they first choose. */
  newSessionShareScope?: NewSessionShareScope;
};

/** One of a user's live web sessions, as its owner sees it. */
export type LoginSession = {
  id: WebSessionId;
  userAgent: string | null;
  /** Null for a session made before sessions recorded their login method. */
  loginMethod: {
    kind: "password" | "oidc";
    providerDisplayName: string | null;
  } | null;
  createdAt: Date;
  lastSeenAt: Date | null;
  expiresAt: Date;
};

/** Whose view mark: a person within one workspace. */
export type ViewMarkOwner = { workspaceId: string; userId: string };

/**
 * An external account the provider vouched for: `email` is verified and
 * already normalized, and every domain restriction has been applied.
 */
export type ExternalSignInInput = {
  kind: "oidc";
  /**
   * The provider the flow ran against, as the callback read it. The sign-in
   * reads the row again under a lock and makes no session unless it is
   * still turned on with these settings.
   */
  provider: { id: string; configRevision: number };
  issuer: string;
  subject: string;
  /** The account's id at the provider where it is not the subject (`accountIdOf`). */
  accountId?: string | null;
  /**
   * Normalized. Null when the provider gave none: then only an account
   * already linked to (issuer, subject) signs in.
   */
  email: string | null;
  displayName: string;
  /** Set when the email's domain may join by itself (JIT) as this role. */
  jitRole: MembershipRole | null;
  /**
   * The provider vouches the person owns `email` today, not only when the
   * account was made. Without it the address claims no invite, joins
   * nothing by itself and learns nothing about an account that has it.
   */
  ownsEmail: boolean;
  newUserId: string;
  newLoginMethodId: string;
  /**
   * The id of the receipt the sign-in writes: accept_invite when an invite
   * admits them, link_login_method when a verified address joins an account.
   */
  receiptId: string;
  /** The HTTP request of the provider's callback, for that receipt. */
  requestId: string;
  session: {
    id: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  };
};

/**
 * The first rule that matched. `link_required` is only for a caller whose
 * address the provider verified, so it may say an account exists that this
 * provider account cannot be linked to; `rejected` must not. `verified_email`:
 * no link yet, and the account with the address the provider verified was
 * linked to it now.
 */
export type ExternalSignInResult =
  | {
      outcome: "signed_in";
      via: "linked" | "verified_email" | "invite" | "jit";
      userId: string;
      workspaceId: string;
      role: MembershipRole;
      expiresAt: Date;
    }
  | { outcome: "link_required" }
  /**
   * The address stays with an account here that may not be theirs, by a
   * followed provider's list. Whoever it is connects this one signed in another
   * way.
   */
  | { outcome: "address_held" }
  /**
   * The provider's list has the account as a member's, so it makes no new one.
   * For the server's log: whoever signs in is answered as `rejected`.
   */
  | { outcome: "listed_as_member" }
  /** The provider was turned off, changed or removed while the flow ran. */
  | { outcome: "provider_off" }
  | { outcome: "rejected" };

/** `hasPassword`: whether the person who gave it has a password to change. */
export type PrimaryOwnerGiven = {
  at: Date;
  toName: string;
  hasPassword: boolean;
};
/** `byName` is null when nobody here did it: Slack ended the app's token. */
export type NoticesEnded = { at: Date; byName: string | null };
/**
 * Who became an owner, and by whom: a person who changed their role or
 * invited them, or with null the server's operator. `own_invite`: by an invite
 * of the person who is told. `you_by_…`: the new owner is the person who is
 * told.
 */
export type NewAdminFacts = {
  owner_name: string;
  by_name: string | null;
  via:
    | "role_change"
    | "invite"
    | "own_invite"
    | "operator"
    | "you_by_role_change"
    | "you_by_operator";
};
export type NewAdmin = NewAdminFacts & { at: Date };

export interface IdentityStore {
  /** Owners whose account and membership are both enabled. */
  countLiveAdmins(): Promise<number>;
  bootstrap(input: BootstrapInput): Promise<BootstrapResult>;
  /**
   * Replace any setup link with this one, valid for `ttlMs`, unless a live
   * owner exists.
   */
  issueSetupLink(input: IssueSetupLinkInput): Promise<IssueSetupLinkResult>;
  /** Whether an unexpired setup link has this hash; does not spend it. */
  setupLinkIsLive(tokenHash: Uint8Array): Promise<boolean>;
  issuePasswordReset(
    input: IssuePasswordResetInput,
  ): Promise<IssuePasswordResetResult>;
  transferPrimaryOwner(
    input: TransferPrimaryOwnerInput,
  ): Promise<TransferPrimaryOwnerResult>;
  /**
   * When a transfer or the operator last named this person, if it is still
   * them and that was after `since`; null otherwise.
   */
  primaryOwnerNamedAt(
    workspaceId: string,
    userId: string,
    since: Date,
  ): Promise<Date | null>;
  /**
   * When the upgrade made everyone in the workspace's teams a team manager,
   * if that was after `since` and some team had more than one; null otherwise.
   */
  teamManagersMadeAt(workspaceId: string, since: Date): Promise<Date | null>;
  /**
   * This person's personal keys that another owner revoked after `since`,
   * newest first. A key they revoked themselves is not among them.
   */
  keysRevokedByAdmin(
    workspaceId: string,
    userId: string,
    since: Date,
  ): Promise<{ name: string | null; revokedAt: Date }[]>;
  /** Their own last transfer of the role after `since`; null otherwise. */
  primaryOwnerGivenBy(
    workspaceId: string,
    userId: string,
    since: Date,
  ): Promise<PrimaryOwnerGiven | null>;
  /**
   * When the workspace's own Slack app last stopped sending notices after
   * `since`, unless this person is who took it out; null otherwise.
   */
  noticesEndedByOthers(
    workspaceId: string,
    userId: string,
    since: Date,
  ): Promise<NoticesEnded | null>;
  /**
   * The owners made after `since` that this person, an owner, is told of,
   * newest first: neither a role they changed, nor their own joining, nor
   * those from before they were one.
   */
  newAdminsToldTo(
    workspaceId: string,
    userId: string,
    since: Date,
  ): Promise<NewAdmin[]>;
  /**
   * Whom the password link with this hash is for, without spending it. Null
   * when it cannot be used, whatever the reason.
   */
  checkPasswordReset(
    tokenHash: Uint8Array,
  ): Promise<{ primaryOwner: boolean } | null>;
  /**
   * Null when the token is unknown, used, revoked or expired, or the user's
   * account or membership in the link's workspace is disabled.
   */
  consumePasswordReset(
    input: ConsumePasswordResetInput,
  ): Promise<ConsumePasswordResetResult>;
  findUserForLogin(email: string): Promise<IdentityUser | null>;
  findLiveMembership(userId: string): Promise<LiveMembership | null>;
  findWorkspace(workspaceId: string): Promise<IdentityWorkspace | null>;
  /**
   * Null when the account was disabled or its password changed after
   * `verifiedPasswordHash` was checked.
   */
  createWebSession(input: {
    id: string;
    userId: string;
    verifiedPasswordHash: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  }): Promise<{ expiresAt: Date } | null>;
  /** Applies the first-entry rules and, when one admits, opens a session. */
  signInWithExternalIdentity(
    input: ExternalSignInInput,
  ): Promise<ExternalSignInResult>;
  resolveWebSession(tokenHash: Uint8Array): Promise<ResolvedWebSession | null>;
  renewWebSession(
    sessionId: string,
    ttlMs: number,
    renewAfterMs: number,
  ): Promise<Date | null>;
  revokeWebSession(tokenHash: Uint8Array): Promise<void>;
  /** The user's live sessions, most recently used first. */
  listLoginSessions(userId: string): Promise<LoginSession[]>;
  /** False when the user has no live session with this id. */
  revokeLoginSession(userId: string, sessionId: WebSessionId): Promise<boolean>;
  /** Ends every live session of the user but `keep`; how many it ended. */
  revokeOtherLoginSessions(userId: string, keep: WebSessionId): Promise<number>;
  setUserLocale(userId: string, locale: UserLocale): Promise<void>;
  /** When the person last saw the view; null before they first did. */
  readViewMark(owner: ViewMarkOwner, view: ViewMark): Promise<Date | null>;
  /** Moves the mark forward, never back; answers the mark as stored. */
  markViewSeen(
    owner: ViewMarkOwner,
    view: ViewMark,
    seenAt: Date,
  ): Promise<Date>;
}

export class BootstrapDoneError extends Error {
  constructor() {
    super("Bootstrap has already been completed");
    this.name = "BootstrapDoneError";
  }
}

export class SetupLinkInvalidError extends Error {
  constructor() {
    super("The setup link is unknown, expired or already used");
    this.name = "SetupLinkInvalidError";
  }
}

/** The link is live but was issued for another address; it stays live. */
export class SetupLinkEmailMismatchError extends Error {
  constructor() {
    super("The setup link was issued for another email address");
    this.name = "SetupLinkEmailMismatchError";
  }
}

export type InviteRecord = {
  id: string;
  workspaceId: string;
  email: string;
  role: MembershipRole;
  invitedBy: string;
  /** Judged on the database clock when the row was read. */
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type MemberRecord = {
  userId: string;
  email: string;
  displayName: string;
  role: MembershipRole;
  /** The membership's or the account's, whichever ended first. */
  disabledAt: Date | null;
  createdAt: Date;
};

/** Of a member who is off: what did it, and what to know before turning them on. */
export type MemberDeparture = {
  /** Null for one who went off before it was kept. */
  via: AccessEndedBy | null;
  /** The owner who did, by name. */
  byName: string | null;
  /** Slack says every account of theirs there is deactivated. */
  slackOff: boolean;
};

/** A listed member, with the two ways they can be off kept apart. */
export type MemberRowRecord = MemberRecord & {
  /** Null while they are not off. */
  departure: MemberDeparture | null;
  /** What of theirs is a new account's now: their email, or a sign-in alone. */
  replaced: MemberReplaced | null;
  membershipDisabled: boolean;
  accountDisabled: boolean;
  primaryOwner: boolean;
  /** Since when their sign-ins are blocked, their role kept. */
  blockedAt: Date | null;
  /** The provider that ended or blocked their access, by name. */
  endedByProvider: string | null;
  /** The provider that says their account with it is off, by name. */
  offAtProvider: string | null;
  /** A provider has an account with their address that enabling does not link. */
  newCompanyAccount: boolean;
  /** The followed provider whose account of theirs came apart, by name. */
  unlinkedFromProvider: string | null;
  /** They are in, and no provider lets them in until they connect an account. */
  toConnect: boolean;
  /** What they can do about such an account once they are on. */
  wayBackIn: WayBackIn | null;
  hasPassword: boolean;
  /** What `token_revocations` of the list says, for a disabled member. */
  tokenRevocations: MemberTokenRevocation[];
  assignedAgents: { id: string; name: string; via: "user" | "team" }[];
  /** The live teams they are in, by name. */
  teams: { id: string; name: string }[];
  lastActiveAt: Date | null;
};

/**
 * The caller of a management write. Its person is re-checked as a live
 * manager of `workspaceId` under the write's own locks; the receipt is written under
 * its partition with its actor.
 */
export type ActingManager = {
  principal: Principal;
  workspaceId: string;
  userId: string;
};

export type CreateInviteResult =
  | { outcome: "created"; invite: InviteRecord }
  | { outcome: "already_member" }
  /** A sign-in provider says the account with this address is off. */
  | { outcome: "company_account_off" }
  | { outcome: "actor_inactive" };

export type RevokeInviteResult =
  | { outcome: "revoked" | "already_revoked" }
  | { outcome: "not_found" | "accepted" | "actor_inactive" };

export type ChangeRoleResult =
  | { outcome: "changed" | "unchanged"; member: MemberRecord }
  | { outcome: "not_found" | "last_owner" | "actor_inactive" }
  /** Whoever alone signs in with a password while that is closed stays an owner. */
  | { outcome: "emergency_login" }
  /** The primary owner stays a live owner; the role moves off them first. */
  | { outcome: "primary_owner" }
  // What `memberVerdict` refuses.
  | {
      outcome:
        | "self_protected"
        | "member_disabled"
        | "account_disabled"
        | "company_account_off"
        | MemberReplaced;
    };

export const inviteRefusal = refusals<CreateInviteResult["outcome"]>({
  actor_inactive: "role",
});

export const revokeRefusal = refusals<RevokeInviteResult["outcome"]>({
  actor_inactive: "role",
});

export const roleRefusal = refusals<ChangeRoleResult["outcome"]>({
  actor_inactive: "role",
  self_protected: "self_protected",
  last_owner: "last_owner",
  emergency_login: "emergency_login",
  primary_owner: "primary_owner",
});

/** What redeeming a token would do, read before any password is hashed. */
export type InvitePeek =
  | {
      outcome: "pending";
      workspaceId: string;
      email: string;
      /** Null when nobody who is in has this email. */
      existingUser: { id: string; passwordHash: string } | null;
    }
  | { outcome: "expired" | "used" | "unknown" };

export type AcceptInviteInput = {
  tokenHash: Uint8Array;
  /**
   * The account the peek saw: its id and the hash the caller's password was
   * verified against, or the hash of the password for a new account.
   */
  account:
    | { kind: "existing"; userId: string; verifiedPasswordHash: string }
    | {
        kind: "new";
        userId: string;
        passwordHash: string;
        displayName: string;
        loginMethodId: string;
      };
  session: {
    id: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  };
  receiptId: string;
  /** The HTTP request the acceptance came in on; null from an operator's command. */
  requestId: string | null;
};

export type AcceptInviteResult =
  | {
      outcome: "accepted";
      userId: string;
      workspaceId: string;
      role: MembershipRole;
      sessionExpiresAt: Date;
    }
  | { outcome: "expired" | "used" }
  /** The account changed between the peek and the write; ask again. */
  | { outcome: "account_changed" }
  /** Passwords are closed to this account: the invite is taken through a provider. */
  | { outcome: "password_closed" };

/**
 * Each write keeps its `decision` in its own transaction, as `inviteRefusal`,
 * `revokeRefusal` and `roleRefusal` read the outcome.
 */
export interface InviteStore {
  /** Revokes the address's live invite, if any, in the same transaction. */
  createInvite(input: {
    decision: UnrecordedAllow;
    id: string;
    actor: ActingManager;
    email: string;
    role: MembershipRole;
    tokenHash: Uint8Array;
    ttlMs: number;
    receiptId: string;
  }): Promise<CreateInviteResult>;
  listInvites(workspaceId: string, limit: number): Promise<InviteRecord[]>;
  revokeInvite(input: {
    decision: UnrecordedAllow;
    id: string;
    actor: ActingManager;
    receiptId: string;
  }): Promise<RevokeInviteResult>;
  peekInvite(tokenHash: Uint8Array): Promise<InvitePeek>;
  acceptInvite(input: AcceptInviteInput): Promise<AcceptInviteResult>;
  /**
   * `total` counts every page. Throws InvalidCursorError for a cursor it did
   * not mint.
   */
  listMembers(
    workspaceId: string,
    query: ListMembersQuery,
  ): Promise<{
    items: MemberRowRecord[];
    next_cursor: string | null;
    total: number;
  }>;
  changeMemberRole(input: {
    decision: UnrecordedAllow;
    userId: string;
    role: MembershipRole;
    actor: ActingManager;
    receiptId: string;
  }): Promise<ChangeRoleResult>;
}
