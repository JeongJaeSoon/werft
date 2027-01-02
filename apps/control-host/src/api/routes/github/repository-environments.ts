import type { EnvironmentScreen } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { repositoryEnvironmentsApi } from "../../definitions/github/repository-environments.ts";
import { serve } from "../../serve.ts";

/** What each repository's environment is prepared with, and how it stands. */
export function registerRepositoryEnvironmentRoutes(
  router: ApiRouter,
  screen: EnvironmentScreen,
) {
  serve(router, repositoryEnvironmentsApi, {
    listRepositoryEnvironments: ({ caller, query }) =>
      screen.list(caller, query.agent_id),
    getRepositoryEnvironment: ({ caller, params, query }) =>
      screen.get(caller, params.repository_id, query.agent_id),
    getRepositoryEnvironmentLog: ({ caller, params, query }) =>
      screen.log(caller, params.repository_id, query.agent_id),
    async prepareRepositoryEnvironment({ caller, params, query }) {
      await screen.again(caller, params.repository_id, query.agent_id);
      return undefined;
    },
    startEnvironmentSession: ({ caller, params, query, key, body }) =>
      screen.ask(caller, key, params.repository_id, body, query.agent_id),
  });
}
