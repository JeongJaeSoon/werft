import { connectionPassword } from "@werft-ai/db/pool";

/**
 * What kind of installation this is: `INSTALLATION_PROFILE` is `production`
 * (default) or `test`. A setting that trades a production guarantee for an
 * easier trial is accepted only on `test`, and says so where it is read.
 */
export type InstallationProfile = "production" | "test";

export function installationProfileFromEnv(
  environment: Readonly<Record<string, string | undefined>>,
): InstallationProfile {
  const value = environment.INSTALLATION_PROFILE?.trim();
  if (value === undefined || value === "" || value === "production") {
    return "production";
  }
  if (value === "test") return "test";
  throw new Error(
    `INSTALLATION_PROFILE must be "production" (default) or "test", not ${value}`,
  );
}

/**
 * The values infra/compose.core.yml falls back to. They are public, so on any
 * installation that runs them whatever reaches the compose network can ask
 * the egress authorizer for the catalog's credentials, or read and write the
 * database's rows as the apps' role.
 */
export const COMPOSE_DEFAULT_SECRETS = {
  egressAuthorizerToken: "local-egress-authorizer-token-0123456789",
  appDatabasePassword: "dev-app",
} as const;

/**
 * The api's profile. A production api refuses to start on a value
 * compose.core.yml ships, read as pg reads it. Says what to change, never
 * the value.
 */
export function apiInstallationProfile(
  environment: Readonly<Record<string, string | undefined>>,
): InstallationProfile {
  const profile = installationProfileFromEnv(environment);
  if (profile === "test") return profile;
  const problems: string[] = [];
  if (
    environment.EGRESS_AUTHORIZER_TOKEN ===
    COMPOSE_DEFAULT_SECRETS.egressAuthorizerToken
  ) {
    problems.push(
      "EGRESS_AUTHORIZER_TOKEN is the compose file's public default: set a random value of your own (openssl rand -hex 24) for api and egress-proxy",
    );
  }
  if (
    environment.EGRESS_AUTHORIZER_TOKEN_PREVIOUS ===
    COMPOSE_DEFAULT_SECRETS.egressAuthorizerToken
  ) {
    problems.push(
      "EGRESS_AUTHORIZER_TOKEN_PREVIOUS is the compose file's public default: remove it, and restart api and egress-proxy together",
    );
  }
  const url = environment.DATABASE_URL;
  if (
    [
      url === undefined ? undefined : connectionPassword(url),
      environment.PGPASSWORD,
    ].includes(COMPOSE_DEFAULT_SECRETS.appDatabasePassword)
  ) {
    problems.push(
      "the database password (DATABASE_URL or PGPASSWORD) is the compose file's public default: set POSTGRES_APP_PASSWORD to a random value of your own (openssl rand -hex 16) and start migrate again, which sets it on the apps' role",
    );
  }
  if (problems.length === 0) return profile;
  throw new Error(
    `Refusing to start on a known default secret (a test stack sets INSTALLATION_PROFILE=test instead): ${problems.join("; ")}`,
  );
}

/**
 * Stops a production installation that has a test stack's setting: each
 * points Werft at a fake or takes away isolation. On `test` the caller warns
 * as before. Names only, never a value.
 */
export function refuseTestOnlyInProduction(
  environment: Readonly<Record<string, string | undefined>>,
  inUse: readonly string[],
): void {
  if (inUse.length === 0) return;
  if (installationProfileFromEnv(environment) === "test") return;
  throw new Error(
    `${inUse.join(", ")} ${inUse.length === 1 ? "is" : "are"} for test stacks only and this installation is production (INSTALLATION_PROFILE): remove ${inUse.length === 1 ? "it" : "them"} from its configuration`,
  );
}
