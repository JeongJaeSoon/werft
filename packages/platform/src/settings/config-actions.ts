import {
  INSTALLATION_CONFIG,
  type InstallationConfigKey,
} from "@werft-ai/contracts";
import {
  type RoleAction,
  SessionServiceError,
} from "../access-control/index.ts";

/** A mixed save needs every action. Even an empty one returns the admin view. */
export function installationConfigActions(keys: readonly string[]) {
  const actions = new Set<RoleAction>(["installation.settings.manage"]);
  for (const key of keys) {
    if (!Object.hasOwn(INSTALLATION_CONFIG, key))
      throw new SessionServiceError(
        "BAD_REQUEST",
        "Unknown installation setting",
      );
    actions.add(INSTALLATION_CONFIG[key as InstallationConfigKey].change);
  }
  return actions;
}
