import { createPostgresAnswerCheckStore, type Database } from "@werft-ai/db";
import {
  type AgentStore,
  ANSWER_CHECKED_WORKSPACE_IDS,
  type AuthorizationPolicy,
  createAnswerCheckPass,
  createAnswerCheckService,
  type SessionCatalog,
  startPolling,
} from "@werft-ai/platform";
import type { ApiRouter } from "../api/app.ts";
import { registerAnswerCheckRoutes } from "../api/routes/sessions/answer-checks.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { activeM1Release } from "./m1-judgments.ts";
import type { Param } from "./slack-shared.ts";

/** How long an answer waits at most, once it is out, before it is checked. */
const LOOK_MS = 30_000;

/**
 * The answer checks: the route that reads them, and the loop that makes them.
 * There is no loop when no workspace is named, or when the control host
 * reaches no provider.
 */
export function wireAnswerChecks(deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  egressUrl: string | null;
  logger: Param<typeof wireConversationCallExecutor>["logger"];
  workspaceIds?: readonly string[];
}) {
  const { egressUrl, workspaceIds = ANSWER_CHECKED_WORKSPACE_IDS } = deps;
  const store = createPostgresAnswerCheckStore(deps.db);
  const routes = (router: ApiRouter) =>
    registerAnswerCheckRoutes(
      router,
      createAnswerCheckService({ authorization: deps.authorization, store }),
    );
  if (workspaceIds.length === 0 || egressUrl === null) {
    return { routes, loops: [] };
  }
  const pass = createAnswerCheckPass({
    store,
    workspaceIds,
    release: activeM1Release(deps),
    executor: wireConversationCallExecutor({ ...deps, egressUrl }),
    logger: deps.logger,
  });
  const checks = startPolling(LOOK_MS, pass.run, (error) =>
    deps.logger.warn("Answers not looked through", {
      error: error instanceof Error ? error.name : "error",
    }),
  );
  return {
    routes,
    loops: [{ name: "answer-checks", close: () => checks.stop() }],
  };
}
