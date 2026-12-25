import { unanswered } from "@werft-ai/system/upstream-http";
import type { PackagesOff } from "./authorizer-refusals.ts";
import type { Authorized } from "./credential.ts";
import { s3Error } from "./credential-bodies.ts";
import {
  BUDGET_EXCEEDED,
  BUDGET_EXCEEDED_ERROR_CODE,
  BUILTIN_RETRY_AFTER_SECONDS,
  PACKAGES_OFF,
  PACKAGES_OFF_REASONS,
  TURN_STOPPED,
  UNDECIDED_RETRY_AFTER_SECONDS,
  UPSTREAM_UNREACHED_HEADER,
} from "./credential-constants.ts";
import { type CredentialRoute, pushTooLarge } from "./credential-route.ts";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import { packageRefusal } from "./package-age.ts";
import { undecidedMessage } from "./provider-line-hold.ts";
import type { EgressPurpose } from "./purposes.ts";
import { BodyTooLargeError } from "./request-bodies.ts";

/** Marks an answer given because the upstream was never reached. */
export function unreached(answer: Response): Response {
  answer.headers.set(UPSTREAM_UNREACHED_HEADER, "1");
  return answer;
}

/** The answers the credential routes give in place of an upstream's. */
export function createCredentialReplies({ logger }: { logger: ProxyLogger }) {
  function reply(
    status: number,
    message: string,
    purpose?: EgressPurpose,
  ): Response {
    if (purpose === "object_store") return s3Error(status, message);
    return new Response(`${message}\n`, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  // Retryable, and said so: the client's own retry sends the same request.
  function retryLater(purpose: EgressPurpose, message: string): Response {
    const response = reply(503, message, purpose);
    response.headers.set("retry-after", String(UNDECIDED_RETRY_AFTER_SECONDS));
    return response;
  }

  function undecidedReply(
    purpose: EgressPurpose,
    answer: { reasonCode?: string; retryAfterSeconds?: number } = {},
  ): Response {
    // The operator's status names the cause.
    const response = retryLater(purpose, undecidedMessage(answer.reasonCode));
    const after = answer.retryAfterSeconds;
    if (after !== undefined) response.headers.set("retry-after", `${after}`);
    return response;
  }

  function stalledReply(
    purpose: EgressPurpose,
    fields: Record<string, unknown>,
  ): Response {
    logger.warn("Credential route request body stalled", fields);
    const response = retryLater(
      purpose,
      "request body stalled; retry in a few seconds",
    );
    // The rest of that body is still owed on this connection: a request
    // sent after it would be read as the body's remainder.
    response.headers.set("connection", "close");
    return response;
  }

  /** A failed upstream call, marked when the upstream gave no answer. */
  function upstreamFailed(
    error: unknown,
    purpose: EgressPurpose,
    fields: Record<string, unknown>,
  ): Response {
    logger.warn("Credential route upstream failed", {
      ...fields,
      error: messageOf(error),
    });
    const failed = reply(502, "upstream connection failed", purpose);
    return unanswered(error) ? unreached(failed) : failed;
  }

  /**
   * A body larger than its whole room, which an operator set under the
   * route's largest body: no wait lets it in.
   */
  function crowded(purpose: EgressPurpose, fields: Record<string, unknown>) {
    logger.warn("Credential exchange answered 503: body bytes in flight", {
      purpose,
      ...fields,
    });
    return unread(retryLater(purpose, "too many request bytes in flight"));
  }

  // Given up unread: the body is still on its way, and a request sent after
  // it would be read as its remainder.
  function unread(answer: Response): Response {
    answer.headers.set("connection", "close");
    return answer;
  }

  /** The answer to a body given up for its own size. */
  function bodyRefused(
    error: unknown,
    route: CredentialRoute,
  ): Response | null {
    if (!(error instanceof BodyTooLargeError)) return null;
    return route.push
      ? pushTooLarge()
      : reply(413, "request body too large", route.purpose);
  }

  function builtinUnavailable(): Response {
    return new Response(
      "the control plane is unreachable, probably restarting; retry in a few seconds\n",
      {
        status: 503,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "retry-after": String(BUILTIN_RETRY_AFTER_SECONDS),
        },
      },
    );
  }

  // A refusal in the called API's error shape, so the engine shows why. Its
  // cause is named in `details.error_code`: the engine reads a 403 that names
  // none as a gateway refusing its safety-check beta, sends the call again
  // without it, and that engine process stops asking the server to judge
  // auto mode's actions.
  function messagesRefusal(message: string, errorCode: string): Response {
    return Response.json(
      {
        type: "error",
        error: {
          type: "permission_error",
          message,
          details: { error_code: errorCode },
        },
      },
      { status: 403 },
    );
  }

  // The turn's reason comes at finalize from the session's spend or the
  // refusal the API kept on the turn, not from this text.
  function budgetExceededReply(): Response {
    return messagesRefusal(
      `${BUDGET_EXCEEDED}: a cost or token limit, or a cost that cannot be counted, refused the call`,
      BUDGET_EXCEEDED_ERROR_CODE,
    );
  }

  // The worker reads nothing from it.
  function turnStoppedReply(purpose: EgressPurpose): Response {
    const message = `${TURN_STOPPED}: the turn this call is for was stopped`;
    if (purpose !== "provider") return reply(403, message, purpose);
    return messagesRefusal(message, TURN_STOPPED);
  }

  function packagesOffReply(off: PackagesOff, registry?: string): Response {
    // A log line, not a receipt: clients retry a refusal (Bundler four
    // times), and the authorizer's log holds the decision.
    logger.info("Credential route packages off", {
      registry: registry ?? null,
      agent_id: off.agentId,
      cause: off.cause,
    });
    const reason = `${PACKAGES_OFF}: ${PACKAGES_OFF_REASONS.get(off.cause ?? "switched_off")}`;
    const refused = packageRefusal(
      reason,
      registry,
      // Bundler reads a 401 or 403 from any of its fetches as a bad token; a
      // 409 it reports as a failed fetch.
      registry === "rubygems" ? 409 : 403,
    );
    // Bun prints no refusal's body, and its headers under --verbose.
    refused.headers.set("x-werft-refusal", reason);
    return refused;
  }

  /** The log line of an exchange cut because `again`, its regrant, said so. */
  function logCut(again: Authorized, fields: Record<string, unknown>): void {
    const answered = again.kind === "granted" ? 200 : 503;
    const status = again.kind === "refused" ? again.status : answered;
    const said = { ...fields, status };
    // A person's stop is recorded, not raised as a fault.
    if (again.kind === "refused" && again.turnStopped === true) {
      logger.info("Credential exchange cut: its turn was stopped", said);
    } else {
      logger.warn("Credential exchange cut: its grant ended", said);
    }
  }

  return {
    reply,
    retryLater,
    undecidedReply,
    stalledReply,
    upstreamFailed,
    crowded,
    unread,
    bodyRefused,
    builtinUnavailable,
    budgetExceededReply,
    turnStoppedReply,
    packagesOffReply,
    logCut,
  };
}

export type Reply = ReturnType<typeof createCredentialReplies>["reply"];
