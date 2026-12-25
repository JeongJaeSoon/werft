import { createPostgresStarterQuestions, type Database } from "@werft-ai/db";
import {
  type AgentStore,
  createStarterQuestionsPass,
  type SessionCatalog,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import type { SlackAppService } from "./chat-slack.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { m1ReleaseOf } from "./m1-judgments.ts";
import type { Param } from "./slack-shared.ts";

/** How long a changed introduction waits at most before Slack is sent it. */
const LOOK_MS = 60_000;

/**
 * Keeps what Slack shows of each agent before the first message, its
 * introduction and starter questions, up with the console's.
 */
export function startStarterQuestions(deps: {
  db: Database;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** Null where the control host reaches no provider: then no questions. */
  egressUrl: string | null;
  slackApps: Pick<SlackAppService, "sendAgentIntroduction">;
  logger: Param<typeof wireConversationCallExecutor>["logger"];
}): void {
  const { egressUrl } = deps;
  const pass = createStarterQuestionsPass({
    store: createPostgresStarterQuestions(deps.db),
    async release({ workspaceId, agentId }) {
      const agent = await deps.agents.get(workspaceId, agentId);
      return agent?.active_release
        ? m1ReleaseOf(
            deps.catalog,
            agent.active_release,
            agent.versions,
            installedRuntimeKinds,
          )
        : { outcome: "no_active_release" };
    },
    executor:
      egressUrl === null
        ? null
        : wireConversationCallExecutor({ ...deps, egressUrl }),
    send: ({ appId, ...app }) =>
      deps.slackApps.sendAgentIntroduction({ ...app, slackAppId: appId }),
    logger: deps.logger,
  });
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await pass.run();
    } catch (error) {
      deps.logger.warn("Slack app introductions not looked through", {
        error: error instanceof Error ? error.name : "error",
      });
    } finally {
      running = false;
    }
  }, LOOK_MS).unref();
}
