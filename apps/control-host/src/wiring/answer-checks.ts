import type { Database } from "@werft-ai/db";
import {
  type AgentStore,
  type AnswerCheckStore,
  createAnswerCheckPass,
  type Polling,
  type SessionCatalog,
  startPolling,
} from "@werft-ai/platform";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { activeM1Release } from "./m1-judgments.ts";
import type { Param } from "./slack-shared.ts";

/** How long an answer waits at most, once it is out, before it is checked. */
const LOOK_MS = 30_000;

/**
 * Starts checking the answers of `workspaceIds`. Null when there is nothing
 * to start: no workspace is named, or the control host reaches no provider.
 */
export function startAnswerChecks(deps: {
  db: Database;
  store: AnswerCheckStore;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  egressUrl: string | null;
  workspaceIds: readonly string[];
  logger: Param<typeof wireConversationCallExecutor>["logger"];
}): Polling | null {
  const { egressUrl, workspaceIds } = deps;
  if (workspaceIds.length === 0 || egressUrl === null) return null;
  const pass = createAnswerCheckPass({
    store: deps.store,
    workspaceIds,
    release: activeM1Release(deps),
    executor: wireConversationCallExecutor({ ...deps, egressUrl }),
    logger: deps.logger,
  });
  return startPolling(LOOK_MS, pass.run, (error) =>
    deps.logger.warn("Answers not looked through", {
      error: error instanceof Error ? error.name : "error",
    }),
  );
}
