import {
  createPostgresDmSettingsStore,
  createPostgresMemoryAccessStore,
  createPostgresMemoryRefusalListStore,
  createPostgresRoutineStore,
  createPostgresSurfaceBindingStore,
} from "@werft-ai/db";
import {
  type AgentStore,
  type AuthorizationPolicy,
  createDmSettingsService,
  createMemoryAccessService,
  createMemoryRefusalListService,
  createRoutineService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerDmSettingsRoutes } from "./routes/agents/dm-settings.ts";
import { registerRoutineRoutes } from "./routes/agents/routines.ts";
import { registerMemoryAccessRoutes } from "./routes/memory/memory-access.ts";
import { registerMemoryRefusalRoutes } from "./routes/memory/memory-refusals.ts";

/**
 * The console's routes on an agent's settings that apply at once, not
 * through a release: its memory, what a harvest left out, its one-to-one
 * conversations, and its routines.
 */
export function agentSettingRoutes(deps: {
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
  const dm = createDmSettingsService({
    authorization,
    store: createPostgresDmSettingsStore(db),
  });
  const routines = createRoutineService({
    authorization,
    store: createPostgresRoutineStore(db),
    bindings: createPostgresSurfaceBindingStore(db),
  });
  return (router) => {
    registerMemoryRefusalRoutes(router, refusals);
    registerMemoryAccessRoutes(router, access);
    registerDmSettingsRoutes(router, dm);
    registerRoutineRoutes(router, routines);
  };
}
