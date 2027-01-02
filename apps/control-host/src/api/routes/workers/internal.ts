import type { StructuredLogger, Tracer } from "@werft-ai/observability";
import type { WorkerGateway } from "@werft-ai/platform";
import type { ApiRouter, StoragePressure } from "../../app.ts";
import { RequestTracing } from "../../request-tracing.ts";
import { registerConversationRuntimeRoutes } from "./conversation-runtime.ts";
import { registerEnvironmentBuildRoutes } from "./environment-builds.ts";
import { registerWorkerRoutes } from "./worker.ts";

/**
 * Everything the API mounts under /internal, on the internal listener alone
 * (createInternalApiApp). That port is not public, but every peer inside
 * reaches it, so each family still refuses a call without its own bearer;
 * the test beside this walks every route registered here to hold that.
 */
export function registerInternalApiRoutes(
  router: ApiRouter,
  deps: {
    workers: WorkerGateway;
    preparations: Parameters<typeof registerEnvironmentBuildRoutes>[1];
    // Required, so a listener that forgets them fails to compile instead of
    // tracing nothing and noting no call its caller left.
    tracer: Tracer;
    logger: Pick<StructuredLogger, "info">;
    storagePressure?: StoragePressure;
    conversationRuntime?: Omit<
      Parameters<typeof registerConversationRuntimeRoutes>[1],
      "stop"
    >;
    stop?: AbortSignal;
  },
) {
  if (deps.conversationRuntime !== undefined) {
    registerConversationRuntimeRoutes(router, {
      ...deps.conversationRuntime,
      ...(deps.stop === undefined ? {} : { stop: deps.stop }),
    });
  }
  registerEnvironmentBuildRoutes(router, deps.preparations);
  registerWorkerRoutes(router, deps.workers, new RequestTracing(deps.tracer), {
    logger: deps.logger,
    ...(deps.storagePressure === undefined
      ? {}
      : { pressure: deps.storagePressure }),
  });
}
