import { isIP } from "node:net";
import { withDeadline } from "./deadline.ts";
import { egressTraceIdOf } from "./denial-report.ts";
import type {
  ForwardAllow,
  ForwardMarked,
  ForwardMarkedBy,
} from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import { type EgressDecision, NOT_ALLOWLISTED } from "./policy.ts";
import { describe, loggedHost } from "./proxy-words.ts";
import {
  UNREAD,
  type UnlistedReply,
  type UnlistedRequest,
} from "./unlisted.ts";

/**
 * A destination the proxy's own lists allow, asked about before it is
 * dialled for whose request it is: an attempt fenced out of its session, or a
 * token revoked or expired, is refused as a destination off the lists would
 * be. The answer marks no turn: these are the installation's own
 * destinations, so a call there reached nothing outside, and only a call out
 * to an address the workspace allows marks its turn. Only the worker gateway
 * is not asked about. A request without a token is asked about by its peer,
 * seen as the request of the one attempt bound there: a browser drops the
 * token from the proxy's address and still goes out. A peer more than one
 * attempt is bound to is refused, as whose request it is cannot be told. A
 * question not answered opens nothing, an older API's refusal of it among
 * them.
 */
export type ListedMark = (
  request: UnlistedRequest,
  decision: EgressDecision,
  client: string,
  left: () => number,
) => Promise<UnlistedReply | ListedOpen>;

/**
 * Let through, with whose request the API saw it as for the "Egress allowed"
 * line, which marks nothing: `none` when
 * no one was asked (the worker gateway, a proxy with no authorizer), left out
 * when the API did not say.
 */
export type ListedOpen = { kind: "open"; mark?: ForwardMarkedBy };

export function createListedMark(options: {
  logger: ProxyLogger;
  forwardAllow?: ForwardAllow;
  /** The worker gateway, as the control line names it. */
  gateway?: { host: string; port: number } | undefined;
}): ListedMark {
  const { logger, forwardAllow, gateway } = options;
  return async (request, decision, client, left) => {
    if (!decision.allowed) return { kind: "open" };
    const control =
      gateway !== undefined &&
      request.kind === "forward" &&
      request.host === gateway.host &&
      request.port === gateway.port;
    if (control || forwardAllow === undefined) {
      return { kind: "open", mark: "none" };
    }
    const token = egressTraceIdOf(request.proxyAuthorization());
    const destination = { host: request.host, port: request.port };
    let marked: ForwardMarked = "unread";
    // With no peer neither a token nor an address names anyone.
    if (isIP(client) !== 0) {
      marked = await withDeadline(
        token === undefined
          ? forwardAllow.markAt({ ...destination, client })
          : forwardAllow.mark({ token, ...destination, client }),
        left(),
        "marking timed out",
      ).catch(() => "unanswered" as const);
    }
    if (marked === "open") return { kind: "open" };
    if (marked === "token" || marked === "address" || marked === "none") {
      return { kind: "open", mark: marked };
    }
    // Any other value is no answer that can be acted on.
    const refused = marked === "stale" || marked === "shared_address";
    logger[refused ? "info" : "warn"]("Egress denied", {
      ...loggedHost(request.host, {
        reason: refused ? marked : "the turn could not be marked",
      }),
      method: request.kind,
      port: request.port,
      list: "proxy",
    });
    return refused
      ? {
          kind: "reply",
          status: 403,
          message: `egress denied: ${NOT_ALLOWLISTED} (${describe(destination)})`,
        }
      : {
          kind: "reply",
          status: 503,
          message: UNREAD,
          head: "retry-after: 1\r\n",
          ...(marked === "unanswered" ? { unanswered: true as const } : {}),
        };
  };
}
