import { createPostgresPullRequests, type Database } from "@werft-ai/db";
import {
  createPostgresMentionStore,
  createPostgresWorkTakeOver,
} from "@werft-ai/db/github-work";
import { sanitizeText } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAgentLineOf,
  createGitHubWorkService,
  createPullRequestService,
} from "@werft-ai/platform";

type WorkDeps = Parameters<typeof createGitHubWorkService>[0];
type PullRequestDeps = Parameters<typeof createPullRequestService>[0];

/** Whose name the App writes under: the agent of the session. */
export type AgentWriter = Parameters<typeof createAgentLineOf>[0] &
  Pick<PullRequestDeps, "attribution" | "catalog" | "consoleOrigin">;

/** What a session writes on GitHub, for whoever `authorization` lets. */
export function wireGitHubWork(
  db: Database,
  writer: AgentWriter,
  deps: Pick<PullRequestDeps, "gate" | "checkText" | "logger"> &
    Pick<WorkDeps, "gate" | "checkText"> & {
      store: WorkDeps["store"] & PullRequestDeps["branches"];
    },
) {
  const { gate, store, checkText, logger } = deps;
  const pullRequests = createPostgresPullRequests(db);
  const work = createPostgresWorkTakeOver(db);
  const mentions = createPostgresMentionStore(db);
  const lineOf = createAgentLineOf(writer);
  return {
    githubWorkFor: (authorization: AuthorizationPolicy) =>
      createGitHubWorkService({
        authorization,
        gate,
        store,
        redact: sanitizeText,
        checkText,
        lineOf,
      }),
    pullRequestsFor: (authorization: AuthorizationPolicy) =>
      createPullRequestService({
        ...writer,
        authorization,
        gate,
        store: pullRequests,
        branches: store,
        work,
        redact: sanitizeText,
        checkText,
        calledAs: async (repositoryId) =>
          (await mentions.calledAt(repositoryId))?.slug ?? null,
        logger,
      }),
  };
}
