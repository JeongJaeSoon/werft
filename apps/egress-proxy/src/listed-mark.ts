import { isIP } from "node:net";
import { withDeadline } from "./deadline.ts";
import { reportTokenOf } from "./denial-report.ts";
import type { ForwardAllow, ForwardMarked } from "./forward-allow.ts";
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
 * is not asked about, and a request without a token names no attempt. A
 * question not answered opens nothing, an older API's refusal of it among
 * them.
 */
export type ListedMark = (
  request: UnlistedRequest,
  decision: EgressDecision,
  client: string,
  left: () => number,
) => Promise<UnlistedReply | null>;

export function createListedMark(options: {
  logger: ProxyLogger;
  forwardAllow?: ForwardAllow;
  /** The worker gateway, as the control line names it. */
  gateway?: { host: string; port: number } | undefined;
}): ListedMark {
  const { logger, forwardAllow, gateway } = options;
  return async (request, decision, client, left) => {
    if (!decision.allowed || forwardAllow === undefined) return null;
    const control =
      gateway !== undefined &&
      request.kind === "forward" &&
      request.host === gateway.host &&
      request.port === gateway.port;
    const token = reportTokenOf(request.proxyAuthorization());
    if (control || token === undefined) return null;
    const destination = { host: request.host, port: request.port };
    let marked: ForwardMarked = "unread";
    // With no peer the token is held to no one, and no turn is marked.
    if (isIP(client) !== 0) {
      marked = await withDeadline(
        forwardAllow.mark({ token, ...destination, client }),
        left(),
        "marking timed out",
      ).catch(() => "unread" as const);
    }
    if (marked === "open") return null;
    logger.warn("Egress denied", {
      ...loggedHost(request.host, {
        reason: marked === "stale" ? "stale" : "the turn could not be marked",
      }),
      method: request.kind,
      port: request.port,
      list: "proxy",
    });
    return marked === "stale"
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
        };
  };
}
