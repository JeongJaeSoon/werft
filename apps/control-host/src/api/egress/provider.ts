import type { StructuredLogger } from "@werft-ai/observability";
import {
  hashConversationCallToken,
  meteredCallRefusal,
  type ProviderCallGrade,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { isWireValue } from "@werft-ai/system";
import { z } from "zod";
import type { EgressAuthorizerDeps, ProviderLineAsker } from "./deps.ts";
import {
  countOf,
  EGRESS_ASK_AGAIN_HEADER,
  EGRESS_BUDGET_WAIT_HEADER,
  EGRESS_EXCHANGE_ID_HEADER,
  EGRESS_LINE_CALLER_WAITS,
  EGRESS_LINE_CALLER_WAITS_HEADER,
  EGRESS_PROVIDER_LINE_HEADER,
  EGRESS_UNCACHED_REQUEST_BYTES_HEADER,
  proxyKeepsTo,
  REGISTERED_UPSTREAM_ROUTES,
} from "./headers.ts";
import { undecided } from "./http.ts";

/** The refusal of a call larger than all its provider gives in a minute. */
export const PROVIDER_REQUEST_TOO_LARGE = "provider_request_too_large";
/** Why a turn's call waits: other calls hold the budget it needs. */
export const BUDGET_HELD = "budget_held";

type ProviderDeps = Pick<
  EgressAuthorizerDeps,
  "askProviderLine" | "gateway" | "logger"
>;

/** What failing to read the line does: the call goes, and the log says so. */
export function lineFailedFor(
  logger: StructuredLogger,
): (error: unknown) => undefined {
  return (error) => {
    logger.warn("Provider line unreadable; the call goes", {
      error: error instanceof Error ? error.name : "error",
    });
  };
}

// A conversation call's token first, then a session's.
export async function authorizeProvider(
  deps: ProviderDeps,
  body: {
    token: string;
    purpose: "provider" | "repository";
    repository_id?: string | undefined;
  },
  request: Request,
) {
  const exchangeId = z
    .uuid()
    .safeParse(request.headers.get(EGRESS_EXCHANGE_ID_HEADER));
  const lineOf =
    exchangeId.success &&
    request.headers.get(EGRESS_PROVIDER_LINE_HEADER) !== null
      ? exchangeId.data
      : undefined;
  // The grade the call stands in, on its grant: a proxy that reads it
  // keeps the provider's 429 from the engine and asks the call again.
  let line: ProviderCallGrade | undefined;
  // A turn's call asks before its token is bound, so that it holds no
  // call place or reserve while it waits.
  if (
    lineOf !== undefined &&
    isWireValue("conversationTurnToken", body.token)
  ) {
    const asked = await lineAsked(
      deps,
      { turnPermitTokenHash: hashConversationCallToken(body.token) },
      lineOf,
      request,
    );
    if (asked instanceof Response) return asked;
    line = asked;
  }
  // A judgment's or a summary's call was reserved when it was issued: it
  // waits with its caller, which gives back its place and its topic
  // meanwhile. Its grade is not on its grant: its token is bound to one
  // exchange, so the proxy could not ask it again after a 429; its
  // caller's next attempt finds its place in the line instead.
  if (
    lineOf !== undefined &&
    isWireValue("conversationCallToken", body.token) &&
    proxyKeepsTo(request, EGRESS_LINE_CALLER_WAITS)
  ) {
    const asked = await lineAsked(
      deps,
      { conversationCallTokenHash: hashConversationCallToken(body.token) },
      lineOf,
      request,
      { [EGRESS_LINE_CALLER_WAITS_HEADER]: "1" },
    );
    if (asked instanceof Response) return asked;
  }
  const called = await deps.gateway.authorizeMeteredCallEgress({
    token: body.token,
    exchange_id: exchangeId.success ? exchangeId.data : undefined,
    registeredPrivateUpstream: proxyKeepsTo(
      request,
      "registered-private-upstream",
    ),
    registeredPublicDeny: proxyKeepsTo(request, "registered-public-deny"),
    registeredUpstreamRoutes: proxyKeepsTo(request, REGISTERED_UPSTREAM_ROUTES),
    waitsForBudget: request.headers.get(EGRESS_BUDGET_WAIT_HEADER) !== null,
  });
  if (called !== null && "outcome" in called) {
    if (called.outcome === "budget_held") {
      return undecided(
        "Other calls hold what this one needs of the budget; the call waits for them",
        BUDGET_HELD,
      );
    }
    const refusal = meteredCallRefusal(called);
    deps.logger[refusal.level](
      "Conversation turn call refused",
      refusal.fields,
    );
    throw refusal.error;
  }
  // The grant as the proxy reads it: a metered call here is a
  // conversation's, which is the only kind that issues one.
  if (called !== null) {
    return {
      conversation_call_id: called.call_id,
      upstream: called.upstream,
      request_limits: called.request_limits,
      ...(line === undefined ? {} : { provider_line: line }),
    };
  }
  const grant = await deps.gateway.authorizeEgress({
    ...body,
    registeredPrivateUpstream: proxyKeepsTo(
      request,
      "registered-private-upstream",
    ),
    registeredPublicDeny: proxyKeepsTo(request, "registered-public-deny"),
    registeredUpstreamRoutes: proxyKeepsTo(request, REGISTERED_UPSTREAM_ROUTES),
  });
  // The engine's call, once its attempt holds its session; a grant for one
  // request is the session's title call, which stands in no line.
  if (lineOf === undefined || grant.request_limits !== undefined) {
    return grant;
  }
  const asked = await lineAsked(
    deps,
    { sessionId: grant.session_id, attemptId: grant.attempt_id },
    lineOf,
    request,
  );
  if (asked instanceof Response) return asked;
  return asked === undefined ? grant : { ...grant, provider_line: asked };
}

/**
 * The answer that tells the call to wait its turn; else the grade it goes
 * in, undefined when the line knows none for it. A call no wait lets
 * through is refused.
 */
async function lineAsked(
  deps: ProviderDeps,
  asker: ProviderLineAsker,
  exchangeId: string,
  request: Request,
  waitHeaders: Record<string, string> = {},
): Promise<Response | ProviderCallGrade | undefined> {
  const answer = await deps
    .askProviderLine?.(
      asker,
      exchangeId,
      countOf(request.headers.get(EGRESS_UNCACHED_REQUEST_BYTES_HEADER)),
    )
    .catch(lineFailedFor(deps.logger));
  if (answer === undefined || answer.go) return answer?.grade;
  if ("tooLarge" in answer) {
    throw new WorkerGatewayError(
      403,
      "FORBIDDEN",
      "The request is larger than all its provider gives this connection and model in a minute",
      false,
      undefined,
      PROVIDER_REQUEST_TOO_LARGE,
    );
  }
  return undecided(
    "The provider holds calls on this connection back; the call waits its turn",
    `provider_line_${answer.grade}`,
    { [EGRESS_ASK_AGAIN_HEADER]: String(answer.askAgainMs), ...waitHeaders },
  );
}
