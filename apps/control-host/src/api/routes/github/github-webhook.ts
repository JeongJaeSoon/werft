import {
  GITHUB_WEBHOOK_BODY_MAX_BYTES,
  githubWebhookResponseSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubWebhookDeliveries,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  ingestThenStopClockWithin,
  jsonWithSchema,
} from "../../app.ts";

export const GITHUB_WEBHOOK_PATH = "/v1/github/webhook";

export function registerGitHubWebhookRoutes(
  router: ApiRouter,
  deps: {
    deliveries: GitHubWebhookDeliveries;
    logger?: StructuredLogger;
  },
) {
  const { deliveries, logger } = deps;
  apiRoute(
    router,
    "receiveGitHubWebhook",
    ingestThenStopClockWithin(GITHUB_WEBHOOK_BODY_MAX_BYTES),
    async (context) => {
      const appId =
        context.req.header("X-GitHub-Hook-Installation-Target-ID") ?? null;
      const deliveryId = context.req.header("X-GitHub-Delivery") ?? null;
      const outcome = await deliveries.receive({
        appId,
        event: context.req.header("X-GitHub-Event") ?? null,
        deliveryId,
        signature: context.req.header("X-Hub-Signature-256") ?? null,
        body: new Uint8Array(await context.req.arrayBuffer()),
      });
      if (typeof outcome === "object") {
        throw new SessionServiceError(
          "RATE_LIMITED",
          "Too many GitHub deliveries, try again later",
          { afterSeconds: outcome.retryAfter },
        );
      }
      if (outcome === "unauthorized") {
        logger?.info("GitHub delivery refused", { app_id: appId });
        throw new SessionServiceError(
          "UNAUTHORIZED",
          "Request signature is not valid",
        );
      }
      logger?.info("GitHub delivery received", {
        app_id: appId,
        delivery_id: deliveryId,
      });
      return jsonWithSchema(
        context,
        githubWebhookResponseSchema,
        { accepted: true },
        202,
      );
    },
  );
}
