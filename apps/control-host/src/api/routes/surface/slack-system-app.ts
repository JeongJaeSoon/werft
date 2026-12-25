import {
  completeSlackSystemAppInstallRequestSchema,
  completeSlackSystemAppInstallResponseSchema,
  createSlackAppRequestSchema,
  disconnectSlackSystemAppResponseSchema,
  slackSystemAppSchema,
  startSlackInstallResponseSchema,
  testSlackSystemAppResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SlackSystemAppService } from "../../../wiring/chat-slack.ts";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

// As with an agent's app: the state, the code and the bot token are never
// logged, only ids and the outcome.
export function registerSlackSystemAppRoutes(
  router: ApiRouter,
  deps: { service: SlackSystemAppService; logger?: StructuredLogger },
) {
  const { service, logger } = deps;

  apiRoute(router, "getSlackSystemApp", async (context) => {
    const { id } = requireParams(context, workspaceParamsSchema);
    return jsonWithSchema(
      context,
      slackSystemAppSchema,
      await service.get(context.get("caller"), id),
    );
  });

  apiRoute(router, "startSlackSystemAppInstall", async (context) => {
    const { id } = requireParams(context, workspaceParamsSchema);
    const body = await parseJsonBody(context, createSlackAppRequestSchema);
    return jsonWithSchema(
      context,
      startSlackInstallResponseSchema,
      await service.start(context.get("caller"), id, body),
    );
  });

  apiRoute(
    router,
    "completeSlackSystemAppInstall",
    // The callback page's URL held the code; nothing this answers may pass
    // it on, errors included.
    async (context, next) => {
      await next();
      context.res.headers.set("Referrer-Policy", "no-referrer");
    },
    async (context) => {
      const { id } = requireParams(context, workspaceParamsSchema);
      const body = await parseJsonBody(
        context,
        completeSlackSystemAppInstallRequestSchema,
      );
      const completed = await mapped(() =>
        service.complete(context.get("caller"), id, body),
      ).catch((error: unknown) => {
        if (error instanceof ApiHttpError) {
          const reason = (error.details as { reason_code?: unknown } | null)
            ?.reason_code;
          logger?.warn("The workspace's Slack app was not installed", {
            workspace_id: id,
            status: error.status,
            code: error.code,
            ...(typeof reason === "string" ? { reason_code: reason } : {}),
          });
        }
        throw error;
      });
      logger?.info("The workspace's Slack app was installed", {
        workspace_id: id,
        receipt_id: completed.receipt_id,
      });
      return jsonWithSchema(
        context,
        completeSlackSystemAppInstallResponseSchema,
        completed,
      );
    },
  );

  apiRoute(router, "disconnectSlackSystemApp", async (context) => {
    const { id } = requireParams(context, workspaceParamsSchema);
    return jsonWithSchema(
      context,
      disconnectSlackSystemAppResponseSchema,
      await service.disconnect(context.get("caller"), id),
    );
  });

  apiRoute(router, "testSlackSystemApp", async (context) => {
    const { id } = requireParams(context, workspaceParamsSchema);
    return jsonWithSchema(
      context,
      testSlackSystemAppResponseSchema,
      await service.test(context.get("caller"), id),
    );
  });
}
