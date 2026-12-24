import { createPostgresModelCallStore, type Database } from "@werft-ai/db";
import { conversationTurnTraceId, turnTraceId } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createModelCallService,
  type UsageService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerModelCallRoutes } from "./routes/usage/model-calls.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";

export function wireUsageRoutes(
  router: ApiRouter,
  usage: UsageService,
  deps: {
    db: Database;
    authorization: AuthorizationPolicy;
    catalog: { readonly connections: Readonly<Record<string, unknown>> };
    /** Days added up were not to be trusted, and the calls were read instead. */
    counters: { modelCallDaysUnlike: { add: () => void } };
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
      connectionIds: () => Object.keys(deps.catalog.connections),
      traceIds: {
        turn: turnTraceId,
        conversationTurn: conversationTurnTraceId,
      },
    }),
  );
}
