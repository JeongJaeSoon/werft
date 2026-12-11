import type {
  EffectiveGitHubPolicy,
  RepositoryCeiling,
} from "@werft-ai/contracts";
import {
  type CatalogRepositoryView,
  repositoryInCeiling,
} from "../catalog/index.ts";
import { additionalRepositoryAllowed } from "./additional-repositories.ts";

/**
 * Why a start may not work on the repositories it names, or null when it
 * may. The gate would refuse their every token; a start is refused here
 * instead of at the first clone. The workspace's ceiling is read only once
 * the agent's GitHub settings let the session's own repository through.
 */
export async function startRepositoryRefusal(
  catalog: { repositories: Readonly<Record<string, CatalogRepositoryView>> },
  input: {
    policy: Pick<EffectiveGitHubPolicy, "source" | "settings">;
    repositoryId: string | null;
    sent: readonly string[] | undefined;
    repositoryCeiling: () => Promise<RepositoryCeiling | null>;
  },
): Promise<string | null> {
  const { policy, repositoryId, sent } = input;
  if (
    (policy.source === "agent" && policy.settings === "invalid") ||
    (repositoryId !== null &&
      policy.settings !== null &&
      (policy.settings === "invalid" ||
        !policy.settings.repositories.includes(repositoryId)))
  ) {
    return "The agent's GitHub settings do not include this repository";
  }
  const repositoryCeiling = await input.repositoryCeiling();
  if (
    repositoryId !== null &&
    !repositoryInCeiling(catalog, repositoryCeiling, repositoryId)
  ) {
    return "The workspace does not allow this repository";
  }
  if (sent === undefined) return null;
  // The switch is read at every use, not here, as for the session's own
  // repository above.
  const refused = sent.find(
    (id) =>
      additionalRepositoryAllowed(
        catalog,
        {
          repositoryId,
          attached: null,
          policySource: policy.source,
          github: policy.settings,
          repositoryCeiling,
          githubEnabled: true,
        },
        id,
      ) === null,
  );
  return refused === undefined
    ? null
    : `Repository ${refused} is the session's own, or not one the agent's GitHub settings and the workspace allow`;
}
