import type { WerftConfigKey } from "../agents/werft-config/ports.ts";
import type { SessionCatalogView } from "../catalog/index.ts";
import type { GitHubSessionContext } from "../github/ports/github-gate.ts";
import {
  additionalContextOf,
  additionalRepositoryAllowed,
  ownRepositoryRevoked,
} from "./additional-repositories.ts";
import type { RepositoryAttachmentRow } from "./ports/repository-attachments.ts";

/** The policy list grants access. Only explicit attachments supply configuration. */
export function attachedConfigKeys(
  catalog: Pick<SessionCatalogView, "repositories">,
  context: GitHubSessionContext,
  rows: readonly Pick<RepositoryAttachmentRow, "repositoryId" | "status">[],
): WerftConfigKey[] {
  const { agent, policy, repositoryId: own } = context;
  if (
    !agent?.githubEnabled ||
    !policy.enabledAtStart ||
    policy.settings === "invalid"
  )
    return [];
  const keys: WerftConfigKey[] = [];
  const add = (repositoryId: string, branch: string) =>
    keys.push({ workspaceId: agent.workspaceId, repositoryId, branch });
  if (
    own &&
    !ownRepositoryRevoked(catalog, context) &&
    Object.hasOwn(catalog.repositories, own)
  ) {
    const repository = catalog.repositories[own];
    if (repository) add(own, repository.branch);
  }
  // Rows include pending and failed fetches, also present on the session list.
  const status = new Map(rows.map((row) => [row.repositoryId, row.status]));
  const attached = new Set([
    ...(context.attachedRepositoryIds ?? []).filter((id) => !status.has(id)),
    ...status.keys(),
  ]);
  const cap = additionalContextOf(context);
  for (const id of attached) {
    if (status.has(id) && status.get(id) !== "attached") continue;
    if (
      policy.currentRepositories !== null &&
      !policy.currentRepositories.includes(id)
    )
      continue;
    const repository = additionalRepositoryAllowed(catalog, cap, id);
    if (repository) add(id, repository.branch);
  }
  return keys;
}
