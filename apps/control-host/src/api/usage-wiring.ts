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
} from "@werft-ai/platform";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import type { ApiRouter } from "./app.ts";
import { registerModelCallRoutes } from "./routes/usage/model-calls.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";

type Limits = Awaited<
  ReturnType<Parameters<typeof createUsageService>[0]["limits"]>
>;

export function wireUsageRoutes(
  router: ApiRouter,
  db: Database,
  deps: {
    archive: ArchivedObjectSource | undefined;
    authorization: AuthorizationPolicy;
    catalog: { readonly connections: Readonly<Record<string, unknown>> };
    /** Days added up were not to be trusted, and the calls were read instead. */
    counters: { modelCallDaysUnlike: { add: () => void } };
    executionSeats: () => Promise<Limits["executionSeats"]>;
    installationConfig: Pick<
      InstallationConfigSource,
      "sessionLimits" | "workerLimits"
    >;
  },
) {
  const { authorization, installationConfig } = deps;
  const modelCalls = createPostgresModelCallStore(db, {
    archive: deps.archive,
    onUnlike: deps.counters.modelCallDaysUnlike.add,
  });
  registerUsageRoutes(
    router,
    createUsageService({
      authorization,
      reader: createPostgresUsageReader(db),
      modelCalls,
      // The same limits admission and dispatch run under, so what this reports
      // is what the gates enforce; the worker limits are what the next launch
      // takes.
      limits: async () => ({
        executionSeats: await deps.executionSeats(),
        ...(await installationConfig.sessionLimits()),
        ...(await installationConfig.workerLimits()),
      }),
    }),
  );
  registerModelCallRoutes(
    router,
    createModelCallService({
      authorization,
      store: modelCalls,
      connectionIds: () => Object.keys(deps.catalog.connections),
      traceIds: {
        turn: turnTraceId,
        conversationTurn: conversationTurnTraceId,
      },
    }),
  );
}
