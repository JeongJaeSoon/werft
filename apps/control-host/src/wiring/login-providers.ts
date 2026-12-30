import {
  createPostgresLoginDirectoryAdminStore,
  createPostgresLoginDirectoryStore,
  createPostgresLoginProviderAdminStore,
  createPostgresLoginProviderStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { AuthorizationPolicy, SecretBox } from "@werft-ai/platform";
import type { ApiRouter } from "../api/app.ts";
import {
  checkDirectories,
  createGoogleDirectory,
} from "../api/google-directory.ts";
import { createLoginDirectoryAdmin } from "../api/login-directory-admin.ts";
import { createProviderAdmin } from "../api/provider-admin.ts";
import { createProviderLogin } from "../api/provider-login.ts";
import { registerLoginDirectoryRoutes } from "../api/routes/access-control/login-directories.ts";
import { registerLoginProviderRoutes } from "../api/routes/access-control/login-providers.ts";
import { registerScimRoutes } from "../api/routes/access-control/scim.ts";
import type { wireOutbound } from "./outbound.ts";

const LOOK_EVERY_MS = 60_000;

/**
 * Signing in through a provider, and following its accounts. Providers are
 * settings rows; nothing about them is read from the environment. The redirect
 * URIs are built on CONSOLE_ORIGIN itself.
 */
export function wireLoginProviders(
  db: Database,
  box: SecretBox,
  deps: {
    authorization: AuthorizationPolicy;
    flowKey: Buffer;
    outbound: ReturnType<typeof wireOutbound>["oidc"];
    logger: StructuredLogger;
  },
) {
  const { authorization, flowKey, outbound, logger } = deps;
  const { consoleOrigin } = outbound;
  const providers = createPostgresLoginProviderStore(db, box);
  const adminStore = createPostgresLoginProviderAdminStore(db, box);
  const login = createProviderLogin({
    providers,
    admin: adminStore,
    flowKey,
    ...outbound,
  });
  const store = createPostgresLoginDirectoryStore(db, box);
  const google = createGoogleDirectory(outbound);
  const checkNow = () => void checkDirectories({ store, google, logger });
  setInterval(checkNow, LOOK_EVERY_MS).unref();
  return {
    login,
    directories: store,
    /** Ahead of the login the API asks for: a provider calls with its token. */
    registerPublicRoutes: (router: ApiRouter) =>
      registerScimRoutes(router, { store, consoleOrigin, logger }),
    registerRoutes(router: ApiRouter) {
      registerLoginProviderRoutes(
        router,
        createProviderAdmin({
          authorization,
          store: adminStore,
          login,
          ...outbound,
        }),
      );
      registerLoginDirectoryRoutes(
        router,
        createLoginDirectoryAdmin({
          authorization,
          store: createPostgresLoginDirectoryAdminStore(db, box),
          directories: store,
          providers,
          google,
          checkNow,
          flowKey,
          consoleOrigin,
          logger,
        }),
      );
    },
  };
}
