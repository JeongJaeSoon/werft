import {
  type ArchivedObjectSource,
  createPostgresModelCallStore,
  createPostgresUsageReader,
  type Database,
} from "@werft-ai/db";
import { conversationTurnTraceId, turnTraceId } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createModelCallService,
  createUsageService,
  type UsageService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerModelCallRoutes } from "./routes/usage/model-calls.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";

export function wireUsage(
  db: Database,
  {
    archive,
    ...deps
  }: Omit<Parameters<typeof createUsageService>[0], "reader" | "modelCalls"> & {
    archive: ArchivedObjectSource | undefined;
  },
): UsageService {
  return createUsageService({
    ...deps,
    reader: createPostgresUsageReader(db),
    modelCalls: createPostgresModelCallStore(db, { archive }),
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
    archive: ArchivedObjectSource | undefined;
  },
) {
  registerUsageRoutes(router, usage);
  registerModelCallRoutes(
    router,
    createModelCallService({
      authorization: deps.authorization,
      store: createPostgresModelCallStore(deps.db, {
        archive: deps.archive,
        onUnlike: deps.counters.modelCallDaysUnlike.add,
      }),
      connectionIds: () => Object.keys(deps.catalog.connections),
      traceIds: {
        turn: turnTraceId,
        conversationTurn: conversationTurnTraceId,
      },
    }),
  );
}
