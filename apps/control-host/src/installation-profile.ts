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
