import type { StructuredLogger, Tracer } from "@werft-ai/observability";
import type {
  ConversationReadTools,
  ConversationRuntimeToken,
  ConversationRuntimeTurns,
  WorkerGateway,
} from "@werft-ai/platform";
import type { ApiRouter, StoragePressure } from "../../app.ts";
import type { FollowUpToolCall } from "../../conversation-follow-up-route.ts";
import { RequestTracing } from "../../request-tracing.ts";
import { registerConversationRuntimeRoutes } from "./conversation-runtime.ts";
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
    // Required, so a listener that forgets them fails to compile instead of
    // tracing nothing and noting no call its caller left.
    tracer: Tracer;
    logger: Pick<StructuredLogger, "info">;
    storagePressure?: StoragePressure;
    conversationRuntime?: {
      turns: ConversationRuntimeTurns;
      readTools: Pick<ConversationReadTools, "call" | "decide">;
      followUpTool?: FollowUpToolCall;
      runtimeTokenOf: (
        token: string | null,
      ) => Promise<ConversationRuntimeToken | null>;
      logger?: Pick<StructuredLogger, "withContext">;
    };
    stop?: AbortSignal;
  },
) {
  if (deps.conversationRuntime !== undefined) {
    registerConversationRuntimeRoutes(router, {
      ...deps.conversationRuntime,
      ...(deps.stop === undefined ? {} : { stop: deps.stop }),
    });
  }
  registerWorkerRoutes(router, deps.workers, new RequestTracing(deps.tracer), {
    logger: deps.logger,
    ...(deps.storagePressure === undefined
      ? {}
      : { pressure: deps.storagePressure }),
  });
}
