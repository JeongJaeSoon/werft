import { createPostgresAuthAttemptStore, type Database } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretBox } from "@werft-ai/platform";
import type { ApiSettings } from "../api/api-settings.ts";
import { AuthAttemptKeys } from "../api/auth-attempts.ts";
import { PasswordChecks } from "../api/password-checks.ts";

/**
 * The password checks and the keys of the sign-in cookies. The keys are read
 * once and held: signing in with a password asks for no key again.
 */
export async function wireSignIn(
  db: Database,
  box: SecretBox,
  { clientIpHeader, rules }: ApiSettings["signIn"],
  logger: StructuredLogger,
) {
  const [attemptKey, flowKey, linkKey] = await Promise.all([
    box.useKey("auth-attempt-keys"),
    box.useKey("login-flow-cookie"),
    box.useKey("account-link-cookie"),
  ]);
  if (clientIpHeader === undefined) {
    logger.warn(
      "CLIENT_IP_HEADER is not set: per-network sign-in limits count the socket peer and skip loopback and private peers",
    );
  }
  return {
    flowKey,
    linkKey,
    // Every replica counts in the same table under the same derived key.
    passwords: new PasswordChecks({
      store: createPostgresAuthAttemptStore(db),
      keys: new AuthAttemptKeys(attemptKey),
      rules,
      logger,
      ...(clientIpHeader === undefined ? {} : { clientIpHeader }),
    }),
  };
}
