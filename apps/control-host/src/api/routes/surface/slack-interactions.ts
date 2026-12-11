import {
  SLACK_INTERACTIONS_BODY_MAX_BYTES,
  slackInteractionResponseSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import { SessionServiceError } from "@werft-ai/platform";
import type { SlackInteractionService } from "../../../wiring/chat-slack.ts";
import {
  type ApiRouter,
  apiRoute,
  ingestThenStopClockWithin,
  jsonWithSchema,
} from "../../app.ts";

const REFUSED = "Request signature is not valid";

export function registerSlackInteractionRoutes(
  router: ApiRouter,
  deps: {
    interactions: SlackInteractionService;
    logger?: StructuredLogger;
  },
) {
  const { interactions, logger } = deps;
  const ingest = ingestThenStopClockWithin(SLACK_INTERACTIONS_BODY_MAX_BYTES);

  apiRoute(router, "receiveSlackInteraction", ingest, async (context) => {
    const agentId = context.req.param("agent_id") ?? "";
    const outcome = await interactions.receive({
      agentId,
      rawBody: new Uint8Array(await context.req.arrayBuffer()),
      timestamp: context.req.header("X-Slack-Request-Timestamp") ?? null,
      signature: context.req.header("X-Slack-Signature") ?? null,
    });
    switch (outcome.kind) {
      case "unauthorized":
        logger?.warn("Slack interaction refused", { agent_id: agentId });
        throw new SessionServiceError("UNAUTHORIZED", REFUSED);
      case "rate_limited":
        throw new SessionServiceError(
          "RATE_LIMITED",
          "Too many Slack interactions, try again later",
          { afterSeconds: outcome.retryAfter },
        );
      case "bad_request":
        throw new SessionServiceError("BAD_REQUEST", "Not a Slack interaction");
      case "ok":
        logger?.info("Slack interaction received", {
          agent_id: agentId,
          result: outcome.result,
        });
        return jsonWithSchema(
          context,
          slackInteractionResponseSchema,
          outcome.body,
        );
    }
  });
}
