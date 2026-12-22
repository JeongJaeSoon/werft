import type {
  GitHubAppRepositories,
  RepositoryCeiling,
} from "@werft-ai/contracts";
import { type RepoRef, repoRefOf } from "../action/ports/forge.ts";
import type {
  CatalogRepository,
  CatalogRepositoryView,
  SessionCatalogView,
} from "./catalog.ts";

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

/** A repository an agent may use, as its tools and a task's draft name it. */
export type UsableRepository = {
  id: string;
  repo: RepoRef;
  branch: string;
};

/**
 * The catalog repositories an agent's GitHub settings list and the
 * workspace's ceiling allows. No settings and no pin list nothing.
 */
export function usableRepositories(
  catalog: Pick<SessionCatalogView, "repositories">,
  settings: { repositories: readonly string[] } | null | "invalid",
  ceiling: RepositoryCeiling | null,
): UsableRepository[] {
  if (settings === null || settings === "invalid") return [];
  return settings.repositories.flatMap((id) => {
    const entry = Object.hasOwn(catalog.repositories, id)
      ? catalog.repositories[id]
      : undefined;
    if (!entry || !repositoryInCeiling(catalog, ceiling, id)) return [];
    const repo = repoRefOf(entry.url);
    return repo === null ? [] : [{ id, repo, branch: entry.branch }];
  });
}

/**
 * The id of the one repository `named` is: its id, else its `owner/name` or
 * name in any case. Null when it is none of them, or more than one.
 */
export function repositoryIdOf(
  named: string,
  repositories: readonly Pick<UsableRepository, "id" | "repo">[],
): string | null {
  if (repositories.some(({ id }) => id === named)) return named;
  const wanted = named.toLowerCase();
  const found = repositories.filter(({ repo }) =>
    [repo.name, `${repo.owner}/${repo.name}`].some(
      (name) => name.toLowerCase() === wanted,
    ),
  );
  return found.length === 1 ? (found[0]?.id ?? null) : null;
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
