import {
  createPostgresConversationTurnListStore,
  createPostgresDirectMessageReadStore,
} from "@werft-ai/db";
import {
  type AgentStore,
  type AuthorizationPolicy,
  createConversationTurnListService,
  createDirectMessageReadService,
  type SessionCatalog,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { installedRuntimeKinds } from "./catalog-config.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";
import { registerDirectMessageRoutes } from "./routes/surface/direct-messages.ts";

/** The console's routes on an agent's conversations, a person's own DMs among them. */
export function conversationConsoleRoutes(deps: {
  db: Parameters<typeof createPostgresConversationTurnListStore>[0];
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  postTexts: ThreadPostTexts;
}): (router: ApiRouter) => void {
  const { db, authorization, agents, catalog, postTexts } = deps;
  const turnList = createConversationTurnListService({
    authorization,
    agents,
    store: createPostgresConversationTurnListStore(db),
    slackTexts,
  });
  const directMessages = createDirectMessageReadService({
    authorization,
    agents,
    catalog,
    runtimeKinds: installedRuntimeKinds,
    postTexts,
    store: createPostgresDirectMessageReadStore(db),
  });
  return (router) => {
    registerConversationTurnRoutes(router, turnList);
    registerDirectMessageRoutes(router, directMessages);
  };
}
