import { repositoryView, withConsoleRepositories } from "@werft-ai/platform";

/** The catalog's repositories as the slack role reads them: no credential. */
export function slackRepositoryViews(
  ...args: Parameters<typeof withConsoleRepositories>
) {
  return Object.fromEntries(
    Object.entries(withConsoleRepositories(...args)).map(([id, repository]) => [
      id,
      repositoryView(repository),
    ]),
  );
}
