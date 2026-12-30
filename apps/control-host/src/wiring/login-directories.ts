import {
  createPostgresLoginDirectoryAdminStore,
  createPostgresLoginDirectoryStore,
  createPostgresLoginProviderStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { AuthorizationPolicy, SecretBox } from "@werft-ai/platform";
import {
  checkDirectories,
  createGoogleDirectory,
} from "../api/google-directory.ts";
import { createLoginDirectoryAdmin } from "../api/login-directory-admin.ts";
import type { wireOutbound } from "./outbound.ts";

const LOOK_EVERY_MS = 60_000;

/** Following the sign-in providers' accounts: the SCIM door and Google's checks. */
export function wireLoginDirectories(
  db: Database,
  box: SecretBox,
  deps: {
    authorization: AuthorizationPolicy;
    flowKey: Buffer;
    outbound: ReturnType<typeof wireOutbound>["oidc"];
    logger: StructuredLogger;
  },
) {
  const { outbound, logger } = deps;
  const store = createPostgresLoginDirectoryStore(db, box);
  const google = createGoogleDirectory(outbound);
  const checkNow = () => void checkDirectories({ store, google, logger });
  setInterval(checkNow, LOOK_EVERY_MS).unref();
  return {
    scim: { store, consoleOrigin: outbound.consoleOrigin, logger },
    admin: createLoginDirectoryAdmin({
      authorization: deps.authorization,
      store: createPostgresLoginDirectoryAdminStore(db, box),
      directories: store,
      providers: createPostgresLoginProviderStore(db, box),
      google,
      checkNow,
      flowKey: deps.flowKey,
      consoleOrigin: outbound.consoleOrigin,
      logger,
    }),
  };
}
