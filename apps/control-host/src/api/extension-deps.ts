import {
  createPostgresExtensionBundleStore,
  createPostgresSkillDefaultInstallStore,
  type Database,
} from "@werft-ai/db";
import type { SessionExtensionsDeps } from "@werft-ai/platform";
import { installedRuntimes } from "./catalog-config.ts";

/**
 * What resolves a session's bundles and checks an agent's bundles against the
 * runtime a release activates it on. Every service that creates sessions or
 * activates releases takes it, the operator CLIs included: a path without it
 * would activate what the API refuses.
 */
export function extensionDepsFor(db: Database): SessionExtensionsDeps {
  return {
    store: createPostgresExtensionBundleStore(db),
    skillCalling: (kind) => installedRuntimes.skillCalling(kind),
  };
}

/** The stores the skills service reads and writes. */
export function skillStoresFor(db: Database) {
  return {
    store: createPostgresExtensionBundleStore(db),
    defaultInstalls: createPostgresSkillDefaultInstallStore(db),
  };
}
