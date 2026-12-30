import { createPostgresPullRequests, type Database } from "@werft-ai/db";
import { createPostgresWorkTakeOver } from "@werft-ai/db/github-work";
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
  const written = { gate, checkText, redact: sanitizeText };
  const pullRequests = createPostgresPullRequests(db);
  const work = createPostgresWorkTakeOver(db);
  const lineOf = createAgentLineOf(writer);
  return {
    githubWorkFor: (authorization: AuthorizationPolicy) =>
      createGitHubWorkService({ ...written, authorization, store, lineOf }),
    pullRequestsFor: (authorization: AuthorizationPolicy) =>
      createPullRequestService({
        ...written,
        ...writer,
        authorization,
        store: pullRequests,
        branches: store,
        work,
        logger,
      }),
  };
}
