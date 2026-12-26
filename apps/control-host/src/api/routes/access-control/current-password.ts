import type { StructuredLogger } from "@werft-ai/observability";
import {
  currentPasswordAccepted,
  type IdentityStore,
  type LoginSettingsStore,
  PasswordSignIn,
  SessionServiceError,
} from "@werft-ai/platform";
import { hashPassword, verifyPassword } from "../../auth.ts";
import type { ClientNetwork } from "../../client-address.ts";
import type { PasswordChecks } from "../../password-checks.ts";
import { storageMapped } from "../errors.ts";

interface SignInDeps {
  identity: IdentityStore;
  loginSettings?: Pick<LoginSettingsStore, "read">;
}

export function passwordSignIn(deps: SignInDeps): PasswordSignIn {
  return new PasswordSignIn({
    identity: deps.identity,
    loginSettings: deps.loginSettings,
    hashes: { hash: hashPassword, verify: verifyPassword },
    storage: storageMapped,
  });
}

/**
 * The signed-in user's current password, checked like a login: the same
 * per-email failure window and the same hashing gate. Returns the hash it
 * matched, for the store to confirm it has not changed since.
 */
export async function reauthenticate(
  deps: SignInDeps & {
    passwords: PasswordChecks;
    logger?: StructuredLogger | undefined;
  },
  who: { userId: string; email: string },
  password: string,
  client: ClientNetwork | null,
): Promise<string> {
  const { value, reservation } = await deps.passwords.guess(
    who.email,
    client,
    () => passwordSignIn(deps).checkCurrent(who.email, password),
  );
  const passwordHash = currentPasswordAccepted(value, who.userId);
  if (passwordHash === null) {
    deps.logger?.warn("Password check failed", { user_id: who.userId });
    throw new SessionServiceError("FORBIDDEN", "Current password is incorrect");
  }
  await reservation.succeeded();
  return passwordHash;
}
