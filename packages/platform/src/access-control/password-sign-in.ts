import {
  BootstrapDoneError,
  type BootstrapInput,
  type BootstrapResult,
  type ConsumePasswordResetInput,
  type ConsumePasswordResetResult,
  type IdentityStore,
  type IdentityUser,
  type LiveMembership,
  SetupLinkEmailMismatchError,
  SetupLinkInvalidError,
} from "./ports/identity-store.ts";
import type { LoginSettingsStore } from "./ports/login-settings-store.ts";

/** Runs one storage read or write; the host turns an outage into its own error. */
export type StorageCall = <T>(work: () => Promise<T>) => Promise<T>;

export interface PasswordHashes {
  hash(password: string): Promise<string>;
  /** False when there is no stored hash, after the same work as a check. */
  verify(password: string, storedHash: string | null): Promise<boolean>;
}

export type PasswordLoginCheck = {
  found: IdentityUser | null;
  verified: boolean;
  live: LiveMembership | null;
};

export type CurrentPasswordCheck = {
  found: IdentityUser | null;
  verified: boolean;
};

export type BootstrapOutcome =
  | ({ outcome: "done" } & BootstrapResult)
  /** The loser of two requests with one link: the winner made the owner. */
  | { outcome: "already_done" }
  /** Expired, or replaced by a newer link, since it was checked. */
  | { outcome: "link_invalid" }
  /** The link stays live: the operator issued it for one address. */
  | { outcome: "email_mismatch" };

/**
 * Whether a password is of no use to this user now (null: no such account):
 * passwords are closed and they are not the one who still signs in with one.
 * Read without a lock, before the password decides anything, so that while
 * passwords are closed a right one and a wrong one take the same road. The transaction
 * that makes the session reads the rule again under its lock.
 */
export async function passwordClosedTo(
  loginSettings: Pick<LoginSettingsStore, "read"> | undefined,
  userId: string | null,
  storage: StorageCall,
): Promise<boolean> {
  if (!loginSettings) return false;
  const { passwordLogin, emergencyLogin } = await storage(() =>
    loginSettings.read(),
  );
  return (
    passwordLogin === "emergency_only" &&
    (userId === null || emergencyLogin.userId !== userId)
  );
}

/**
 * What a login may open a session with. Null fails like a wrong password,
 * a user with no live workspace included.
 */
export function passwordLoginAccepted({
  found,
  verified,
  live,
}: PasswordLoginCheck): {
  user: IdentityUser;
  membership: LiveMembership;
  verifiedPasswordHash: string;
} | null {
  if (!found || !verified || !live || found.passwordHash === null) {
    return null;
  }
  return {
    user: found,
    membership: live,
    verifiedPasswordHash: found.passwordHash,
  };
}

/**
 * The hash the signed-in user's current password matched, for the store to
 * confirm it has not changed since. Null: the password is refused.
 */
export function currentPasswordAccepted(
  { found, verified }: CurrentPasswordCheck,
  userId: string,
): string | null {
  if (
    !found ||
    found.id !== userId ||
    found.passwordHash === null ||
    !verified
  ) {
    return null;
  }
  return found.passwordHash;
}

/** Password sign-in, first install and password reset, judged on the stores. */
export class PasswordSignIn {
  constructor(
    private readonly deps: {
      identity: Pick<
        IdentityStore,
        | "bootstrap"
        | "consumePasswordReset"
        | "findLiveMembership"
        | "findUserForLogin"
        | "setupLinkIsLive"
      >;
      loginSettings: Pick<LoginSettingsStore, "read"> | undefined;
      hashes: PasswordHashes;
      storage: StorageCall;
    },
  ) {}

  /** The work of one login guess; `passwordLoginAccepted` reads its answer. */
  async check(email: string, password: string): Promise<PasswordLoginCheck> {
    const { identity, hashes, storage } = this.deps;
    const found = await storage(() => identity.findUserForLogin(email));
    const closed = await passwordClosedTo(
      this.deps.loginSettings,
      found?.id ?? null,
      storage,
    );
    // The hash is checked either way and, while passwords are closed to
    // this person, its answer dropped: right or wrong, the request does
    // the same work and ends the same way.
    const verified =
      (await hashes.verify(password, found?.passwordHash ?? null)) && !closed;
    const live =
      verified && found
        ? await storage(() => identity.findLiveMembership(found.id))
        : null;
    return { found, verified, live };
  }

  /** The work of one current-password guess; `currentPasswordAccepted` reads it. */
  async checkCurrent(
    email: string,
    password: string,
  ): Promise<CurrentPasswordCheck> {
    const { identity, hashes, storage } = this.deps;
    const found = await storage(() => identity.findUserForLogin(email));
    const verified = await hashes.verify(password, found?.passwordHash ?? null);
    return { found, verified };
  }

  setupLinkIsLive(tokenHash: Uint8Array): Promise<boolean> {
    return this.deps.storage(() =>
      this.deps.identity.setupLinkIsLive(tokenHash),
    );
  }

  async bootstrap(
    input: Omit<BootstrapInput, "passwordHash">,
    password: string,
  ): Promise<BootstrapOutcome> {
    const { identity, hashes, storage } = this.deps;
    try {
      const passwordHash = await hashes.hash(password);
      const result = await storage(() =>
        identity.bootstrap({ ...input, passwordHash }),
      );
      return { outcome: "done", ...result };
    } catch (error) {
      if (error instanceof BootstrapDoneError) {
        return { outcome: "already_done" };
      }
      if (error instanceof SetupLinkInvalidError) {
        return { outcome: "link_invalid" };
      }
      if (error instanceof SetupLinkEmailMismatchError) {
        return { outcome: "email_mismatch" };
      }
      throw error;
    }
  }

  async resetPassword(
    input: Omit<ConsumePasswordResetInput, "passwordHash">,
    password: string,
  ): Promise<ConsumePasswordResetResult> {
    const { identity, hashes, storage } = this.deps;
    const passwordHash = await hashes.hash(password);
    return storage(() =>
      identity.consumePasswordReset({ ...input, passwordHash }),
    );
  }
}
