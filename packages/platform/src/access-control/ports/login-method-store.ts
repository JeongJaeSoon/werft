import type { MembershipRole } from "./identity-store.ts";
import type { LinkProof, ReauthProof, ReauthRefusal } from "./reauth-proof.ts";

/** The provider a flow ran against, as the callback read it. */
type FlowProvider = { id: string; configRevision: number };

/** The external account a flow ended in. */
type ExternalAccount = {
  issuer: string;
  subject: string;
  /** The account's id at the provider where it is not the subject (`accountIdOf`). */
  accountId?: string | null;
  /**
   * The address, only when the provider vouches the person owns it. Kept
   * on the link as a record. An invite's sign-up joins the account that has
   * the invited address only when this is that address.
   */
  vouchedEmail: string | null;
};

/** A sign-up by invite token through a provider. */
export type InviteSignUpInput = ExternalAccount & {
  provider: FlowProvider;
  /** The one invite the flow was started with. */
  inviteId: string;
  /** What the provider calls the person; null falls back to the invite's address. */
  name: string | null;
  newUserId: string;
  newLoginMethodId: string;
  receiptId: string;
  /** The HTTP request of the provider's callback, for the receipt. */
  requestId: string;
  session: {
    id: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  };
};

export type InviteSignUpResult =
  | {
      outcome: "signed_in";
      /**
       * `invite`: a new account. `verified_email`: the invite's address had
       * an account, the provider vouched for that address, and the external
       * account was linked to it; the invite stays unspent.
       */
      via: "invite" | "verified_email";
      userId: string;
      workspaceId: string;
      role: MembershipRole;
      expiresAt: Date;
    }
  /** Expired, used or revoked, whoever the external account is. */
  | { outcome: "invite_gone" }
  /** The external account is somebody's already. */
  | { outcome: "already_linked" }
  /**
   * The invite's address has an account this external account cannot be
   * linked to; nothing is joined to it.
   */
  | { outcome: "link_required" }
  /** As a sign-in answers it. */
  | { outcome: "address_held" }
  /** As of a sign-in; answered as `invite_gone`, and the invite is unspent. */
  | { outcome: "listed_as_member" }
  | { outcome: "provider_off" };

/** Linking an external account to the user of a live session. */
export type LinkLoginMethodInput = ExternalAccount & {
  provider: FlowProvider;
  userId: string;
  /** The session the link was started from; it must still be live. */
  sessionId: string;
  proof: LinkProof;
  workspaceId: string;
  newLoginMethodId: string;
  /** The HTTP request of the provider's callback, for the receipt. */
  requestId: string;
};

export type LinkLoginMethodResult =
  | { outcome: "linked"; loginMethodId: string; confirmed: boolean }
  | { outcome: ReauthRefusal }
  | { outcome: "provider_off" }
  | { outcome: "session_gone" }
  /** The external account is linked already, to this user or another. */
  | { outcome: "already_linked" }
  /** The user has another account of this issuer linked. */
  | { outcome: "issuer_linked" };

/** The first password of an account that has none, set by its own person. */
export type CreatePasswordInput = {
  userId: string;
  workspaceId: string;
  passwordHash: string;
  newLoginMethodId: string;
  /** What showed that they are there now: without a password, the provider. */
  proof: ReauthProof;
  requestId: string;
};

export type CreatePasswordResult = {
  /** `not_owner`: only the workspace's owners make their first one here. */
  outcome: "created" | ReauthRefusal | "has_password" | "not_owner";
};

export type LoginMethodRecord = {
  id: string;
  kind: "password" | "oidc";
  /** The provider of an external method, when one with its issuer exists. */
  provider: { id: string; displayName: string; enabled: boolean } | null;
  issuer: string | null;
  emailAtLink: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  /** Whether the user can sign in with it now. */
  usable: boolean;
  /** False: it signs the user in, and proves nothing else of them. */
  confirmed: boolean;
  /** Whether the session that asks was signed in with it. */
  current: boolean;
  /** Whether the user's photo came from this account. */
  photoSource: boolean;
};

export type LoginMethodsRecord = {
  methods: LoginMethodRecord[];
  /** Providers that are on and that the user has no account of. */
  linkable: { id: string; displayName: string }[];
};

export type UnlinkLoginMethodInput = {
  userId: string;
  /**
   * The session that asks. Read again under the user's lock: it must still
   * be live (else `session_gone`) and no older than `maxAgeMs` (else
   * `session_too_old`).
   */
  sessionId: string;
  maxAgeMs: number;
  loginMethodId: string;
  workspaceId: string;
  receiptId: string;
  requestId: string;
};

export type UnlinkLoginMethodResult =
  | { outcome: "unlinked"; sessionsRevoked: number }
  /** The asking session ended, or its user was disabled, before the lock. */
  | { outcome: "session_gone" }
  /** The asking session is live but grew older than `maxAgeMs` in the wait. */
  | { outcome: "session_too_old" }
  | { outcome: "not_found" }
  /**
   * The asking session was signed in with an unconfirmed way to sign in,
   * which takes away itself alone.
   */
  | { outcome: "method_unconfirmed" }
  /** Nothing the user could sign in with would be left. */
  | { outcome: "last_method" }
  /** While passwords are closed, whoever still signs in with one keeps it. */
  | { outcome: "emergency_login" };

/** How the person in a session shows they are there. */
export type ReauthMethod =
  | { kind: "password" }
  /** `confirmed`: whether signing in with it proves more than a sign-in. */
  | { kind: "provider"; providerId: string; confirmed: boolean };

/** `method`: the provider's name, null for the password. */
export type LoginMethodChange = {
  at: Date;
  change: "linked" | "unlinked";
  method: string | null;
};

/** How people come to have, and stop having, ways to sign in. */
export interface LoginMethodStore {
  /**
   * The invite a token names, when it can still be redeemed. Says what a
   * password accept says of the same token; the sign-up reads it again.
   */
  inviteForSignUp(
    tokenHash: Uint8Array,
  ): Promise<
    | { outcome: "pending"; inviteId: string }
    | { outcome: "expired" | "used" | "unknown" }
  >;
  signUpWithInvite(input: InviteSignUpInput): Promise<InviteSignUpResult>;
  /**
   * Whether this live session of this user was made no longer ago than
   * `maxAgeMs`, on the database clock. A link may start only from one.
   */
  sessionIsFresh(input: {
    sessionId: string;
    userId: string;
    maxAgeMs: number;
  }): Promise<boolean>;
  /**
   * A password whenever the account has one, else the provider the session
   * was signed in with. Null when the session or that provider is gone.
   */
  reauthMethod(input: {
    sessionId: string;
    userId: string;
  }): Promise<ReauthMethod | null>;
  /**
   * Why `link` would refuse this proof, so a person hears it before they
   * leave for the next provider; null when it would not. `link` asks again.
   */
  linkProofRefusal(input: {
    userId: string;
    proof: LinkProof;
  }): Promise<ReauthRefusal | null>;
  link(input: LinkLoginMethodInput): Promise<LinkLoginMethodResult>;
  /**
   * While passwords are closed, the primary owner becomes the one who signs in
   * with one as they set theirs.
   */
  createPassword(input: CreatePasswordInput): Promise<CreatePasswordResult>;
  list(userId: string, sessionId: string): Promise<LoginMethodsRecord>;
  unlink(input: UnlinkLoginMethodInput): Promise<UnlinkLoginMethodResult>;
  /**
   * The ways to sign in connected to this person's account or removed from it
   * after `since`, in this workspace, newest first.
   */
  changes(
    workspaceId: string,
    userId: string,
    since: Date,
  ): Promise<LoginMethodChange[]>;
}
