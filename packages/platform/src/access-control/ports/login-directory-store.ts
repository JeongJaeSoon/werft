import type { DirectoryBrokenReason, DirectoryKind } from "@werft-ai/contracts";
import type {
  LoginProvider,
  LoginProviderAudit,
} from "./login-provider-store.ts";

/** An account's SCIM attributes Werft keeps to answer the provider with. */
export type DirectoryProfile = {
  displayName?: string;
  name?: Partial<
    Record<"formatted" | "givenName" | "familyName", string | undefined>
  >;
  emails?: { value: string; type?: string; primary?: boolean }[];
};

/** What a SCIM service says of an account. */
export type DirectoryAccount = {
  externalId: string | null;
  userName: string;
  profile: DirectoryProfile;
  /** The account's own addresses, lower-cased. */
  addresses: string[];
  /** Null while the service has not said: it turns nobody on or off. */
  active: boolean | null;
};

/** An account as the provider's list has it. */
export type DirectoryPerson = Omit<DirectoryAccount, "addresses"> & {
  id: string;
  createdAt: Date;
  updatedAt: Date;
};

/** An account as Google lists it. */
export type GoogleAccount = {
  id: string;
  /** Its own address and that address's aliases, lower-cased. */
  addresses: string[];
  /** Neither suspended, archived nor deleted. */
  active: boolean;
  deleted: boolean;
};

export type LoginDirectoryRecord = {
  kind: DirectoryKind;
  connectedAt: Date;
  accountEmail: string | null;
  heardAt: Date | null;
  broken: { since: Date; reason: DirectoryBrokenReason } | null;
  /** Null once what the provider says changes people's access. */
  toConfirm: { userId: string; displayName: string }[] | null;
};

type Refused = { outcome: "not_found" | "provider_off" };

/** The primary owner's side of following a sign-in provider. */
export interface LoginDirectoryAdminStore {
  /** The provider and how it is followed; null when there is none by the id. */
  find(providerId: string): Promise<{
    provider: Pick<LoginProvider, "id" | "issuer" | "enabled">;
    directory: LoginDirectoryRecord | null;
  } | null>;
  /**
   * The members who are in and, once the provider is deleted, have to connect
   * an account at another themselves. `stuck`: nothing else lets them in.
   */
  toConnectOnceDeleted(
    providerId: string,
  ): Promise<
    { userId: string; displayName: string; email: string; stuck: boolean }[]
  >;
  /** Follows a SCIM provider, or gives one followed already a new token. */
  setScimToken(input: {
    providerId: string;
    tokenHash: Uint8Array;
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "stored" } | Refused>;
  /**
   * Follows Google with an administrator's consent. One connected again to the
   * same company acts on what it hears as it did; a first one, or another
   * company's, waits for `confirm`.
   */
  connectGoogle(input: {
    providerId: string;
    accountEmail: string;
    /** Google's id of the company the consent is for. */
    companyId: string;
    refreshToken: string;
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "stored" } | Refused>;
  /**
   * Lets what the first check found change people's access. `changed`: those
   * off now are not all among `userIds`, and nobody was changed.
   */
  confirm(input: {
    providerId: string;
    userIds: readonly string[];
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "confirmed" | "changed" } | Refused>;
  /** Stops following the provider. Nobody's access changes. */
  disconnect(input: {
    providerId: string;
    audit: LoginProviderAudit;
  }): Promise<{ outcome: "disconnected" | "not_found" }>;
}

/** What a provider says of its accounts, and what it does to their members. */
export interface LoginDirectoryStore {
  /**
   * Whether the token is the provider's, noting that it called. False for any
   * other token, and while the provider is off or not followed.
   */
  scimCaller(providerId: string, tokenHash: Uint8Array): Promise<boolean>;
  listPeople(input: {
    providerId: string;
    filter: { by: "userName" | "externalId"; value: string } | null;
    offset: number;
    limit: number;
  }): Promise<{ people: DirectoryPerson[]; total: number }>;
  findPerson(providerId: string, id: string): Promise<DirectoryPerson | null>;
  /** `taken`: another account of the provider has the user name. */
  addPerson(
    providerId: string,
    account: DirectoryAccount,
  ): Promise<DirectoryPerson | "taken" | "not_found">;
  /** `change` is given the account as it stands, locked. */
  changePerson(
    providerId: string,
    id: string,
    change: (person: DirectoryPerson) => DirectoryAccount,
  ): Promise<DirectoryPerson | "taken" | "not_found">;
  removePerson(providerId: string, id: string): Promise<boolean>;

  /** Takes the next Google check that is due, or null. */
  claimCheck(): Promise<{
    provider: LoginProvider;
    companyId: string | null;
    clientSecret: string | null;
    refreshToken: string | null;
  } | null>;
  /**
   * Every account of a check that read them all; not taken once the provider
   * is connected to a company other than the one the check was claimed for.
   */
  heardAccounts(
    providerId: string,
    companyId: string | null,
    accounts: readonly GoogleAccount[],
  ): Promise<void>;
  /** A check that did not; the owners are told once it is broken by it. */
  checkFailed(
    providerId: string,
    companyId: string | null,
    reason: DirectoryBrokenReason,
  ): Promise<void>;

  /** Acts on what was heard and not yet acted on; of how many accounts. */
  actOnNews(): Promise<number>;

  /**
   * Tells the owners that somebody signed in at the provider with an address
   * that stays with another account here: once, until whoever has that account
   * is let back in.
   */
  addressHeld(signIn: { issuer: string; address: string }): Promise<void>;
}
