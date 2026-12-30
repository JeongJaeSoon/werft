/**
 * An OIDC provider people sign in with: one row of settings for the whole
 * installation, one per issuer.
 */
export type LoginProvider = {
  /** Part of the redirect URI registered at the provider. */
  id: string;
  displayName: string;
  issuer: string;
  // What discovery named when it was last checked. A sign-in uses these and
  // never reads discovery itself.
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  userinfoEndpoint: string | null;
  signingAlgs: ("RS256" | "ES256")[];
  issParameterRequired: boolean;
  /** Null until the redirect URI is registered at the provider. */
  clientId: string | null;
  tokenAuthMethod: "client_secret_basic" | "client_secret_post";
  /** Lower-cased; empty restricts nothing. */
  allowedDomains: string[];
  jitRole: "member" | null;
  requireVerifiedEmail: boolean;
  enabled: boolean;
  /** Goes up with every connection or policy change. */
  configRevision: number;
};

/** A stored client secret, never its value. */
export type LoginProviderSecretSummary = {
  last4: string;
  secretVersion: number;
  updatedAt: Date;
};

/** A provider as its owner sees it: the settings and where they stand. */
export type LoginProviderRecord = LoginProvider & {
  pkceAdvertised: boolean;
  discoveryCheckedAt: Date;
  /** The `configRevision` a test sign-in last passed with. */
  testedConfigRevision: number | null;
  testedAt: Date | null;
  /** Goes up with every change; a change names the one it was read at. */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
  clientSecret: LoginProviderSecretSummary | null;
  /** A replacement waiting for a test sign-in; only while the provider is on. */
  pendingClientSecret: LoginProviderSecretSummary | null;
};

/** What discovery named; what a provider row pins. */
export type LoginProviderEndpoints = Pick<
  LoginProvider,
  | "issuer"
  | "authorizationEndpoint"
  | "tokenEndpoint"
  | "jwksUri"
  | "userinfoEndpoint"
  | "signingAlgs"
  | "issParameterRequired"
> & {
  pkceAdvertised: boolean;
  /** Never empty; the first is the default. */
  tokenAuthMethods: LoginProvider["tokenAuthMethod"][];
};

/** The owner making a change, and the receipt it leaves. */
export type LoginProviderAudit = {
  userId: string;
  workspaceId: string;
  receiptId: string;
  /** The request the change came in on, which its decision names too. */
  requestId: string;
};

export type LoginProviderChanges = Partial<
  Pick<
    LoginProvider,
    | "displayName"
    | "clientId"
    | "tokenAuthMethod"
    | "allowedDomains"
    | "jitRole"
    | "requireVerifiedEmail"
  >
>;

/** Which stored secret a test sign-in runs with. */
export type LoginProviderSecretSlot = "current" | "next";

/**
 * The owner's changes to the providers. Every write is one transaction
 * with its receipt; a secret's value goes in and never comes out of here
 * except to the server's own test sign-in.
 */
export interface LoginProviderAdminStore {
  list(): Promise<LoginProviderRecord[]>;
  /** Made off, with what discovery named. */
  create(input: {
    id: string;
    displayName: string;
    endpoints: LoginProviderEndpoints;
    audit: LoginProviderAudit;
  }): Promise<
    | { outcome: "created"; provider: LoginProviderRecord }
    | { outcome: "issuer_taken" }
  >;
  /**
   * `locked`: the provider is on and the change names its client id or
   * client authentication. `stale`: it changed since `ifMatch` was read.
   * `refused`: `refuse` named a problem with who may come in as the rules
   * would stand after the change; it is asked while the row is held, so no
   * other change slips between the question and the write.
   */
  update(input: {
    id: string;
    ifMatch: number;
    changes: LoginProviderChanges;
    refuse?: (
      next: Pick<
        LoginProvider,
        "issuer" | "allowedDomains" | "jitRole" | "requireVerifiedEmail"
      >,
    ) => string | null;
    audit: LoginProviderAudit;
  }): Promise<
    | { outcome: "updated"; provider: LoginProviderRecord }
    | { outcome: "not_found" }
    | { outcome: "locked" }
    | { outcome: "refused"; problem: string }
    | { outcome: "stale"; revision: number }
  >;
  /**
   * Sets who may join on every provider at once: `null` on all of them, or
   * `member` on those with allowed domains, the rest left as they are.
   * `stale`: `read` is not every provider at its revision now, and nothing
   * is written. A provider that changes leaves its own receipt.
   */
  setJitRole(input: {
    jitRole: LoginProvider["jitRole"];
    read: readonly { id: string; revision: number }[];
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "updated" | "stale" }>;
  /** Replaces the pinned endpoints; only while the provider is off. */
  refreshDiscovery(input: {
    id: string;
    endpoints: LoginProviderEndpoints;
    audit: LoginProviderAudit;
  }): Promise<
    | { outcome: "updated"; provider: LoginProviderRecord }
    | { outcome: "not_found" }
    | { outcome: "locked" }
    | { outcome: "issuer_changed" }
  >;
  /**
   * Off: the value becomes the provider's secret. On: it waits as the
   * replacement and sign-ins keep the one they have.
   */
  setClientSecret(input: {
    id: string;
    value: string;
    audit: LoginProviderAudit;
  }): Promise<
    | { outcome: "stored"; provider: LoginProviderRecord }
    | { outcome: "not_found" }
    | { outcome: "no_workspace" }
  >;
  /**
   * The provider with the secret a test sign-in runs with now. `secretId`
   * with `secretVersion` says which stored value it is: a slot that was
   * emptied and filled again starts at version 1 under another id.
   */
  findForTest(id: string): Promise<{
    provider: LoginProvider;
    slot: LoginProviderSecretSlot;
    clientSecret: string | null;
    secretId: string | null;
    secretVersion: number | null;
  } | null>;
  /**
   * Writes down that a test sign-in passed, only if the settings and the
   * secret it ran with are still the ones stored: `stale` otherwise, and
   * nothing is written. A replacement secret that passed becomes the
   * provider's secret here. `refused`: the tester's session no longer
   * lands on an owner of `audit.workspaceId`, or `sessionId` is no longer a live
   * session of theirs; nothing is written either.
   */
  recordTest(input: {
    id: string;
    configRevision: number;
    slot: LoginProviderSecretSlot;
    /** The value the provider just accepted. */
    clientSecret: string;
    /** The web session of `audit.userId` the test was started and finished in. */
    sessionId: string;
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "recorded" | "stale" | "not_found" | "refused" }>;
  /** `not_ready`: the settings as they are have not passed a test sign-in. */
  enable(input: {
    id: string;
    audit: LoginProviderAudit;
  }): Promise<
    | { outcome: "enabled"; provider: LoginProviderRecord }
    | { outcome: "not_found" }
    | { outcome: "not_ready" }
  >;
  /** Turns it off and ends the sessions made through it. */
  disable(input: { id: string; audit: LoginProviderAudit }): Promise<
    | {
        outcome: "disabled";
        provider: LoginProviderRecord;
        sessionsRevoked: number;
      }
    | { outcome: "not_found" }
    /**
     * The last one on while passwords are closed: nobody but the primary
     * owner could sign in. Passwords are turned on first.
     */
    | { outcome: "last_provider" }
  >;
  /** Only a provider that is off; its secrets go with it. */
  delete(input: {
    id: string;
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "deleted" | "not_found" | "enabled" }>;
  /**
   * What a sign-in by this external account would meet, without making
   * anything: it is connected to a user who may sign in (`linked`), or an
   * owner took it for the account of one (`theirs`), or its address has an account it would be linked to once the address is
   * verified (`linkable`) or could not be (`account_exists`), or the user or
   * account it leads to is turned off or in no workspace (`refused`), or
   * none of these.
   */
  previewEntry(input: {
    issuer: string;
    subject: string;
    accountId?: string | null;
    email: string | null;
  }): Promise<LoginProviderEntryPreview>;
}

export type LoginProviderEntryPreview =
  | "linked"
  | "theirs"
  | "linkable"
  | "account_exists"
  | "refused"
  | "none";

export interface LoginProviderStore {
  /** The providers that are turned on, oldest first. */
  listEnabled(): Promise<{ id: string; displayName: string }[]>;
  /**
   * The provider with its client secret, for the server's own calls to it.
   * The secret is null when none is stored or the stored one does not open.
   */
  findForSignIn(
    id: string,
  ): Promise<{ provider: LoginProvider; clientSecret: string | null } | null>;
}
