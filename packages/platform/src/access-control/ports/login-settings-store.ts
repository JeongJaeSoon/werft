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
  /** Null only on an installation that has never had one. */
  emergencyAdmin: {
    userId: string;
    email: string;
    displayName: string;
    /** Still an owner who can sign in with a password. */
    eligible: boolean;
  } | null;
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
  /** No provider is on: nobody but the emergency admin could come in. */
  | { outcome: "no_provider" }
  /** None is named, or the one named can no longer sign in with a password. */
  | { outcome: "no_emergency_admin" }
  /** The owner asking would not get back in: no provider account, not the emergency admin. */
  | { outcome: "locks_out_actor" };

export type SetEmergencyAdminResult =
  | {
      outcome: "changed";
      settings: LoginSettingsRecord;
      /** The former emergency admin's password sessions, under `emergency_only`. */
      sessionsRevoked: number;
    }
  | { outcome: "unchanged"; settings: LoginSettingsRecord }
  /** Not a live owner of the workspace with a password. */
  | { outcome: "not_eligible" }
  /**
   * Under `emergency_only`: the owner asking is the one being replaced and
   * has no provider account to come back with.
   */
  | { outcome: "locks_out_actor" };

/** The installation's password switch and its emergency admin. */
export interface LoginSettingsStore {
  read(): Promise<LoginSettingsRecord>;
  /**
   * The workspace's owners setEmergencyAdmin would take, oldest membership
   * first, at most 100.
   */
  emergencyAdminCandidates(
    workspaceId: string,
  ): Promise<{ userId: string; email: string; displayName: string }[]>;
  /** Whether the user has an account of a provider that is on. */
  hasProviderAccount(userId: string): Promise<boolean>;
  /**
   * `emergency_only` ends, in the same transaction, the password sessions
   * of everyone but the emergency admin.
   */
  setPasswordLogin(input: {
    value: PasswordLogin;
    audit: LoginSettingsAudit;
  }): Promise<SetPasswordLoginResult>;
  /** Names another owner; the designation is replaced, never cleared. */
  setEmergencyAdmin(input: {
    userId: string;
    audit: LoginSettingsAudit;
  }): Promise<SetEmergencyAdminResult>;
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
