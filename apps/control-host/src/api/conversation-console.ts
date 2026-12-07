import { createPostgresConversationTurnListStore } from "@werft-ai/db";
import {
  type AgentStore,
  type AuthorizationPolicy,
  createConversationTurnListService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";

/** The console's routes on an agent's conversations. */
export function conversationConsoleRoutes(deps: {
  db: Parameters<typeof createPostgresConversationTurnListStore>[0];
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
}): (router: ApiRouter) => void {
  const { db, authorization, agents } = deps;
  const turnList = createConversationTurnListService({
    authorization,
    agents,
    store: createPostgresConversationTurnListStore(db),
  });
  return (router) => {
    registerConversationTurnRoutes(router, turnList);
  };
}
