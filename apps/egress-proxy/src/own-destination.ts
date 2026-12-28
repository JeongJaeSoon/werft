import type { ProxyLogger } from "./logger.ts";
import type { ProxyRequest } from "./request.ts";
import type { UnlistedReply } from "./unlisted.ts";

const UNREAD = "this proxy's own addresses could not be read";

/**
 * Not a destination: a request sent through this proxy to one of its own
 * listeners would arrive there as the proxy's, not as the client's. Null when
 * none of `addresses` is its own; refused too when its interfaces cannot be
 * read.
 */
export const createOwnRefusal =
  (logger: ProxyLogger, isOwn: (address: string) => boolean) =>
  (
    request: Extract<ProxyRequest, { kind: "connect" | "forward" }>,
    addresses: readonly string[],
  ): UnlistedReply | null => {
    const fields = {
      host: request.host,
      method: request.kind,
      port: request.port,
    };
    let own: string | undefined;
    try {
      own = addresses.find(isOwn);
    } catch {
      logger.warn("Egress denied", { ...fields, reason: UNREAD });
      return {
        kind: "reply",
        status: 503,
        message: UNREAD,
        head: "retry-after: 1\r\n",
      };
    }
    if (own === undefined) return null;
    logger.info("Egress denied", {
      ...fields,
      reason: `${own} is this proxy's own`,
    });
    return {
      kind: "reply",
      status: 403,
      message: "egress denied: the destination is this proxy",
    };
  };
