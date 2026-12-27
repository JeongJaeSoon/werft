import {
  createPostgresModelCallStore,
  createPostgresUsageReader,
  type Database,
} from "@werft-ai/db";
import { conversationTurnTraceId, turnTraceId } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  conversationChannels,
  createModelCallService,
  createUsageService,
  type SearchedStartChannels,
  type SessionStartChannels,
  searchedChannels,
  type UsageService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerModelCallRoutes } from "./routes/usage/model-calls.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";

export function wireUsage(
  db: Database,
  deps: Omit<Parameters<typeof createUsageService>[0], "reader" | "modelCalls">,
): UsageService {
  return createUsageService({
    ...deps,
    reader: createPostgresUsageReader(db),
    modelCalls: createPostgresModelCallStore(db),
  });
}

export function wireUsageRoutes(
  router: ApiRouter,
  usage: UsageService,
  deps: {
    db: Database;
    authorization: AuthorizationPolicy;
    catalog: { readonly connections: Readonly<Record<string, unknown>> };
    /** Days added up were not to be trusted, and the calls were read instead. */
    counters: { modelCallDaysUnlike: { add: () => void } };
    startChannels: SessionStartChannels & SearchedStartChannels;
  },
) {
  registerUsageRoutes(router, usage);
  registerModelCallRoutes(
    router,
    createModelCallService({
      authorization: deps.authorization,
      store: createPostgresModelCallStore(
        deps.db,
        deps.counters.modelCallDaysUnlike.add,
      ),
      channels: conversationChannels(deps.startChannels),
      channelsSearched: searchedChannels(deps.startChannels),
      connectionIds: () => Object.keys(deps.catalog.connections),
      traceIds: {
        turn: turnTraceId,
        conversationTurn: conversationTurnTraceId,
      },
    }),
  );
}
