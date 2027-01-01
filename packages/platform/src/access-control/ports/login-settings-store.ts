import type {
  ApplyCredentialLifetimesResponse,
  CredentialLifetimeApplyPreview,
  CredentialLifetimes,
  UpdateCredentialLifetimesRequest,
} from "@werft-ai/contracts";

/** Who may sign in with a password. */
export type PasswordLogin = "on" | "emergency_only";

export type LoginSettingsRecord = {
  passwordLogin: PasswordLogin;
  /**
   * Who signs in with a password while passwords are closed: the primary
   * owner, or the one an upgrade found named until the primary owner has a
   * password. Null only before there is a primary owner.
   */
  emergencyLogin: {
    userId: string | null;
    email: string | null;
    /** The primary owner can sign in with a password now. */
    ready: boolean;
    /** The primary owner's sign-ins are blocked. */
    blocked: boolean;
  };
  /** How many providers are on. */
  enabledProviders: number;
};

/** The owner making a change, and the receipt it leaves. */
export type LoginSettingsAudit = {
  userId: string;
  workspaceId: string;
  receiptId: string;
  /** The request the change came in on, which its decision names too. */
  requestId: string;
};

export type SetPasswordLoginResult =
  | {
      outcome: "changed";
      settings: LoginSettingsRecord;
      sessionsRevoked: number;
    }
  | { outcome: "unchanged"; settings: LoginSettingsRecord }
  /** No provider is on: nobody but the primary owner could come in. */
  | { outcome: "no_provider" }
  /** The primary owner, who asks, could not sign in with a password. */
  | { outcome: "no_password" };

/** The installation's password switch. */
export interface LoginSettingsStore {
  read(): Promise<LoginSettingsRecord>;
  /**
   * `emergency_only` ends, in the same transaction, the password sessions
   * of everyone but the primary owner, who asks.
   */
  setPasswordLogin(input: {
    value: PasswordLogin;
    audit: LoginSettingsAudit;
  }): Promise<SetPasswordLoginResult>;
  /** The most days a sign-in and each kind of API key may live. */
  readCredentialLifetimes(): Promise<CredentialLifetimes>;
  /**
   * Changes the kinds named and answers all of them as they then stand. The
   * `set_credential_lifetimes` receipt commits with it, a change to the
   * values already stored included. No key or session row is written: a
   * key's maximum is put on keys issued afterwards.
   */
  setCredentialLifetimes(input: {
    change: UpdateCredentialLifetimesRequest;
    audit: LoginSettingsAudit;
  }): Promise<CredentialLifetimes>;
  /** What `applyCredentialLifetimes` would move in this workspace now. */
  previewCredentialLifetimeApply(
    workspaceId: string,
  ): Promise<CredentialLifetimeApplyPreview>;
  /**
   * Gives every live personal and agent key of the audit's workspace that
   * has no expiry one API_KEY_APPLY_GRACE_DAYS out, and marks it applied, for
   * each kind that has a maximum. Keys with an expiry, revoked keys and key
   * CLI keys stay as they are. The `apply_credential_lifetimes` receipt
   * commits with it when a key moved.
   */
  applyCredentialLifetimes(
    audit: LoginSettingsAudit,
  ): Promise<ApplyCredentialLifetimesResponse>;
}
