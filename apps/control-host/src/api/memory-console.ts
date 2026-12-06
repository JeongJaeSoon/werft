import {
  createPostgresMemoryAccessStore,
  createPostgresMemoryRefusalListStore,
} from "@werft-ai/db";
import {
  type AgentStore,
  type AuthorizationPolicy,
  createMemoryAccessService,
  createMemoryRefusalListService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerMemoryAccessRoutes } from "./routes/memory/memory-access.ts";
import { registerMemoryRefusalRoutes } from "./routes/memory/memory-refusals.ts";

/** The console's routes on an agent's memory: what a harvest left out, and its settings. */
export function memoryConsoleRoutes(deps: {
  db: Parameters<typeof createPostgresMemoryAccessStore>[0];
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
}): (router: ApiRouter) => void {
  const { db, authorization, agents } = deps;
  const refusals = createMemoryRefusalListService({
    authorization,
    agents,
    store: createPostgresMemoryRefusalListStore(db),
  });
  const access = createMemoryAccessService({
    authorization,
    store: createPostgresMemoryAccessStore(db),
  });
  return (router) => {
    registerMemoryRefusalRoutes(router, refusals);
    registerMemoryAccessRoutes(router, access);
  };
}
