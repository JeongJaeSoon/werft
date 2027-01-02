import type { AccessCounts } from "./access-report.ts";
import { refusedOf } from "./authorizer-refusals.ts";
import { budgetHeld } from "./budget-hold.ts";
import {
  TOOL_FOLDER_HEADER,
  TOOL_INPUT_HEADER,
} from "./credential-constants.ts";
import {
  type Authorized,
  countedAs,
  EGRESS_FEATURES,
  parseGrant,
} from "./credential-grant.ts";
import type { ProxyLogger } from "./logger.ts";
import {
  grantBody,
  isUndecided,
  lineGradeOf,
  refusalBody,
  UNREACHABLE,
  undecidedOf,
} from "./provider-line-hold.ts";
import type { EgressPurpose } from "./purposes.ts";

/** Asks the authorizer what a worker's token stands for right now. */
export function createAuthorizerAsk(options: {
  url: URL;
  token: string;
  timeoutMs: number;
  logger: ProxyLogger;
  access?: AccessCounts | undefined;
}) {
  const { url, timeoutMs, logger, access } = options;
  return async (
    token: string,
    purpose: EgressPurpose,
    question: Record<string, unknown>,
    // The exchange asking, which a conversation call's token is bound to.
    // A header: an authorizer before it ignores one, and refuses a field.
    exchangeId: string,
    /** What is left of a hold; the ask is cut there if that comes first. */
    withinMs = Number.POSITIVE_INFINITY,
    /**
     * A Messages call's headers for the line (provider-line-hold.ts), or an
     * MCP call's session's account (mcp-session-account.ts).
     */
    more: Record<string, string> = {},
  ): Promise<Authorized> => {
    // Told in a header, so no authorizer refuses the question for it.
    const { inputHash, toolFolder, ...asked } = question;
    let response: Response;
    let granted: unknown = null;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
          // The marks this proxy reads, so the API can tell it from one that
          // would hold a registered upstream to the operator's list.
          "x-werft-egress-features": EGRESS_FEATURES,
          // Only where the API reads it: a repository's names no exchange.
          ...(purpose === "provider" ||
          purpose === "mcp" ||
          purpose === "packages"
            ? { "x-werft-exchange-id": exchangeId }
            : {}),
          ...(typeof inputHash === "string"
            ? { [TOOL_INPUT_HEADER]: inputHash }
            : {}),
          ...(typeof toolFolder === "string"
            ? { [TOOL_FOLDER_HEADER]: toolFolder }
            : {}),
          ...more,
        },
        body: JSON.stringify({ token, purpose, ...asked }),
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(timeoutMs, withinMs)),
      });
      if (response.status === 200) granted = await grantBody(response);
    } catch (error) {
      logger.warn("Egress authorizer unreachable", {
        exchange_id: exchangeId,
        error: error instanceof Error ? error.name : "error",
      });
      // Cut by the hold, not by the authorizer's own limit: still undecided.
      // A timer may fire a moment early, so the clock cannot tell the two apart.
      if (
        withinMs < timeoutMs &&
        error instanceof Error &&
        error.name === "TimeoutError"
      ) {
        return { kind: "undecided" };
      }
      return { kind: "undecided", ...UNREACHABLE };
    }
    if (response.status !== 200) {
      // Its reasons stay with it: the worker learns only that it was refused,
      // and whether the session's budget is spent, which its turn reports.
      const refusal = await refusalBody(response);
      if (response.status === 503 && isUndecided(refusal)) {
        const undecided = undecidedOf(refusal, response.headers);
        // A call told to wait its turn, or for its budget, is decided; each
        // ask of it says so.
        if (lineGradeOf(undecided) !== null || budgetHeld(undecided)) {
          return undecided;
        }
        const { reasonCode } = undecided;
        logger.warn("Egress authorizer could not decide", {
          purpose,
          exchange_id: exchangeId,
          ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
        });
        return undecided;
      }
      return refusedOf(response, refusal, logger);
    }
    const grant = parseGrant(granted, url);
    if (grant === null) {
      logger.error("Egress authorizer answered something unusable", {});
      return { kind: "refused", status: 503 };
    }
    const counted = countedAs(granted);
    if (counted !== null && access !== undefined) {
      grant.count = (at) => access.open({ token, ...counted, ...at });
    }
    return { kind: "granted", grant };
  };
}
