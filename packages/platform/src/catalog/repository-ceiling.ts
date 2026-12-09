import type {
  GitHubAppRepositories,
  RepositoryCeiling,
} from "@werft-ai/contracts";
import type { CatalogRepository, CatalogRepositoryView } from "./catalog.ts";

function ceilingHolds(
  catalog: { repositories: Readonly<Record<string, CatalogRepositoryView>> },
  ceiling: {
    repository_ids: readonly string[];
    github_app_repositories?: GitHubAppRepositories | undefined;
  },
  repositoryId: string,
): boolean {
  if (ceiling.repository_ids.includes(repositoryId)) return true;
  if (ceiling.github_app_repositories !== "installed") return false;
  const repository = Object.hasOwn(catalog.repositories, repositoryId)
    ? catalog.repositories[repositoryId]
    : undefined;
  return repository !== undefined && usesGitHubApp(repository);
}

/**
 * Whether a GitHub App reaches the repository: the console's, or one the
 * settings document names for it. An `installed` ceiling opens these; a
 * repository on a personal token is open only where a ceiling names it.
 */
export function usesGitHubApp(
  repository: CatalogRepositoryView | CatalogRepository,
): boolean {
  if (usesConsoleApp(repository)) return true;
  if ("own_github_app" in repository && repository.own_github_app === true) {
    return true;
  }
  const auth = "auth" in repository ? repository.auth : undefined;
  return auth?.kind === "github_app";
}

/** The workspace's ceiling on a repository; null allows none. */
export function repositoryInCeiling(
  catalog: { repositories: Readonly<Record<string, CatalogRepositoryView>> },
  ceiling: RepositoryCeiling | null,
  repositoryId: string,
): boolean {
  return ceiling !== null && ceilingHolds(catalog, ceiling, repositoryId);
}

/** Whether it uses the App registered in the console, view or not. */
export function usesConsoleApp(
  repository: CatalogRepositoryView | CatalogRepository,
): boolean {
  if ("github_app" in repository && repository.github_app === true) {
    return true;
  }
  const auth = "auth" in repository ? repository.auth : undefined;
  return auth?.kind === "github_app" && "registered" in auth;
}
